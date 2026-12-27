import { Router } from 'express';
import { prisma } from '../../config/prisma.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { sendSuccess } from '../../utils/response.js';

const router = Router();
router.use(requireAuth());

function parseDateRange(query) {
  const days = Math.min(365, Math.max(1, Number.parseInt(query.days, 10) || 30));
  const dateTo = query.dateTo ? new Date(query.dateTo) : new Date();
  const dateFrom = query.dateFrom ? new Date(query.dateFrom) : new Date(dateTo.getTime() - days * 86400000);
  return { dateFrom, dateTo, days };
}

function formatDayBuckets(dateFrom, dateTo) {
  const map = new Map();
  const cursor = new Date(dateFrom);
  cursor.setHours(0, 0, 0, 0);
  const end = new Date(dateTo);
  while (cursor <= end) {
    const key = cursor.toISOString().slice(0, 10);
    map.set(key, 0);
    cursor.setDate(cursor.getDate() + 1);
  }
  return map;
}

router.get(
  '/summary',
  requirePermission(PERMISSIONS.DASHBOARD_VIEW),
  asyncHandler(async (req, res) => {
    const { dateFrom, dateTo, days } = parseDateRange(req.query);

    const [
      totalUsers,
      activeUsers,
      inactiveUsers,
      totalRoles,
      totalPermissions,
      totalDatasets,
      totalRecords,
      totalMigrations,
      successfulMigrations,
      failedMigrations,
      totalUploadedFiles,
      failedFiles,
      totalOcrJobs,
      completedOcrJobs,
      failedOcrJobs,
      recentActivities,
      recentModifications,
      recentUsers,
      recentMigrations,
      activityRows,
      migrationRows,
      revisionRows,
      userGrowthRows,
      ocrStatusRows,
    ] = await Promise.all([
      prisma.user.count({ where: { deletedAt: null } }),
      prisma.user.count({ where: { deletedAt: null, isActive: true } }),
      prisma.user.count({ where: { deletedAt: null, isActive: false } }),
      prisma.role.count(),
      prisma.permission.count(),
      prisma.dataset.count({ where: { deletedAt: null } }),
      prisma.datasetRecord.count({ where: { deletedAt: null } }),
      prisma.migration.count(),
      prisma.migration.count({ where: { status: { in: ['COMPLETED', 'COMPLETED_WITH_ERRORS'] } } }),
      prisma.migration.count({ where: { status: 'FAILED' } }),
      prisma.fileAsset.count({ where: { deletedAt: null, processingStatus: 'UPLOADED' } }),
      prisma.fileAsset.count({ where: { deletedAt: null, processingStatus: 'FAILED' } }),
      prisma.ocrJob.count(),
      prisma.ocrJob.count({ where: { status: { in: ['COMPLETED', 'REVIEWED', 'APPROVED'] } } }),
      prisma.ocrJob.count({ where: { status: 'FAILED' } }),
      prisma.activityLog.findMany({
        take: 10,
        orderBy: { createdAt: 'desc' },
        include: { actor: { select: { id: true, fullName: true, email: true } } },
      }),
      prisma.recordRevision.findMany({
        take: 8,
        orderBy: { createdAt: 'desc' },
        include: {
          modifiedBy: { select: { id: true, fullName: true, email: true } },
          dataset: { select: { id: true, name: true } },
        },
      }),
      prisma.user.findMany({
        where: { deletedAt: null },
        take: 6,
        orderBy: { createdAt: 'desc' },
        select: { id: true, fullName: true, email: true, isActive: true, createdAt: true },
      }),
      prisma.migration.findMany({
        take: 6,
        orderBy: { createdAt: 'desc' },
        include: { createdBy: { select: { id: true, fullName: true } } },
      }),
      prisma.activityLog.findMany({
        where: { createdAt: { gte: dateFrom, lte: dateTo } },
        select: { createdAt: true },
      }),
      prisma.migration.findMany({
        where: { createdAt: { gte: dateFrom, lte: dateTo } },
        select: { createdAt: true, status: true },
      }),
      prisma.recordRevision.findMany({
        where: { createdAt: { gte: dateFrom, lte: dateTo } },
        select: { createdAt: true },
      }),
      prisma.user.findMany({
        where: { deletedAt: null, createdAt: { gte: dateFrom, lte: dateTo } },
        select: { createdAt: true },
      }),
      prisma.ocrJob.groupBy({
        by: ['status'],
        _count: { status: true },
      }),
    ]);

    const activityBuckets = formatDayBuckets(dateFrom, dateTo);
    for (const r of activityRows) {
      const k = r.createdAt.toISOString().slice(0, 10);
      if (activityBuckets.has(k)) activityBuckets.set(k, activityBuckets.get(k) + 1);
    }

    const modBuckets = formatDayBuckets(dateFrom, dateTo);
    for (const r of revisionRows) {
      const k = r.createdAt.toISOString().slice(0, 10);
      if (modBuckets.has(k)) modBuckets.set(k, modBuckets.get(k) + 1);
    }

    const userBuckets = formatDayBuckets(dateFrom, dateTo);
    for (const r of userGrowthRows) {
      const k = r.createdAt.toISOString().slice(0, 10);
      if (userBuckets.has(k)) userBuckets.set(k, userBuckets.get(k) + 1);
    }

    const migBuckets = new Map();
    for (const day of activityBuckets.keys()) {
      migBuckets.set(day, { date: day, completed: 0, failed: 0, other: 0 });
    }
    for (const m of migrationRows) {
      const k = m.createdAt.toISOString().slice(0, 10);
      const bucket = migBuckets.get(k);
      if (!bucket) continue;
      if (['COMPLETED', 'COMPLETED_WITH_ERRORS'].includes(m.status)) bucket.completed += 1;
      else if (m.status === 'FAILED') bucket.failed += 1;
      else bucket.other += 1;
    }

    const toSeries = (map) => Array.from(map.entries()).map(([date, count]) => ({ date, count }));

    return sendSuccess(res, {
      message: 'Dashboard analytics retrieved',
      data: {
        range: { dateFrom, dateTo, days },
        kpis: {
          totalUsers,
          activeUsers,
          inactiveUsers,
          totalRoles,
          totalPermissions,
          totalDatasets,
          totalRecords,
          totalMigrations,
          successfulMigrations,
          failedMigrations,
          totalUploadedFiles,
          failedFiles,
          totalOcrJobs,
          completedOcrJobs,
          failedOcrJobs,
        },
        charts: {
          userActivity: toSeries(activityBuckets),
          migrationActivity: Array.from(migBuckets.values()),
          dataModifications: toSeries(modBuckets),
          userGrowth: toSeries(userBuckets),
          ocrStats: ocrStatusRows.map((row) => ({ status: row.status, count: row._count.status })),
        },
        recent: {
          activities: recentActivities,
          modifications: recentModifications,
          users: recentUsers,
          migrations: recentMigrations,
        },
      },
    });
  })
);

export default router;
