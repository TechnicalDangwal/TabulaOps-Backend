import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import { ConflictError, NotFoundError } from '../../utils/errors.js';
import { computeRowHash } from '../../utils/crypto.js';
import { parsePagination } from '../../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../../utils/response.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { assertDatasetAccess } from '../datasets/datasetAccess.service.js';
import { coerceCellValue } from '../migration/urlClassifier.js';

function coerceRecordData(rawInput = {}, columns = []) {
  const typeByKey = new Map(columns.map((c) => [c.key, c.dataType]));
  const result = {};
  for (const [key, value] of Object.entries(rawInput)) {
    if (value && typeof value === 'object') {
      result[key] = value; // preserve structured references (e.g. file assets)
      continue;
    }
    const targetType = typeByKey.get(key);
    result[key] = targetType ? coerceCellValue(value, targetType) : value;
  }
  return result;
}

const router = Router({ mergeParams: true });
router.use(requireAuth());

// GET /api/v1/datasets/:datasetId/records
router.get(
  '/',
  requirePermission(PERMISSIONS.DATASET_VIEW),
  validate({ params: z.object({ datasetId: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.datasetId, 'READ', req);
    const pagination = parsePagination(req.query, { defaultLimit: 25, maxLimit: 200 });

    // Build dynamic search/filter safely using parameterized Prisma JSONB queries
    const where = {
      datasetId: dataset.id,
      deletedAt: null,
    };

    const filterKey = typeof req.query.filterKey === 'string' ? req.query.filterKey : null;
    const filterValue = typeof req.query.filterValue === 'string' ? req.query.filterValue : null;

    let items;
    let total;

    if (pagination.search) {
      const pattern = `%${pagination.search}%`;
      const [rows, countRows] = await Promise.all([
        prisma.$queryRaw`
          SELECT id, dataset_id AS "datasetId", source_row_number AS "sourceRowNumber",
                 data, raw_data AS "rawData", version, created_by_id AS "createdById",
                 updated_by_id AS "updatedById", created_at AS "createdAt", updated_at AS "updatedAt"
          FROM dataset_records
          WHERE dataset_id = ${dataset.id}
            AND deleted_at IS NULL
            AND data::text ILIKE ${pattern}
          ORDER BY source_row_number ASC NULLS LAST, created_at ASC
          LIMIT ${pagination.take} OFFSET ${pagination.skip}
        `,
        prisma.$queryRaw`
          SELECT COUNT(*)::int AS count
          FROM dataset_records
          WHERE dataset_id = ${dataset.id}
            AND deleted_at IS NULL
            AND data::text ILIKE ${pattern}
        `,
      ]);
      items = rows;
      total = countRows?.[0]?.count || 0;
    } else if (filterKey && filterValue && dataset.columns.some((c) => c.key === filterKey)) {
      const pattern = `%${filterValue}%`;
      const [rows, countRows] = await Promise.all([
        prisma.$queryRaw`
          SELECT id, dataset_id AS "datasetId", source_row_number AS "sourceRowNumber",
                 data, raw_data AS "rawData", version, created_by_id AS "createdById",
                 updated_by_id AS "updatedById", created_at AS "createdAt", updated_at AS "updatedAt"
          FROM dataset_records
          WHERE dataset_id = ${dataset.id}
            AND deleted_at IS NULL
            AND (data ->> ${filterKey}) ILIKE ${pattern}
          ORDER BY source_row_number ASC NULLS LAST, created_at ASC
          LIMIT ${pagination.take} OFFSET ${pagination.skip}
        `,
        prisma.$queryRaw`
          SELECT COUNT(*)::int AS count
          FROM dataset_records
          WHERE dataset_id = ${dataset.id}
            AND deleted_at IS NULL
            AND (data ->> ${filterKey}) ILIKE ${pattern}
        `,
      ]);
      items = rows;
      total = countRows?.[0]?.count || 0;
    } else {
      const orderBy =
        pagination.sortBy === 'updatedAt'
          ? { updatedAt: pagination.sortOrder }
          : pagination.sortBy === 'createdAt'
            ? { createdAt: pagination.sortOrder }
            : [{ sourceRowNumber: 'asc' }, { createdAt: 'asc' }];

      [items, total] = await Promise.all([
        prisma.datasetRecord.findMany({ where, skip: pagination.skip, take: pagination.take, orderBy }),
        prisma.datasetRecord.count({ where }),
      ]);
    }

    return sendPaginated(res, {
      message: 'Dataset records retrieved',
      items,
      page: pagination.page,
      limit: pagination.limit,
      total,
      extraMeta: { columns: dataset.columns },
    });
  })
);

// POST /api/v1/datasets/:datasetId/records
router.post(
  '/',
  requirePermission(PERMISSIONS.DATA_RECORD_CREATE),
  validate({
    params: z.object({ datasetId: z.string().uuid() }),
    body: z.object({ data: z.record(z.any()) }),
  }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.datasetId, 'WRITE', req);
    const coercedData = coerceRecordData(req.body.data, dataset.columns);

    const record = await prisma.$transaction(async (tx) => {
      const maxRow = await tx.datasetRecord.aggregate({
        where: { datasetId: dataset.id },
        _max: { sourceRowNumber: true },
      });
      const nextRowNumber = (maxRow._max.sourceRowNumber || 0) + 1;

      const created = await tx.datasetRecord.create({
        data: {
          datasetId: dataset.id,
          sourceRowNumber: nextRowNumber,
          data: coercedData,
          rawData: req.body.data,
          rowHash: computeRowHash(coercedData),
          version: 1,
          createdById: req.user.id,
          updatedById: req.user.id,
        },
      });

      await tx.dataset.update({
        where: { id: dataset.id },
        data: { rowCount: { increment: 1 } },
      });

      await tx.recordRevision.create({
        data: {
          datasetId: dataset.id,
          recordId: created.id,
          columnName: null,
          previousValue: null,
          newValue: coercedData,
          operationType: 'CREATE',
          versionBefore: 0,
          versionAfter: 1,
          modifiedById: req.user.id,
        },
      });

      return created;
    });

    await activityLogService.logFromRequest(req, {
      action: 'RECORD_CREATED',
      module: AUDIT_MODULES.DATA_RECORDS,
      resourceType: 'DatasetRecord',
      resourceId: record.id,
      metadata: { datasetId: dataset.id },
      afterValue: record.data,
    });

    return sendCreated(res, { message: 'Record created', data: record });
  })
);

// PATCH /api/v1/datasets/:datasetId/records/:recordId (with Optimistic Concurrency Control)
router.patch(
  '/:recordId',
  requirePermission(PERMISSIONS.DATA_RECORD_UPDATE),
  validate({
    params: z.object({ datasetId: z.string().uuid(), recordId: z.string().uuid() }),
    body: z.object({
      data: z.record(z.any()),
      version: z.number().int().positive(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.datasetId, 'WRITE', req);

    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.datasetRecord.findFirst({
        where: { id: req.params.recordId, datasetId: dataset.id, deletedAt: null },
      });
      if (!existing) throw new NotFoundError('Record not found');

      if (existing.version !== req.body.version) {
        throw new ConflictError(
          'This record was modified by another user. Please refresh and try again.',
          'OPTIMISTIC_LOCK_CONFLICT',
          [{ currentVersion: existing.version, submittedVersion: req.body.version }]
        );
      }

      const coercedPatch = coerceRecordData(req.body.data, dataset.columns);
      const merged = { ...(existing.data || {}), ...coercedPatch };
      const updateResult = await tx.datasetRecord.updateMany({
        where: { id: existing.id, version: req.body.version },
        data: {
          data: merged,
          rowHash: computeRowHash(merged),
          version: { increment: 1 },
          updatedById: req.user.id,
        },
      });

      if (updateResult.count === 0) {
        throw new ConflictError('Concurrent modification detected. Please refresh.', 'OPTIMISTIC_LOCK_CONFLICT');
      }

      const nextRecord = await tx.datasetRecord.findUnique({ where: { id: existing.id } });

      // Record granular cell-level revisions for every changed column
      const revisions = [];
      for (const [colKey, nextVal] of Object.entries(coercedPatch)) {
        const prevVal = existing.data?.[colKey];
        if (JSON.stringify(prevVal) !== JSON.stringify(nextVal)) {
          revisions.push({
            datasetId: dataset.id,
            recordId: existing.id,
            columnName: colKey,
            previousValue: prevVal ?? null,
            newValue: nextVal ?? null,
            operationType:
              nextVal && typeof nextVal === 'object' && nextVal.type === 'file' ? 'FILE_REPLACE' : 'UPDATE',
            versionBefore: existing.version,
            versionAfter: nextRecord.version,
            modifiedById: req.user.id,
          });
        }
      }

      if (revisions.length > 0) {
        await tx.recordRevision.createMany({ data: revisions });
      }

      return { existing, nextRecord, revisions };
    });

    await activityLogService.logFromRequest(req, {
      action: 'RECORD_UPDATED',
      module: AUDIT_MODULES.DATA_RECORDS,
      resourceType: 'DatasetRecord',
      resourceId: updated.nextRecord.id,
      beforeValue: updated.existing.data,
      afterValue: updated.nextRecord.data,
      metadata: { datasetId: dataset.id, changedColumns: updated.revisions.map((r) => r.columnName) },
    });

    return sendSuccess(res, { message: 'Record updated', data: updated.nextRecord });
  })
);

// GET /api/v1/datasets/:datasetId/records/:recordId/revisions
router.get(
  '/:recordId/revisions',
  requirePermission(PERMISSIONS.DATASET_VIEW),
  validate({
    params: z.object({ datasetId: z.string().uuid(), recordId: z.string().uuid() }),
  }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.datasetId, 'READ', req);
    const columnName = typeof req.query.columnName === 'string' ? req.query.columnName : undefined;
    const revisions = await prisma.recordRevision.findMany({
      where: {
        datasetId: dataset.id,
        recordId: req.params.recordId,
        ...(columnName ? { columnName } : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: {
        modifiedBy: { select: { id: true, fullName: true, email: true } },
      },
    });
    return sendSuccess(res, { message: 'Revision history retrieved', data: revisions });
  })
);

// POST /api/v1/datasets/:datasetId/records/:recordId/rollback
router.post(
  '/:recordId/rollback',
  requirePermission(PERMISSIONS.DATA_RECORD_ROLLBACK),
  validate({
    params: z.object({ datasetId: z.string().uuid(), recordId: z.string().uuid() }),
    body: z.object({ revisionId: z.string().uuid() }),
  }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.datasetId, 'WRITE', req);

    const restored = await prisma.$transaction(async (tx) => {
      const revision = await tx.recordRevision.findFirst({
        where: { id: req.body.revisionId, datasetId: dataset.id, recordId: req.params.recordId },
      });
      if (!revision) throw new NotFoundError('Revision not found');

      const record = await tx.datasetRecord.findFirst({
        where: { id: req.params.recordId, datasetId: dataset.id },
      });
      if (!record) throw new NotFoundError('Record not found');

      const prevData = record.data || {};
      const nextData = revision.columnName
        ? { ...prevData, [revision.columnName]: revision.previousValue }
        : revision.previousValue || prevData;

      const updated = await tx.datasetRecord.update({
        where: { id: record.id },
        data: {
          data: nextData,
          deletedAt: null,
          rowHash: computeRowHash(nextData),
          version: { increment: 1 },
          updatedById: req.user.id,
        },
      });

      await tx.recordRevision.create({
        data: {
          datasetId: dataset.id,
          recordId: record.id,
          columnName: revision.columnName,
          previousValue: prevData,
          newValue: nextData,
          operationType: 'ROLLBACK',
          versionBefore: record.version,
          versionAfter: updated.version,
          modifiedById: req.user.id,
          metadata: { rolledBackFromRevisionId: revision.id },
        },
      });

      return updated;
    });

    await activityLogService.logFromRequest(req, {
      action: 'RECORD_ROLLED_BACK',
      module: AUDIT_MODULES.DATA_RECORDS,
      resourceType: 'DatasetRecord',
      resourceId: restored.id,
      metadata: { datasetId: dataset.id, revisionId: req.body.revisionId },
    });

    return sendSuccess(res, { message: 'Record rolled back successfully', data: restored });
  })
);

// POST /api/v1/datasets/:datasetId/records/bulk-delete
router.post(
  '/bulk-delete',
  requirePermission(PERMISSIONS.DATA_RECORD_DELETE),
  validate({
    params: z.object({ datasetId: z.string().uuid() }),
    body: z.object({ recordIds: z.array(z.string().uuid()).min(1).max(500) }),
  }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.datasetId, 'WRITE', req);

    const count = await prisma.$transaction(async (tx) => {
      const result = await tx.datasetRecord.updateMany({
        where: { id: { in: req.body.recordIds }, datasetId: dataset.id, deletedAt: null },
        data: { deletedAt: new Date(), updatedById: req.user.id },
      });

      await tx.dataset.update({
        where: { id: dataset.id },
        data: { rowCount: { decrement: result.count } },
      });

      return result.count;
    });

    await activityLogService.logFromRequest(req, {
      action: 'RECORDS_BULK_DELETED',
      module: AUDIT_MODULES.DATA_RECORDS,
      resourceType: 'Dataset',
      resourceId: dataset.id,
      metadata: { deletedCount: count },
    });

    return sendSuccess(res, { message: `${count} record(s) deleted`, data: { deletedCount: count } });
  })
);

// DELETE /api/v1/datasets/:datasetId/records/:recordId
router.delete(
  '/:recordId',
  requirePermission(PERMISSIONS.DATA_RECORD_DELETE),
  validate({
    params: z.object({ datasetId: z.string().uuid(), recordId: z.string().uuid() }),
  }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.datasetId, 'WRITE', req);

    const existing = await prisma.$transaction(async (tx) => {
      const record = await tx.datasetRecord.findFirst({
        where: { id: req.params.recordId, datasetId: dataset.id, deletedAt: null },
      });
      if (!record) throw new NotFoundError('Record not found');

      await tx.datasetRecord.update({
        where: { id: record.id },
        data: { deletedAt: new Date(), version: { increment: 1 }, updatedById: req.user.id },
      });

      await tx.dataset.update({
        where: { id: dataset.id },
        data: { rowCount: { decrement: 1 } },
      });

      await tx.recordRevision.create({
        data: {
          datasetId: dataset.id,
          recordId: record.id,
          columnName: null,
          previousValue: record.data,
          newValue: null,
          operationType: 'DELETE',
          versionBefore: record.version,
          versionAfter: record.version + 1,
          modifiedById: req.user.id,
        },
      });

      return record;
    });

    await activityLogService.logFromRequest(req, {
      action: 'RECORD_DELETED',
      module: AUDIT_MODULES.DATA_RECORDS,
      resourceType: 'DatasetRecord',
      resourceId: existing.id,
      beforeValue: existing.data,
      metadata: { datasetId: dataset.id },
    });

    return sendSuccess(res, { message: 'Record deleted' });
  })
);

export default router;
