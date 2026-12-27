import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
} from '../../utils/errors.js';
import {
  generateSecureToken,
  generateTemporaryPassword,
  hashPassword,
  sanitizeUser,
  sha256,
} from '../../utils/crypto.js';
import { buildOrderBy, parsePagination } from '../../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../../utils/response.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';

const router = Router();

const createUserSchema = z.object({
  fullName: z.string().min(2).max(120).trim(),
  email: z.string().email().max(255).transform((s) => s.toLowerCase().trim()),
  roleIds: z.array(z.string().uuid()).optional().default([]),
  datasetAccess: z
    .array(
      z.object({
        datasetId: z.string().uuid(),
        accessLevel: z.enum(['READ', 'WRITE', 'ADMIN']).default('READ'),
        expiresAt: z.string().datetime().optional().nullable(),
      })
    )
    .optional()
    .default([]),
  sendInvitation: z.boolean().optional().default(true),
  isActive: z.boolean().optional().default(true),
});

const updateUserSchema = z.object({
  fullName: z.string().min(2).max(120).trim().optional(),
  isActive: z.boolean().optional(),
  roleIds: z.array(z.string().uuid()).optional(),
});

router.use(requireAuth());

router.get(
  '/',
  requirePermission(PERMISSIONS.USERS_VIEW),
  asyncHandler(async (req, res) => {
    const pagination = parsePagination(req.query);
    const where = { deletedAt: null };
    if (req.query.isActive === 'true') where.isActive = true;
    if (req.query.isActive === 'false') where.isActive = false;
    if (req.query.roleId) {
      where.userRoles = { some: { roleId: String(req.query.roleId) } };
    }
    if (pagination.search) {
      where.OR = [
        { fullName: { contains: pagination.search, mode: 'insensitive' } },
        { email: { contains: pagination.search, mode: 'insensitive' } },
      ];
    }

    const orderBy = buildOrderBy(
      pagination.sortBy,
      pagination.sortOrder,
      ['fullName', 'email', 'createdAt', 'lastLoginAt', 'isActive'],
      { createdAt: 'desc' }
    );

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        skip: pagination.skip,
        take: pagination.take,
        orderBy,
        include: {
          userRoles: { include: { role: { select: { id: true, name: true, code: true } } } },
          _count: {
            select: {
              ownedDatasets: true,
              datasetSharesReceived: true,
              permissionOverrides: true,
            },
          },
        },
      }),
      prisma.user.count({ where }),
    ]);

    const items = users.map((u) => ({
      ...sanitizeUser(u),
      roles: u.userRoles.map((ur) => ur.role),
      counts: u._count,
    }));

    return sendPaginated(res, {
      message: 'Users retrieved',
      items,
      page: pagination.page,
      limit: pagination.limit,
      total,
    });
  })
);

router.get(
  '/options',
  requireAuth(),
  asyncHandler(async (req, res) => {
    const users = await prisma.user.findMany({
      where: { deletedAt: null, isActive: true },
      orderBy: { fullName: 'asc' },
      take: 100,
      select: { id: true, fullName: true, email: true, avatarUrl: true },
    });
    return sendSuccess(res, { message: 'User options retrieved', data: users });
  })
);

router.get(
  '/:id',
  requirePermission(PERMISSIONS.USERS_VIEW),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      include: {
        userRoles: { include: { role: { select: { id: true, name: true, code: true } } } },
        permissionOverrides: {
          include: {
            permission: { select: { id: true, code: true, name: true, module: true } },
            dataset: { select: { id: true, name: true } },
          },
        },
        datasetSharesReceived: {
          where: { revokedAt: null },
          include: { dataset: { select: { id: true, name: true } } },
        },
        createdBy: { select: { id: true, fullName: true, email: true } },
      },
    });
    if (!user || user.deletedAt) throw new NotFoundError('User not found');

    return sendSuccess(res, {
      message: 'User details retrieved',
      data: {
        ...sanitizeUser(user),
        roles: user.userRoles.map((ur) => ur.role),
        permissionOverrides: user.permissionOverrides,
        datasetShares: user.datasetSharesReceived,
        createdBy: user.createdBy,
      },
    });
  })
);

router.post(
  '/',
  requirePermission(PERMISSIONS.USERS_CREATE),
  validate({ body: createUserSchema }),
  asyncHandler(async (req, res) => {
    const { fullName, email, roleIds, datasetAccess, sendInvitation, isActive } = req.body;
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing && !existing.deletedAt) {
      throw new ConflictError('A user with this email address already exists', 'EMAIL_EXISTS');
    }

    // Generate cryptographically secure temporary password (never saved in plain text!)
    const tempPassword = generateTemporaryPassword(16);
    const passwordHash = await hashPassword(tempPassword);
    const rawInviteToken = sendInvitation ? generateSecureToken(32) : null;

    const created = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          fullName,
          passwordHash,
          authProvider: 'LOCAL',
          isActive,
          emailVerified: false,
          mustChangePassword: true,
          createdById: req.user.id,
        },
      });

      if (roleIds.length > 0) {
        await tx.userRole.createMany({
          data: roleIds.map((roleId) => ({
            userId: user.id,
            roleId,
            assignedBy: req.user.id,
          })),
          skipDuplicates: true,
        });
      }

      if (datasetAccess.length > 0) {
        for (const share of datasetAccess) {
          await tx.datasetShare.create({
            data: {
              datasetId: share.datasetId,
              userId: user.id,
              accessLevel: share.accessLevel,
              expiresAt: share.expiresAt ? new Date(share.expiresAt) : null,
              grantedById: req.user.id,
            },
          });
        }
      }

      if (rawInviteToken) {
        await tx.invitation.create({
          data: {
            email,
            fullName,
            tokenHash: sha256(rawInviteToken),
            roleId: roleIds[0] || null,
            datasetAccess: datasetAccess.length > 0 ? datasetAccess : undefined,
            invitedById: req.user.id,
            expiresAt: new Date(Date.now() + 72 * 60 * 60 * 1000), // 72 hours
          },
        });
      }

      return tx.user.findUnique({
        where: { id: user.id },
        include: { userRoles: { include: { role: { select: { id: true, name: true, code: true } } } } },
      });
    });

    await activityLogService.logFromRequest(req, {
      action: 'USER_CREATED',
      module: AUDIT_MODULES.USERS,
      resourceType: 'User',
      resourceId: created.id,
      afterValue: {
        email: created.email,
        fullName: created.fullName,
        roleIds,
        mustChangePassword: true,
      },
    });

    return sendCreated(res, {
      message: 'User created. Deliver the temporary credential securely; a password change is required on first login.',
      data: {
        user: {
          ...sanitizeUser(created),
          roles: created.userRoles.map((ur) => ur.role),
        },
        temporaryPassword: tempPassword, // Shown once to admin creator, never stored in plain text
        invitationUrl: rawInviteToken ? `${env.FRONTEND_URL}/accept-invitation?token=${rawInviteToken}` : null,
      },
    });
  })
);

router.patch(
  '/:id',
  requirePermission(PERMISSIONS.USERS_UPDATE),
  validate({ params: z.object({ id: z.string().uuid() }), body: updateUserSchema }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.user.findUnique({
      where: { id: req.params.id },
      include: { userRoles: true },
    });
    if (!existing || existing.deletedAt) throw new NotFoundError('User not found');

    if (existing.id === req.user.id && req.body.isActive === false) {
      throw new BadRequestError('You cannot deactivate your own account', 'SELF_DEACTIVATION_BLOCKED');
    }

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.user.update({
        where: { id: existing.id },
        data: {
          fullName: req.body.fullName ?? existing.fullName,
          isActive: req.body.isActive !== undefined ? req.body.isActive : existing.isActive,
        },
      });

      if (req.body.isActive === false) {
        await tx.refreshToken.updateMany({
          where: { userId: existing.id, revokedAt: null },
          data: { revokedAt: new Date() },
        });
      }

      if (Array.isArray(req.body.roleIds)) {
        await tx.userRole.deleteMany({ where: { userId: existing.id } });
        if (req.body.roleIds.length > 0) {
          await tx.userRole.createMany({
            data: req.body.roleIds.map((roleId) => ({
              userId: existing.id,
              roleId,
              assignedBy: req.user.id,
            })),
            skipDuplicates: true,
          });
        }
      }

      return tx.user.findUnique({
        where: { id: next.id },
        include: { userRoles: { include: { role: { select: { id: true, name: true, code: true } } } } },
      });
    });

    await activityLogService.logFromRequest(req, {
      action: req.body.isActive === false ? 'USER_DEACTIVATED' : 'USER_UPDATED',
      module: AUDIT_MODULES.USERS,
      resourceType: 'User',
      resourceId: existing.id,
      beforeValue: {
        fullName: existing.fullName,
        isActive: existing.isActive,
        roleIds: existing.userRoles.map((ur) => ur.roleId),
      },
      afterValue: {
        fullName: updated.fullName,
        isActive: updated.isActive,
        roleIds: updated.userRoles.map((ur) => ur.roleId),
      },
    });

    return sendSuccess(res, {
      message: 'User updated successfully',
      data: {
        ...sanitizeUser(updated),
        roles: updated.userRoles.map((ur) => ur.role),
      },
    });
  })
);

router.post(
  '/:id/reset-credentials',
  requirePermission(PERMISSIONS.USERS_UPDATE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.deletedAt) throw new NotFoundError('User not found');

    const tempPassword = generateTemporaryPassword(16);
    const passwordHash = await hashPassword(tempPassword);

    await prisma.$transaction([
      prisma.user.update({
        where: { id: existing.id },
        data: {
          passwordHash,
          mustChangePassword: true,
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      }),
      prisma.refreshToken.updateMany({
        where: { userId: existing.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    await activityLogService.logFromRequest(req, {
      action: 'USER_CREDENTIALS_RESET',
      module: AUDIT_MODULES.USERS,
      resourceType: 'User',
      resourceId: existing.id,
    });

    return sendSuccess(res, {
      message: 'Temporary credential generated. Deliver securely; password change is forced on next login.',
      data: { temporaryPassword: tempPassword },
    });
  })
);

router.delete(
  '/:id',
  requirePermission(PERMISSIONS.USERS_DELETE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!existing || existing.deletedAt) throw new NotFoundError('User not found');
    if (existing.id === req.user.id) {
      throw new BadRequestError('You cannot delete your own account', 'SELF_DELETE_BLOCKED');
    }

    await prisma.$transaction([
      prisma.user.update({
        where: { id: existing.id },
        data: { deletedAt: new Date(), isActive: false },
      }),
      prisma.refreshToken.updateMany({
        where: { userId: existing.id, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    await activityLogService.logFromRequest(req, {
      action: 'USER_DELETED',
      module: AUDIT_MODULES.USERS,
      resourceType: 'User',
      resourceId: existing.id,
      beforeValue: sanitizeUser(existing),
    });

    return sendSuccess(res, { message: 'User deleted successfully' });
  })
);

export default router;
