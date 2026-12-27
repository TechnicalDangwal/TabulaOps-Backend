import nodemailer from 'nodemailer';
import { env } from '../../config/env.js';

let smtpTransporter = null;

function getEmailTransporter() {
  if (!env.isEmailConfigured) return null;
  if (!smtpTransporter) {
    smtpTransporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE || env.SMTP_PORT === 465,
      auth: {
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      },
    });
  }
  return smtpTransporter;
}

function parseSenderAddress(rawFrom = '') {
  const match = String(rawFrom).match(/^\s*(.+?)\s*<\s*([^>]+)\s*>\s*$/);
  if (match) {
    return { name: match[1].trim().replace(/^["']|["']$/g, ''), email: match[2].trim() };
  }
  return { name: 'TabulaOps', email: String(rawFrom).trim() };
}

export function getMessagingStatus() {
  const emailProvider = env.BREVO_API_KEY
    ? 'brevo'
    : env.RESEND_API_KEY
      ? 'resend'
      : env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS
        ? 'smtp'
        : null;

  return {
    email: {
      configured: Boolean(emailProvider),
      provider: emailProvider,
      from: env.SMTP_FROM || env.SMTP_USER || null,
    },
    whatsapp: {
      configured: env.isWhatsAppConfigured,
      provider: env.isWhatsAppConfigured ? env.WHATSAPP_PROVIDER : null,
    },
  };
}

export async function sendEmailMessage({ to, subject, text, html }) {
  const fromRaw = env.SMTP_FROM || env.SMTP_USER || '';
  const finalSubject = subject || 'Notification from TabulaOps';
  const finalHtml = html || String(text || '').replace(/\n/g, '<br/>');

  // 1. Brevo HTTPS API (Port 443 — works on Render Free Tier, 300 free emails/day!)
  if (env.BREVO_API_KEY) {
    const sender = parseSenderAddress(fromRaw);
    if (!sender.email) {
      return {
        status: 'FAILED',
        provider: 'brevo',
        errorMessage: 'Set SMTP_FROM (e.g. TabulaOps <you@domain.com>) for Brevo sender address.',
      };
    }
    try {
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': env.BREVO_API_KEY,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          sender,
          to: [{ email: to }],
          subject: finalSubject,
          textContent: text,
          htmlContent: finalHtml,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          status: 'FAILED',
          provider: 'brevo',
          errorMessage: data.message || `Email send failed (HTTP ${response.status})`,
        };
      }
      return { status: 'SENT', provider: 'brevo', externalMessageId: data.messageId || null };
    } catch (err) {
      return { status: 'FAILED', provider: 'brevo', errorMessage: err.message || 'Brevo request failed' };
    }
  }

  // 2. Resend HTTPS API (Port 443 — works on Render Free Tier, 3,000 free emails/month!)
  if (env.RESEND_API_KEY) {
    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromRaw || 'TabulaOps <onboarding@resend.dev>',
          to: [to],
          subject: finalSubject,
          text,
          html: finalHtml,
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          status: 'FAILED',
          provider: 'resend',
          errorMessage: data.message || `Email send failed (HTTP ${response.status})`,
        };
      }
      return { status: 'SENT', provider: 'resend', externalMessageId: data.id || null };
    } catch (err) {
      return { status: 'FAILED', provider: 'resend', errorMessage: err.message || 'Resend request failed' };
    }
  }

  // 3. Fallback: Standard SMTP (local dev / paid servers allowing outbound ports 465/587)
  const transporter = getEmailTransporter();
  if (!transporter) {
    return {
      status: 'FAILED',
      provider: 'smtp',
      errorMessage: 'Email sending is not set up yet. Add BREVO_API_KEY, RESEND_API_KEY, or SMTP settings on the server.',
    };
  }

  try {
    const info = await transporter.sendMail({
      from: fromRaw,
      to,
      subject: finalSubject,
      text,
      html: finalHtml,
    });
    return {
      status: 'SENT',
      provider: 'smtp',
      externalMessageId: info.messageId || null,
    };
  } catch (err) {
    return {
      status: 'FAILED',
      provider: 'smtp',
      errorMessage: err.message || 'Failed to send email',
    };
  }
}

function normalizePhoneNumber(rawPhone) {
  return String(rawPhone || '').replace(/[^\d+]/g, '').trim();
}

function sanitizeTemplateValue(value) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

export function buildTwilioWhatsAppPayload({
  from,
  to,
  message,
  contentSid = '',
  contentVariables = '',
}) {
  const params = new URLSearchParams({ From: from, To: to });
  const trimmedSid = String(contentSid || '').trim();

  if (trimmedSid) {
    params.set('ContentSid', trimmedSid);
    const rawVars = String(contentVariables || '').trim();
    if (rawVars) {
      try {
        const parsed = JSON.parse(rawVars);
        if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
          const resolved = Object.fromEntries(
            Object.entries(parsed).map(([key, val]) => [
              key,
              typeof val === 'string' && val.includes('{{message}}')
                ? sanitizeTemplateValue(val.replace(/\{\{message\}\}/g, sanitizeTemplateValue(message)))
                : val,
            ])
          );
          params.set('ContentVariables', JSON.stringify(resolved));
        }
      } catch {
        params.set('ContentVariables', rawVars);
      }
    } else {
      const cleaned = sanitizeTemplateValue(message);
      if (cleaned) {
        params.set('ContentVariables', JSON.stringify({ 1: cleaned }));
      }
    }
    return params;
  }

  params.set('Body', message);
  return params;
}

export async function sendWhatsAppMessage({ to, message }) {
  if (!env.isWhatsAppConfigured) {
    return {
      status: 'FAILED',
      provider: env.WHATSAPP_PROVIDER,
      errorMessage: 'WhatsApp messaging is not set up yet. Configure WhatsApp credentials on the server.',
    };
  }

  const normalizedTo = normalizePhoneNumber(to);
  if (!normalizedTo) {
    return {
      status: 'SKIPPED',
      provider: env.WHATSAPP_PROVIDER,
      errorMessage: 'Missing valid phone number.',
    };
  }

  if (env.WHATSAPP_PROVIDER === 'twilio') {
    try {
      const toFormatted = normalizedTo.startsWith('whatsapp:')
        ? normalizedTo
        : `whatsapp:${normalizedTo.startsWith('+') ? normalizedTo : '+' + normalizedTo}`;
      const fromFormatted = env.TWILIO_WHATSAPP_FROM.startsWith('whatsapp:')
        ? env.TWILIO_WHATSAPP_FROM
        : `whatsapp:${env.TWILIO_WHATSAPP_FROM}`;

      const authHeader = Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64');
      const body = buildTwilioWhatsAppPayload({
        from: fromFormatted,
        to: toFormatted,
        message,
        contentSid: env.TWILIO_CONTENT_SID,
        contentVariables: env.TWILIO_CONTENT_VARIABLES,
      });

      const response = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${authHeader}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: body.toString(),
        }
      );

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          status: 'FAILED',
          provider: 'twilio',
          errorMessage: data.message || `WhatsApp send failed (HTTP ${response.status})`,
        };
      }
      return {
        status: 'SENT',
        provider: 'twilio',
        externalMessageId: data.sid || null,
      };
    } catch (err) {
      return {
        status: 'FAILED',
        provider: 'twilio',
        errorMessage: err.message || 'Twilio WhatsApp request failed',
      };
    }
  }

  // Default: Meta WhatsApp Cloud API
  try {
    const cleanDigits = normalizedTo.replace(/^\+/, '');
    const endpoint = `https://graph.facebook.com/${env.WHATSAPP_API_VERSION}/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: cleanDigits,
        type: 'text',
        text: { body: message },
      }),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        status: 'FAILED',
        provider: 'meta',
        errorMessage: data?.error?.message || `WhatsApp send failed (HTTP ${response.status})`,
      };
    }

    return {
      status: 'SENT',
      provider: 'meta',
      externalMessageId: data?.messages?.[0]?.id || null,
    };
  } catch (err) {
    return {
      status: 'FAILED',
      provider: 'meta',
      errorMessage: err.message || 'Meta WhatsApp Cloud API request failed',
    };
  }
}
