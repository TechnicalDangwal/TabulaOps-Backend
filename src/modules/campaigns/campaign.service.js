import { prisma } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { sendEmailMessage, sendWhatsAppMessage } from './messaging.providers.js';

export function renderTemplate(template = '', recipient = {}) {
  const vars = {
    name: recipient.name || '',
    email: recipient.email || '',
    phone: recipient.phone || '',
    ...(recipient.variables && typeof recipient.variables === 'object' ? recipient.variables : {}),
  };

  return String(template).replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_, key) => {
    const val = vars[key];
    if (val === null || val === undefined) return '';
    return typeof val === 'object' ? JSON.stringify(val) : String(val);
  });
}

export function computeNextRunAt(campaign, fromDate = new Date()) {
  if (campaign.scheduleType === 'ONCE') {
    return null;
  }

  if (campaign.scheduleType === 'INTERVAL') {
    const minutes = Math.max(1, Number(campaign.intervalMinutes) || 60);
    return new Date(fromDate.getTime() + minutes * 60 * 1000);
  }

  if (campaign.scheduleType === 'MONTHLY') {
    const day = Math.min(28, Math.max(1, Number(campaign.dayOfMonth) || 1));
    const [hh, mm] = String(campaign.sendTime || '09:00').split(':').map((n) => Number.parseInt(n, 10) || 0);
    const next = new Date(fromDate);
    next.setSeconds(0, 0);
    next.setDate(day);
    next.setHours(hh, mm, 0, 0);
    if (next <= fromDate) {
      next.setMonth(next.getMonth() + 1);
      next.setDate(day);
      next.setHours(hh, mm, 0, 0);
    }
    return next;
  }

  return null;
}

const runningCampaignIds = new Set();

export const campaignService = {
  async executeCampaignRun(campaignId, { manual = false } = {}) {
    if (runningCampaignIds.has(campaignId)) {
      return { skipped: true, reason: 'already_running' };
    }
    runningCampaignIds.add(campaignId);

    try {
      const campaign = await prisma.campaign.findUnique({
        where: { id: campaignId },
        include: {
          recipients: { where: { isActive: true } },
        },
      });
      if (!campaign || campaign.deletedAt) return { skipped: true, reason: 'not_found' };

      const shouldSendEmail = campaign.channel === 'EMAIL' || campaign.channel === 'BOTH';
      const shouldSendWhatsApp = campaign.channel === 'WHATSAPP' || campaign.channel === 'BOTH';

      let sentCount = 0;
      let failedCount = 0;
      const logsToInsert = [];

      for (const recipient of campaign.recipients) {
        const renderedMessage = renderTemplate(campaign.messageTemplate, recipient);
        const renderedSubject = renderTemplate(campaign.subject || campaign.name, recipient);

        if (shouldSendEmail) {
          if (!recipient.email) {
            logsToInsert.push({
              campaignId: campaign.id,
              recipientId: recipient.id,
              channel: 'EMAIL',
              toAddress: '(missing)',
              subject: renderedSubject,
              message: renderedMessage,
              status: 'SKIPPED',
              provider: 'smtp',
              errorMessage: 'Recipient has no email address.',
            });
          } else {
            const res = await sendEmailMessage({
              to: recipient.email,
              subject: renderedSubject,
              text: renderedMessage,
            });
            if (res.status === 'SENT') sentCount += 1;
            else failedCount += 1;
            logsToInsert.push({
              campaignId: campaign.id,
              recipientId: recipient.id,
              channel: 'EMAIL',
              toAddress: recipient.email,
              subject: renderedSubject,
              message: renderedMessage,
              status: res.status,
              provider: res.provider,
              externalMessageId: res.externalMessageId || null,
              errorMessage: res.errorMessage || null,
            });
          }
        }

        if (shouldSendWhatsApp) {
          if (!recipient.phone) {
            logsToInsert.push({
              campaignId: campaign.id,
              recipientId: recipient.id,
              channel: 'WHATSAPP',
              toAddress: '(missing)',
              subject: null,
              message: renderedMessage,
              status: 'SKIPPED',
              provider: null,
              errorMessage: 'Recipient has no phone number.',
            });
          } else {
            const res = await sendWhatsAppMessage({
              to: recipient.phone,
              message: renderedMessage,
            });
            if (res.status === 'SENT') sentCount += 1;
            else failedCount += 1;
            logsToInsert.push({
              campaignId: campaign.id,
              recipientId: recipient.id,
              channel: 'WHATSAPP',
              toAddress: recipient.phone,
              subject: null,
              message: renderedMessage,
              status: res.status,
              provider: res.provider,
              externalMessageId: res.externalMessageId || null,
              errorMessage: res.errorMessage || null,
            });
          }
        }
      }

      if (logsToInsert.length > 0) {
        await prisma.campaignLog.createMany({ data: logsToInsert });
      }

      const nextRuns = campaign.totalRuns + 1;
      const reachedLimit = Boolean(campaign.maxRuns && nextRuns >= campaign.maxRuns);
      const nextRunAt =
        !manual && !reachedLimit && ['ACTIVE', 'SCHEDULED'].includes(campaign.status)
          ? computeNextRunAt(campaign, new Date())
          : campaign.scheduleType === 'ONCE'
            ? null
            : campaign.nextRunAt;

      let nextStatus = campaign.status;
      if (!manual && (campaign.scheduleType === 'ONCE' || reachedLimit)) {
        nextStatus = 'COMPLETED';
      }

      await prisma.campaign.update({
        where: { id: campaign.id },
        data: {
          status: nextStatus,
          totalRuns: nextRuns,
          totalSent: { increment: sentCount },
          totalFailed: { increment: failedCount },
          lastRunAt: new Date(),
          nextRunAt: nextStatus === 'COMPLETED' ? null : nextRunAt,
          lastError:
            failedCount > 0 && sentCount === 0
              ? logsToInsert.find((l) => l.errorMessage)?.errorMessage || 'Some messages failed to send.'
              : null,
        },
      });

      return { sentCount, failedCount, totalLogs: logsToInsert.length, status: nextStatus };
    } catch (err) {
      logger.error({ err, campaignId }, 'Campaign run failed');
      await prisma.campaign.update({
        where: { id: campaignId },
        data: { lastError: err.message || 'Campaign execution failed' },
      }).catch(() => {});
      return { sentCount: 0, failedCount: 0, error: err.message };
    } finally {
      runningCampaignIds.delete(campaignId);
    }
  },
};

let schedulerTimer = null;
let isTickRunning = false;

export function startCampaignScheduler(intervalMs = 30000) {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(async () => {
    if (isTickRunning) return;
    isTickRunning = true;
    try {
      const due = await prisma.campaign.findMany({
        where: {
          deletedAt: null,
          status: { in: ['ACTIVE', 'SCHEDULED'] },
          nextRunAt: { lte: new Date() },
        },
        select: { id: true, name: true },
        take: 10,
      });

      for (const camp of due) {
        logger.info({ campaignId: camp.id, name: camp.name }, 'Executing scheduled campaign');
        await campaignService.executeCampaignRun(camp.id, { manual: false });
      }
    } catch (err) {
      logger.warn({ err: err.message }, 'Campaign scheduler tick error');
    } finally {
      isTickRunning = false;
    }
  }, intervalMs);

  schedulerTimer.unref?.();
  logger.info({ intervalMs }, 'Campaign scheduler started');
}

export function stopCampaignScheduler() {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
