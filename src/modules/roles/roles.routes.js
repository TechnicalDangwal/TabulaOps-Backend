import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS, SYSTEM_ROLE_CODES } from '../../constants/permissions.js';
import { ConflictError, NotFoundError, BadRequestError } from '../../utils/errors.js';
import { parsePagination, buildOrderBy } from '../../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../../utils/response.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';

const router = Router();

const roleCreateSchema = z.object({
  name: z.string().min(2).max(80).trim(),
  code: z
    .string()
    .min(2)
    .max(60)
    .trim()
    .transform((s) => s.toUpperCase().replace(/[^A-Z0-9_]+/g, '_')),
  description: z.string().max(400).optional().nullable(),
  permissionIds: z.array(z.string().uuid()).optional().default([]),
});

const roleUpdateSchema = z.object({
  name: z.string().min(2).max(80).trim().optional(),
  description: z.string().max(400).optional().nullable(),
  permissionIds: z.array(z.string().uuid()).optional(),
});

router.use(requireAuth());

router.get(
  '/',
  requirePermission(PERMISSIONS.ROLES_VIEW),
  asyncHandler(async (req, res) => {
    const pagination = parsePagination(req.query, { defaultLimit: 50 });
    const where = pagination.search
      ? {
          OR: [
            { name: { contains: pagination.search, mode: 'insensitive' } },
            { code: { contains: pagination.search, mode: 'insensitive' } },
          ],
        }
      : {};

    const orderBy = buildOrderBy(pagination.sortBy, pagination.sortOrder, ['name', 'code', 'createdAt'], { name: 'asc' });
    const [items, total] = await Promise.all([
      prisma.role.findMany({
        where,
        skip: pagination.skip,
        take: pagination.take,
        orderBy,
        include: {
          rolePermissions: {
            include: { permission: true },
          },
          _count: {
            select: { userRoles: true },
          },
        },
      }),
      prisma.role.count({ where }),
    ]);

    const mapped = items.map((r) => ({
      id: r.id,
      name: r.name,
      code: r.code,
      description: r.description,
      isSystem: r.isSystem,
      userCount: r._count.userRoles,
      permissions: r.rolePermissions.map((rp) => rp.permission),
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    }));

    return sendPaginated(res, {
      message: 'Roles retrieved',
      items: mapped,
      page: pagination.page,
      limit: pagination.limit,
      total,
    });
  })
);

router.get(
  '/:id',
  requirePermission(PERMISSIONS.ROLES_VIEW),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const role = await prisma.role.findUnique({
      where: { id: req.params.id },
      include: {
        rolePermissions: { include: { permission: true } },
        userRoles: {
          include: {
            user: {
              select: { id: true, fullName: true, email: true, isActive: true, avatarUrl: true },
            },
          },
        },
      },
    });
    if (!role) throw new NotFoundError('Role not found');
    return sendSuccess(res, {
      message: 'Role details retrieved',
      data: {
        id: role.id,
        name: role.name,
        code: role.code,
        description: role.description,
        isSystem: role.isSystem,
        permissions: role.rolePermissions.map((rp) => rp.permission),
        users: role.userRoles.map((ur) => ur.user),
        createdAt: role.createdAt,
        updatedAt: role.updatedAt,
      },
    });
  })
);

router.post(
  '/',
  requirePermission(PERMISSIONS.ROLES_CREATE),
  validate({ body: roleCreateSchema }),
  asyncHandler(async (req, res) => {
    const { name, code, description, permissionIds } = req.body;
    const existing = await prisma.role.findFirst({ where: { OR: [{ name }, { code }] } });
    if (existing) throw new ConflictError('A role with that name or code already exists');

    const created = await prisma.$transaction(async (tx) => {
      const role = await tx.role.create({
        data: { name, code, description: description || null, createdById: req.user.id },
      });
      if (permissionIds.length > 0) {
        await tx.rolePermission.createMany({
          data: permissionIds.map((permissionId) => ({
            roleId: role.id,
            permissionId,
            assignedBy: req.user.id,
          })),
          skipDuplicates: true,
        });
      }
      return tx.role.findUnique({
        where: { id: role.id },
        include: { rolePermissions: { include: { permission: true } } },
      });
    });

    await activityLogService.logFromRequest(req, {
      action: 'ROLE_CREATED',
      module: AUDIT_MODULES.ROLES,
      resourceType: 'Role',
      resourceId: created.id,
      afterValue: { name: created.name, code: created.code, permissionCount: permissionIds.length },
    });

    return sendCreated(res, {
      message: 'Role created successfully',
      data: {
        ...created,
        permissions: created.rolePermissions.map((rp) => rp.permission),
      },
    });
  })
);

router.patch(
  '/:id',
  requirePermission(PERMISSIONS.ROLES_UPDATE),
  validate({ params: z.object({ id: z.string().uuid() }), body: roleUpdateSchema }),
  asyncHandler(async (req, res) => {
    const role = await prisma.role.findUnique({
      where: { id: req.params.id },
      include: { rolePermissions: { select: { permissionId: true } } },
    });
    if (!role) throw new NotFoundError('Role not found');

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.role.update({
        where: { id: role.id },
        data: {
          name: req.body.name ?? role.name,
          description: req.body.description !== undefined ? req.body.description : role.description,
        },
      });

      if (Array.isArray(req.body.permissionIds)) {
        await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
        if (req.body.permissionIds.length > 0) {
          await tx.rolePermission.createMany({
            data: req.body.permissionIds.map((permissionId) => ({
              roleId: role.id,
              permissionId,
              assignedBy: req.user.id,
            })),
            skipDuplicates: true,
          });
        }
      }

      return tx.role.findUnique({
        where: { id: next.id },
        include: { rolePermissions: { include: { permission: true } } },
      });
    });

    await activityLogService.logFromRequest(req, {
      action: 'ROLE_UPDATED',
      module: AUDIT_MODULES.ROLES,
      resourceType: 'Role',
      resourceId: role.id,
      beforeValue: { name: role.name, permissionIds: role.rolePermissions.map((rp) => rp.permissionId) },
      afterValue: { name: updated.name, permissionIds: updated.rolePermissions.map((rp) => rp.permissionId) },
    });

    return sendSuccess(res, {
      message: 'Role updated successfully',
      data: {
        ...updated,
        permissions: updated.rolePermissions.map((rp) => rp.permission),
      },
    });
  })
);

router.post(
  '/:id/clone',
  requirePermission(PERMISSIONS.ROLES_CREATE),
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      name: z.string().min(2).max(80).trim(),
      code: z
        .string()
        .min(2)
        .max(60)
        .trim()
        .transform((s) => s.toUpperCase().replace(/[^A-Z0-9_]+/g, '_')),
    }),
  }),
  asyncHandler(async (req, res) => {
    const source = await prisma.role.findUnique({
      where: { id: req.params.id },
      include: { rolePermissions: true },
    });
    if (!source) throw new NotFoundError('Source role not found');

    const exists = await prisma.role.findFirst({
      where: { OR: [{ name: req.body.name }, { code: req.body.code }] },
    });
    if (exists) throw new ConflictError('A role with that name or code already exists');

    const cloned = await prisma.$transaction(async (tx) => {
      const role = await tx.role.create({
        data: {
          name: req.body.name,
          code: req.body.code,
          description: `Cloned from ${source.name}`,
          isSystem: false,
          createdById: req.user.id,
        },
      });
      if (source.rolePermissions.length > 0) {
        await tx.rolePermission.createMany({
          data: source.rolePermissions.map((rp) => ({
            roleId: role.id,
            permissionId: rp.permissionId,
            assignedBy: req.user.id,
          })),
        });
      }
      return tx.role.findUnique({
        where: { id: role.id },
        include: { rolePermissions: { include: { permission: true } } },
      });
    });

    await activityLogService.logFromRequest(req, {
      action: 'ROLE_CLONED',
      module: AUDIT_MODULES.ROLES,
      resourceType: 'Role',
      resourceId: cloned.id,
      metadata: { sourceRoleId: source.id, sourceRoleCode: source.code },
    });

    return sendCreated(res, {
      message: 'Role cloned successfully',
      data: {
        ...cloned,
        permissions: cloned.rolePermissions.map((rp) => rp.permission),
      },
    });
  })
);

router.delete(
  '/:id',
  requirePermission(PERMISSIONS.ROLES_DELETE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const role = await prisma.role.findUnique({
      where: { id: req.params.id },
      include: { _count: { select: { userRoles: true } } },
    });
    if (!role) throw new NotFoundError('Role not found');
    if (role.isSystem || role.code === SYSTEM_ROLE_CODES.SUPER_ADMIN) {
      throw new BadRequestError('System roles cannot be deleted', 'SYSTEM_ROLE_PROTECTED');
    }
    if (role._count.userRoles > 0) {
      throw new ConflictError(
        `Cannot delete role while ${role._count.userRoles} user(s) are assigned to it. Reassign users first.`,
        'ROLE_IN_USE'
      );
    }

    await prisma.role.delete({ where: { id: role.id } });
    await activityLogService.logFromRequest(req, {
      action: 'ROLE_DELETED',
      module: AUDIT_MODULES.ROLES,
      resourceType: 'Role',
      resourceId: role.id,
      beforeValue: { name: role.name, code: role.code },
    });

    return sendSuccess(res, { message: 'Role deleted successfully' });
  })
);

export default router;
