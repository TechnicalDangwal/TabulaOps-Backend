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

const router = Router();

router.use(requireAuth());

router.get(
  '/',
  requirePermission(PERMISSIONS.ROLES_VIEW),
  asyncHandler(async (_req, res) => {
    const permissions = await prisma.permission.findMany({
      orderBy: [{ module: 'asc' }, { code: 'asc' }],
    });

    const grouped = permissions.reduce((acc, p) => {
      if (!acc[p.module]) acc[p.module] = [];
      acc[p.module].push(p);
      return acc;
    }, {});

    return sendSuccess(res, {
      message: 'Permissions retrieved',
      data: {
        items: permissions,
        grouped,
      },
    });
  })
);

router.post(
  '/overrides',
  requirePermission(PERMISSIONS.PERMISSIONS_MANAGE),
  validate({
    body: z.object({
      userId: z.string().uuid(),
      permissionId: z.string().uuid(),
      effect: z.enum(['ALLOW', 'DENY']),
      datasetId: z.string().uuid().optional().nullable(),
      reason: z.string().max(400).optional().nullable(),
      expiresAt: z.string().datetime().optional().nullable(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { userId, permissionId, effect, datasetId, reason, expiresAt } = req.body;
    const [user, permission] = await Promise.all([
      prisma.user.findUnique({ where: { id: userId } }),
      prisma.permission.findUnique({ where: { id: permissionId } }),
    ]);
    if (!user || user.deletedAt) throw new NotFoundError('Target user not found');
    if (!permission) throw new NotFoundError('Permission not found');

    const override = await prisma.userPermissionOverride.create({
      data: {
        userId,
        permissionId,
        effect,
        datasetId: datasetId || null,
        reason: reason || null,
        expiresAt: expiresAt ? new Date(expiresAt) : null,
        grantedById: req.user.id,
      },
      include: { permission: true },
    });

    await activityLogService.logFromRequest(req, {
      action: 'PERMISSION_OVERRIDE_CREATED',
      module: AUDIT_MODULES.PERMISSIONS,
      resourceType: 'UserPermissionOverride',
      resourceId: override.id,
      afterValue: {
        userId,
        permissionCode: permission.code,
        effect,
        datasetId: datasetId || null,
        expiresAt: expiresAt || null,
      },
    });

    return sendCreated(res, {
      message: `Permission override (${effect}) applied`,
      data: override,
    });
  })
);

router.delete(
  '/overrides/:id',
  requirePermission(PERMISSIONS.PERMISSIONS_MANAGE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.userPermissionOverride.findUnique({
      where: { id: req.params.id },
      include: { permission: true },
    });
    if (!existing) throw new NotFoundError('Permission override not found');

    await prisma.userPermissionOverride.delete({ where: { id: existing.id } });
    await activityLogService.logFromRequest(req, {
      action: 'PERMISSION_OVERRIDE_REMOVED',
      module: AUDIT_MODULES.PERMISSIONS,
      resourceType: 'UserPermissionOverride',
      resourceId: existing.id,
      beforeValue: {
        userId: existing.userId,
        permissionCode: existing.permission.code,
        effect: existing.effect,
      },
    });

    return sendSuccess(res, { message: 'Permission override removed' });
  })
);

export default router;
