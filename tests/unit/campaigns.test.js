import { describe, expect, it } from 'vitest';
import { computeNextRunAt, renderTemplate } from '../../src/modules/campaigns/campaign.service.js';
import { buildTwilioWhatsAppPayload } from '../../src/modules/campaigns/messaging.providers.js';

describe('Campaign Template & Scheduler', () => {
  it('renders recipient placeholders and custom dataset variables', () => {
    const out = renderTemplate('Hi {{name}}, we emailed {{email}} for invoice {{invoice_id}}.', {
      name: 'Priya',
      email: 'priya@acme.com',
      variables: { invoice_id: 'INV-42' },
    });
    expect(out).toBe('Hi Priya, we emailed priya@acme.com for invoice INV-42.');
  });

  it('computes next run time for every-1-minute interval schedules', () => {
    const now = new Date('2026-12-27T10:00:00.000Z');
    const next = computeNextRunAt({ scheduleType: 'INTERVAL', intervalMinutes: 1 }, now);
    expect(next.toISOString()).toBe('2026-12-27T10:01:00.000Z');
  });

  it('computes next run time for monthly schedules advancing to next month if passed', () => {
    const now = new Date('2026-12-20T10:00:00');
    const next = computeNextRunAt({ scheduleType: 'MONTHLY', dayOfMonth: 5, sendTime: '09:30' }, now);
    expect(next.getFullYear()).toBe(2027);
    expect(next.getMonth()).toBe(0); // January
    expect(next.getDate()).toBe(5);
    expect(next.getHours()).toBe(9);
    expect(next.getMinutes()).toBe(30);
  });

  it('returns null for ONCE schedule', () => {
    expect(computeNextRunAt({ scheduleType: 'ONCE' })).toBeNull();
  });

  it('builds free-form Body payload when TWILIO_CONTENT_SID is not set', () => {
    const params = buildTwilioWhatsAppPayload({
      from: 'whatsapp:+17372508034',
      to: 'whatsapp:+916304769730',
      message: 'Hello world',
    });
    expect(params.get('Body')).toBe('Hello world');
    expect(params.get('ContentSid')).toBeNull();
  });

  it('builds ContentSid payload without Body and strips newlines from auto variables', () => {
    const params = buildTwilioWhatsAppPayload({
      from: 'whatsapp:+17372508034',
      to: 'whatsapp:+916304769730',
      message: 'Hi Priya,\n\nYour update is ready.',
      contentSid: 'HX1234567890abcdef',
    });
    expect(params.get('Body')).toBeNull();
    expect(params.get('ContentSid')).toBe('HX1234567890abcdef');
    expect(JSON.parse(params.get('ContentVariables'))).toEqual({
      1: 'Hi Priya, Your update is ready.',
    });
  });

  it('respects explicit TWILIO_CONTENT_VARIABLES JSON with {{message}} replacement and empty object omission', () => {
    const params = buildTwilioWhatsAppPayload({
      from: 'whatsapp:+17372508034',
      to: 'whatsapp:+916304769730',
      message: 'Line 1\nLine 2',
      contentSid: 'HX1234567890abcdef',
      contentVariables: '{"1":"Priya","2":"{{message}}"}',
    });
    expect(JSON.parse(params.get('ContentVariables'))).toEqual({
      1: 'Priya',
      2: 'Line 1 Line 2',
    });

    const staticParams = buildTwilioWhatsAppPayload({
      from: 'whatsapp:+17372508034',
      to: 'whatsapp:+916304769730',
      message: 'Ignored',
      contentSid: 'HX1234567890abcdef',
      contentVariables: '{}',
    });
    expect(staticParams.get('ContentVariables')).toBeNull();
  });
});
