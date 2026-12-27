import { prisma } from '../../config/prisma.js';
import { hasPermission } from '../../middlewares/auth.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import { ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';

const LEVEL_RANK = { READ: 1, WRITE: 2, ADMIN: 3 };

/**
 * Evaluates whether a user has the required access level on a dataset.
 * Security rule: Does NOT silently grant admins access to private datasets unless
 * they explicitly hold DATASET_VIEW_ALL (and such privileged reads are audited).
 */
export async function assertDatasetAccess(user, datasetId, requiredLevel = 'READ', req = null) {
  const dataset = await prisma.dataset.findUnique({
    where: { id: datasetId },
    include: {
      columns: { orderBy: { orderIndex: 'asc' } },
      owner: { select: { id: true, fullName: true, email: true } },
    },
  });

  if (!dataset || dataset.deletedAt) {
    throw new NotFoundError('Dataset not found', 'DATASET_NOT_FOUND');
  }

  // Owner has full access
  if (dataset.ownerId === user.id) {
    return { dataset, accessLevel: 'ADMIN', via: 'owner' };
  }

  // Explicit active share
  const now = new Date();
  const share = await prisma.datasetShare.findFirst({
    where: {
      datasetId,
      recordId: null,
      userId: user.id,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
    orderBy: { createdAt: 'desc' },
  });

  if (share) {
    if (LEVEL_RANK[share.accessLevel] >= LEVEL_RANK[requiredLevel]) {
      return { dataset, accessLevel: share.accessLevel, via: 'share', shareId: share.id };
    }
    throw new ForbiddenError(`This action requires ${requiredLevel} access to the dataset (you have ${share.accessLevel}).`);
  }

  // Public (non-private) dataset allows READ to users with DATASET_VIEW
  if (!dataset.isPrivate && requiredLevel === 'READ' && hasPermission(user, PERMISSIONS.DATASET_VIEW, datasetId)) {
    return { dataset, accessLevel: 'READ', via: 'public' };
  }

  // Configurable privileged policy: Super Admin or DATASET_VIEW_ALL with audit log
  if (hasPermission(user, PERMISSIONS.DATASET_VIEW_ALL, datasetId)) {
    if (dataset.isPrivate && req) {
      await activityLogService.logFromRequest(req, {
        action: 'PRIVILEGED_DATASET_ACCESS',
        module: AUDIT_MODULES.DATASETS,
        resourceType: 'Dataset',
        resourceId: datasetId,
        metadata: { ownerId: dataset.ownerId, requiredLevel, reason: 'DATASET_VIEW_ALL_POLICY' },
      });
    }
    return { dataset, accessLevel: 'ADMIN', via: 'policy' };
  }

  throw new ForbiddenError('You do not have access to this dataset', 'DATASET_ACCESS_DENIED');
}

export async function buildAccessibleDatasetWhere(user) {
  if (hasPermission(user, PERMISSIONS.DATASET_VIEW_ALL)) {
    return { deletedAt: null };
  }
  const shares = await prisma.datasetShare.findMany({
    where: {
      userId: user.id,
      recordId: null,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
    select: { datasetId: true },
  });
  const sharedIds = shares.map((s) => s.datasetId);

  return {
    deletedAt: null,
    OR: [
      { ownerId: user.id },
      { isPrivate: false },
      ...(sharedIds.length > 0 ? [{ id: { in: sharedIds } }] : []),
    ],
  };
}
