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

export function getMessagingStatus() {
  return {
    email: {
      configured: env.isEmailConfigured,
      provider: env.isEmailConfigured ? 'smtp' : null,
      from: env.SMTP_FROM || env.SMTP_USER || null,
    },
    whatsapp: {
      configured: env.isWhatsAppConfigured,
      provider: env.isWhatsAppConfigured ? env.WHATSAPP_PROVIDER : null,
    },
  };
}

export async function sendEmailMessage({ to, subject, text, html }) {
  const transporter = getEmailTransporter();
  if (!transporter) {
    return {
      status: 'FAILED',
      provider: 'smtp',
      errorMessage: 'Email sending is not set up yet. Configure SMTP_HOST, SMTP_USER, and SMTP_PASS on the server.',
    };
  }

  try {
    const info = await transporter.sendMail({
      from: env.SMTP_FROM || env.SMTP_USER,
      to,
      subject: subject || 'Notification from TabulaOps',
      text,
      html: html || text.replace(/\n/g, '<br/>'),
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
      const body = new URLSearchParams({
        From: fromFormatted,
        To: toFormatted,
        Body: message,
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
