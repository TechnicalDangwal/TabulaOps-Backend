import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { parsePagination } from '../../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../../utils/response.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { assertDatasetAccess } from '../datasets/datasetAccess.service.js';
import { campaignService, computeNextRunAt } from './campaign.service.js';
import { getMessagingStatus } from './messaging.providers.js';

const router = Router();
router.use(requireAuth());

const createCampaignSchema = z.object({
  name: z.string().min(2).max(160).trim(),
  description: z.string().max(600).optional().nullable(),
  channel: z.enum(['EMAIL', 'WHATSAPP', 'BOTH']),
  datasetId: z.string().uuid().optional().nullable(),
  nameColumnKey: z.string().max(80).optional().nullable(),
  emailColumnKey: z.string().max(80).optional().nullable(),
  phoneColumnKey: z.string().max(80).optional().nullable(),
  manualRecipients: z
    .array(
      z.object({
        name: z.string().max(120).optional().nullable(),
        email: z.string().max(255).optional().nullable(),
        phone: z.string().max(40).optional().nullable(),
      })
    )
    .optional()
    .default([]),
  subject: z.string().max(250).optional().nullable(),
  messageTemplate: z.string().min(1).max(5000),
  scheduleType: z.enum(['ONCE', 'INTERVAL', 'MONTHLY']),
  intervalMinutes: z.coerce.number().int().min(1).max(525600).optional().nullable(),
  dayOfMonth: z.coerce.number().int().min(1).max(28).optional().nullable(),
  sendTime: z.string().regex(/^\d{2}:\d{2}$/).optional().nullable(),
  maxRuns: z.coerce.number().int().min(1).max(10000).optional().nullable(),
  activateImmediately: z.boolean().optional().default(true),
});

router.get(
  '/status',
  requirePermission(PERMISSIONS.CAMPAIGN_VIEW),
  asyncHandler(async (_req, res) => {
    return sendSuccess(res, { message: 'Messaging status retrieved', data: getMessagingStatus() });
  })
);

router.get(
  '/',
  requirePermission(PERMISSIONS.CAMPAIGN_VIEW),
  asyncHandler(async (req, res) => {
    const pagination = parsePagination(req.query);
    const where = { deletedAt: null };
    if (!req.user.isSuperAdmin && !req.user.permissionSet.has(PERMISSIONS.DATASET_VIEW_ALL)) {
      where.ownerId = req.user.id;
    }
    if (pagination.search) {
      where.name = { contains: pagination.search, mode: 'insensitive' };
    }

    const [items, total] = await Promise.all([
      prisma.campaign.findMany({
        where,
        skip: pagination.skip,
        take: pagination.take,
        orderBy: { createdAt: 'desc' },
        include: {
          owner: { select: { id: true, fullName: true, email: true } },
          _count: { select: { recipients: true, logs: true } },
        },
      }),
      prisma.campaign.count({ where }),
    ]);

    return sendPaginated(res, {
      message: 'Campaigns retrieved',
      items,
      page: pagination.page,
      limit: pagination.limit,
      total,
      extraMeta: { messaging: getMessagingStatus() },
    });
  })
);

router.get(
  '/:id',
  requirePermission(PERMISSIONS.CAMPAIGN_VIEW),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const campaign = await prisma.campaign.findUnique({
      where: { id: req.params.id },
      include: {
        owner: { select: { id: true, fullName: true, email: true } },
        recipients: { orderBy: { createdAt: 'asc' }, take: 500 },
        logs: { orderBy: { sentAt: 'desc' }, take: 200 },
      },
    });
    if (!campaign || campaign.deletedAt) throw new NotFoundError('Campaign not found');
    if (
      !req.user.isSuperAdmin &&
      !req.user.permissionSet.has(PERMISSIONS.DATASET_VIEW_ALL) &&
      campaign.ownerId !== req.user.id
    ) {
      throw new ForbiddenError('You do not have access to this campaign');
    }
    return sendSuccess(res, { message: 'Campaign retrieved', data: campaign });
  })
);

router.post(
  '/',
  requirePermission(PERMISSIONS.CAMPAIGN_CREATE),
  validate({ body: createCampaignSchema }),
  asyncHandler(async (req, res) => {
    const input = req.body;
    let recipientsData = [];

    if (input.datasetId) {
      const { dataset } = await assertDatasetAccess(req.user, input.datasetId, 'READ', req);
      const records = await prisma.datasetRecord.findMany({
        where: { datasetId: dataset.id, deletedAt: null },
        take: 2000,
      });

      recipientsData = records
        .map((rec) => {
          const row = rec.data && typeof rec.data === 'object' ? rec.data : {};
          const name = input.nameColumnKey ? String(row[input.nameColumnKey] ?? '').trim() : '';
          const email = input.emailColumnKey ? String(row[input.emailColumnKey] ?? '').trim() : '';
          const phone = input.phoneColumnKey ? String(row[input.phoneColumnKey] ?? '').trim() : '';
          if (!email && !phone) return null;
          return {
            datasetRecordId: rec.id,
            name: name || null,
            email: email || null,
            phone: phone || null,
            variables: row,
          };
        })
        .filter(Boolean);
    } else if (input.manualRecipients.length > 0) {
      recipientsData = input.manualRecipients
        .filter((r) => (r.email && r.email.trim()) || (r.phone && r.phone.trim()))
        .map((r) => ({
          name: r.name?.trim() || null,
          email: r.email?.trim() || null,
          phone: r.phone?.trim() || null,
          variables: {},
        }));
    }

    if (recipientsData.length === 0) {
      throw new BadRequestError('Add at least one recipient with an email address or phone number.');
    }

    const status = input.activateImmediately
      ? input.scheduleType === 'ONCE'
        ? 'SCHEDULED'
        : 'ACTIVE'
      : 'DRAFT';

    const nextRunAt = input.activateImmediately
      ? input.scheduleType === 'ONCE'
        ? new Date()
        : computeNextRunAt(input, new Date())
      : null;

    const created = await prisma.$transaction(
      async (tx) => {
        const camp = await tx.campaign.create({
          data: {
            name: input.name,
            description: input.description || null,
            channel: input.channel,
            status,
            datasetId: input.datasetId || null,
            nameColumnKey: input.nameColumnKey || null,
            emailColumnKey: input.emailColumnKey || null,
            phoneColumnKey: input.phoneColumnKey || null,
            subject: input.subject || null,
            messageTemplate: input.messageTemplate,
            scheduleType: input.scheduleType,
            intervalMinutes: input.scheduleType === 'INTERVAL' ? input.intervalMinutes || 60 : null,
            dayOfMonth: input.scheduleType === 'MONTHLY' ? input.dayOfMonth || 1 : null,
            sendTime: input.scheduleType === 'MONTHLY' ? input.sendTime || '09:00' : null,
            maxRuns: input.maxRuns || null,
            nextRunAt,
            ownerId: req.user.id,
          },
        });

        await tx.campaignRecipient.createMany({
          data: recipientsData.map((r) => ({ ...r, campaignId: camp.id })),
        });

        return camp;
      },
      { maxWait: 15000, timeout: 60000 }
    );

    await activityLogService.logFromRequest(req, {
      action: 'CAMPAIGN_CREATED',
      module: AUDIT_MODULES.CAMPAIGNS,
      resourceType: 'Campaign',
      resourceId: created.id,
      afterValue: {
        name: created.name,
        channel: created.channel,
        scheduleType: created.scheduleType,
        recipientCount: recipientsData.length,
      },
    });

    // Trigger immediate send for ONCE campaigns activated right away
    if (input.activateImmediately && input.scheduleType === 'ONCE') {
      setImmediate(() => campaignService.executeCampaignRun(created.id, { manual: false }));
    }

    return sendCreated(res, {
      message: `Campaign created with ${recipientsData.length} recipient(s).`,
      data: created,
    });
  })
);

router.post(
  '/:id/toggle',
  requirePermission(PERMISSIONS.CAMPAIGN_UPDATE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const campaign = await prisma.campaign.findUnique({ where: { id: req.params.id } });
    if (!campaign || campaign.deletedAt) throw new NotFoundError('Campaign not found');

    const activating = ['PAUSED', 'DRAFT'].includes(campaign.status);
    const updated = await prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        status: activating ? 'ACTIVE' : 'PAUSED',
        nextRunAt: activating ? computeNextRunAt(campaign, new Date()) : null,
      },
    });

    await activityLogService.logFromRequest(req, {
      action: activating ? 'CAMPAIGN_RESUMED' : 'CAMPAIGN_PAUSED',
      module: AUDIT_MODULES.CAMPAIGNS,
      resourceType: 'Campaign',
      resourceId: campaign.id,
    });

    return sendSuccess(res, {
      message: activating ? 'Campaign resumed' : 'Campaign paused',
      data: updated,
    });
  })
);

router.post(
  '/:id/send-now',
  requirePermission(PERMISSIONS.CAMPAIGN_UPDATE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const campaign = await prisma.campaign.findUnique({ where: { id: req.params.id } });
    if (!campaign || campaign.deletedAt) throw new NotFoundError('Campaign not found');

    const result = await campaignService.executeCampaignRun(campaign.id, { manual: true });
    await activityLogService.logFromRequest(req, {
      action: 'CAMPAIGN_SENT_MANUALLY',
      module: AUDIT_MODULES.CAMPAIGNS,
      resourceType: 'Campaign',
      resourceId: campaign.id,
      metadata: result,
    });

    return sendSuccess(res, {
      message: `Send finished: ${result.sentCount || 0} sent, ${result.failedCount || 0} failed.`,
      data: result,
    });
  })
);

router.delete(
  '/:id',
  requirePermission(PERMISSIONS.CAMPAIGN_DELETE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const campaign = await prisma.campaign.findUnique({ where: { id: req.params.id } });
    if (!campaign || campaign.deletedAt) throw new NotFoundError('Campaign not found');

    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { deletedAt: new Date(), status: 'PAUSED', nextRunAt: null },
    });

    await activityLogService.logFromRequest(req, {
      action: 'CAMPAIGN_DELETED',
      module: AUDIT_MODULES.CAMPAIGNS,
      resourceType: 'Campaign',
      resourceId: campaign.id,
      beforeValue: { name: campaign.name, channel: campaign.channel },
    });

    return sendSuccess(res, { message: 'Campaign deleted' });
  })
);

export default router;
