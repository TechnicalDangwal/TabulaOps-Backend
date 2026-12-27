import { prisma } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { buildOrderBy } from '../../utils/pagination.js';

export const activityLogRepository = {
  async create(entry, tx = prisma) {
    return tx.activityLog.create({
      data: {
        actorUserId: entry.actorUserId || null,
        action: entry.action,
        module: entry.module,
        resourceType: entry.resourceType || null,
        resourceId: entry.resourceId || null,
        ipAddress: entry.ipAddress || null,
        userAgent: entry.userAgent ? String(entry.userAgent).slice(0, 512) : null,
        beforeValue: entry.beforeValue ?? undefined,
        afterValue: entry.afterValue ?? undefined,
        metadata: entry.metadata ?? undefined,
      },
    });
  },

  async findMany({ where, skip, take, sortBy, sortOrder }) {
    const orderBy = buildOrderBy(sortBy, sortOrder, ['createdAt', 'module', 'action'], { createdAt: 'desc' });
    const [items, total] = await Promise.all([
      prisma.activityLog.findMany({
        where,
        skip,
        take,
        orderBy,
        include: {
          actor: {
            select: {
              id: true,
              fullName: true,
              email: true,
              avatarUrl: true,
            },
          },
        },
      }),
      prisma.activityLog.count({ where }),
    ]);
    return { items, total };
  },

  async findById(id) {
    return prisma.activityLog.findUnique({
      where: { id },
      include: {
        actor: {
          select: { id: true, fullName: true, email: true, avatarUrl: true },
        },
      },
    });
  },
};

export const activityLogService = {
  /**
   * Append-only audit log writer. Masks sensitive fields automatically.
   */
  async log(entry, tx = prisma) {
    try {
      const sanitizedBefore = maskSensitiveFields(entry.beforeValue);
      const sanitizedAfter = maskSensitiveFields(entry.afterValue);
      const sanitizedMeta = maskSensitiveFields(entry.metadata);

      return await activityLogRepository.create(
        {
          ...entry,
          beforeValue: sanitizedBefore,
          afterValue: sanitizedAfter,
          metadata: sanitizedMeta,
        },
        tx
      );
    } catch (err) {
      // Never crash a business flow on non-transactional audit failure, but always log it loudly
      logger.error({ err, action: entry.action, module: entry.module }, 'Failed to write activity log');
      if (tx !== prisma) throw err;
      return null;
    }
  },

  async logFromRequest(req, entry, tx = prisma) {
    return this.log(
      {
        actorUserId: entry.actorUserId ?? req?.user?.id ?? null,
        ipAddress: req?.ip || req?.socket?.remoteAddress || null,
        userAgent: req?.headers?.['user-agent'] || null,
        ...entry,
      },
      tx
    );
  },

  async list(filters, pagination) {
    const where = {};
    if (filters.actorUserId) where.actorUserId = filters.actorUserId;
    if (filters.module) where.module = filters.module;
    if (filters.action) where.action = { contains: filters.action, mode: 'insensitive' };
    if (filters.resourceType) where.resourceType = filters.resourceType;
    if (filters.resourceId) where.resourceId = filters.resourceId;
    if (filters.dateFrom || filters.dateTo) {
      where.createdAt = {};
      if (filters.dateFrom) where.createdAt.gte = new Date(filters.dateFrom);
      if (filters.dateTo) where.createdAt.lte = new Date(filters.dateTo);
    }
    if (pagination.search) {
      where.OR = [
        { action: { contains: pagination.search, mode: 'insensitive' } },
        { module: { contains: pagination.search, mode: 'insensitive' } },
        { resourceType: { contains: pagination.search, mode: 'insensitive' } },
        { actor: { email: { contains: pagination.search, mode: 'insensitive' } } },
        { actor: { fullName: { contains: pagination.search, mode: 'insensitive' } } },
      ];
    }

    return activityLogRepository.findMany({
      where,
      skip: pagination.skip,
      take: pagination.take,
      sortBy: pagination.sortBy,
      sortOrder: pagination.sortOrder,
    });
  },

  async getById(id) {
    return activityLogRepository.findById(id);
  },
};

const SENSITIVE_KEYS = /password|secret|token|apikey|authorization|cookie|creditcard|ssn/i;

export function maskSensitiveFields(value) {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(maskSensitiveFields);

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEYS.test(k)) {
      out[k] = '[REDACTED]';
    } else if (v && typeof v === 'object') {
      out[k] = maskSensitiveFields(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}
