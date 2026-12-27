import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import { sendSuccess } from '../../utils/response.js';
import { jobQueue } from '../../jobs/queue.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { storageService } from '../storage/storage.service.js';

const router = Router();
router.use(requireAuth());

router.get(
  '/',
  requirePermission(PERMISSIONS.SETTINGS_VIEW),
  asyncHandler(async (_req, res) => {
    const settings = await prisma.systemSetting.findMany({ orderBy: { key: 'asc' } });
    return sendSuccess(res, {
      message: 'Settings retrieved',
      data: {
        settings,
        integrations: {
          database: { configured: Boolean(env.DATABASE_URL), provider: 'Neon PostgreSQL' },
          googleOAuth: { configured: env.isGoogleConfigured, redirectUri: env.GOOGLE_REDIRECT_URI },
          storage: storageService.getProviderStatus(),
          ocr: {
            provider: env.OCR_PROVIDER,
            configured:
              env.OCR_PROVIDER === 'embedded' ||
              env.OCR_PROVIDER === 'tesseract' ||
              Boolean(env.GOOGLE_DOCUMENT_AI_PROCESSOR_ID),
          },
          queue: jobQueue.getStatus(),
        },
      },
    });
  })
);

router.put(
  '/:key',
  requirePermission(PERMISSIONS.SETTINGS_UPDATE),
  validate({
    params: z.object({ key: z.string().min(2).max(80) }),
    body: z.object({
      value: z.record(z.any()),
      description: z.string().max(400).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { key } = req.params;
    const before = await prisma.systemSetting.findUnique({ where: { key } });
    const updated = await prisma.systemSetting.upsert({
      where: { key },
      update: {
        value: req.body.value,
        description: req.body.description ?? before?.description,
        updatedById: req.user.id,
      },
      create: {
        key,
        value: req.body.value,
        description: req.body.description || null,
        updatedById: req.user.id,
      },
    });

    await activityLogService.logFromRequest(req, {
      action: 'SETTING_UPDATED',
      module: AUDIT_MODULES.SETTINGS,
      resourceType: 'SystemSetting',
      resourceId: key,
      beforeValue: before?.value ?? null,
      afterValue: updated.value,
    });

    return sendSuccess(res, { message: 'Setting updated', data: updated });
  })
);

export default router;
