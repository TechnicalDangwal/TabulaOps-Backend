import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import { NotFoundError } from '../../utils/errors.js';
import { sendCreated, sendSuccess } from '../../utils/response.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { assertDatasetAccess } from '../datasets/datasetAccess.service.js';

const router = Router();
router.use(requireAuth());

router.get(
  '/dataset/:datasetId',
  requirePermission(PERMISSIONS.DATA_SHARING_MANAGE),
  validate({ params: z.object({ datasetId: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.datasetId, 'ADMIN', req);
    const shares = await prisma.datasetShare.findMany({
      where: { datasetId: dataset.id },
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { id: true, fullName: true, email: true, avatarUrl: true } },
        grantedBy: { select: { id: true, fullName: true, email: true } },
        revokedBy: { select: { id: true, fullName: true, email: true } },
      },
    });
    return sendSuccess(res, { message: 'Dataset shares retrieved', data: shares });
  })
);

router.get(
  '/my-shares',
  requireAuth(),
  asyncHandler(async (req, res) => {
    const shares = await prisma.datasetShare.findMany({
      where: {
        userId: req.user.id,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
      include: {
        dataset: { select: { id: true, name: true, description: true, rowCount: true, columnCount: true } },
        grantedBy: { select: { id: true, fullName: true, email: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    return sendSuccess(res, { message: 'Shared datasets retrieved', data: shares });
  })
);

router.post(
  '/',
  requirePermission(PERMISSIONS.DATA_SHARING_MANAGE),
  validate({
    body: z.object({
      datasetId: z.string().uuid(),
      userId: z.string().uuid(),
      recordId: z.string().uuid().optional().nullable(),
      accessLevel: z.enum(['READ', 'WRITE', 'ADMIN']).default('READ'),
      expiresAt: z.string().datetime().optional().nullable(),
      note: z.string().max(400).optional().nullable(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { datasetId, userId, recordId, accessLevel, expiresAt, note } = req.body;
    await assertDatasetAccess(req.user, datasetId, 'ADMIN', req);

    const targetUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!targetUser || targetUser.deletedAt) throw new NotFoundError('Target user not found');

    // Revoke any prior active identical scope share to keep access deterministic
    await prisma.datasetShare.updateMany({
      where: { datasetId, userId, recordId: recordId || null, revokedAt: null },
      data: { revokedAt: new Date(), revokedById: req.user.id },
    });

    const share = await prisma.datasetShare.create({
      data: {
        datasetId,
        userId,
        recordId: recordId || null,
        accessLevel,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        note: note || null,
        grantedById: req.user.id,
      },
      include: {
        user: { select: { id: true, fullName: true, email: true } },
      },
    });

    await activityLogService.logFromRequest(req, {
      action: 'DATASET_SHARED',
      module: AUDIT_MODULES.DATA_SHARING,
      resourceType: 'DatasetShare',
      resourceId: share.id,
      afterValue: { datasetId, userId, recordId: recordId || null, accessLevel, expiresAt: expiresAt || null },
    });

    return sendCreated(res, { message: 'Dataset access granted', data: share });
  })
);

router.post(
  '/:id/revoke',
  requirePermission(PERMISSIONS.DATA_SHARING_MANAGE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const share = await prisma.datasetShare.findUnique({ where: { id: req.params.id } });
    if (!share) throw new NotFoundError('Share record not found');
    await assertDatasetAccess(req.user, share.datasetId, 'ADMIN', req);

    const updated = await prisma.datasetShare.update({
      where: { id: share.id },
      data: { revokedAt: new Date(), revokedById: req.user.id },
    });

    await activityLogService.logFromRequest(req, {
      action: 'DATASET_ACCESS_REVOKED',
      module: AUDIT_MODULES.DATA_SHARING,
      resourceType: 'DatasetShare',
      resourceId: share.id,
      beforeValue: { datasetId: share.datasetId, userId: share.userId, accessLevel: share.accessLevel },
    });

    return sendSuccess(res, { message: 'Access revoked successfully', data: updated });
  })
);

export default router;
