import { sequenceRoutes } from './sequence.routes.js';
import { Router } from 'express';
import ExcelJS from 'exceljs';
import { stringify as csvStringify } from 'csv-stringify/sync';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import {
  buildOrderBy,
  neutralizeCsvCell,
  parsePagination,
  safeColumnKey,
} from '../../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../../utils/response.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { assertDatasetAccess, buildAccessibleDatasetWhere } from './datasetAccess.service.js';

const router = Router();
router.use(requireAuth());
router.use(sequenceRoutes);

const createDatasetSchema = z.object({
  name: z.string().min(2).max(160).trim(),
  description: z.string().max(1000).optional().nullable(),
  isPrivate: z.boolean().optional().default(true),
  columns: z
    .array(
      z.object({
        displayName: z.string().min(1).max(120),
        dataType: z
          .enum(['text', 'number', 'date', 'boolean', 'email', 'url', 'image_url', 'pdf_url', 'document_url', 'video_url', 'gdrive_url', 'gsheet_url', 'file'])
          .default('text'),
        isRequired: z.boolean().optional().default(false),
      })
    )
    .optional()
    .default([]),
});

const updateDatasetSchema = z.object({
  name: z.string().min(2).max(160).trim().optional(),
  description: z.string().max(1000).optional().nullable(),
  isPrivate: z.boolean().optional(),
});

router.get(
  '/',
  requirePermission(PERMISSIONS.DATASET_VIEW),
  asyncHandler(async (req, res) => {
    const pagination = parsePagination(req.query);
    const baseWhere = await buildAccessibleDatasetWhere(req.user);
    if (req.query.sourceType) {
      baseWhere.sourceType = String(req.query.sourceType);
    }
    if (pagination.search) {
      baseWhere.AND = [
        {
          OR: [
            { name: { contains: pagination.search, mode: 'insensitive' } },
            { description: { contains: pagination.search, mode: 'insensitive' } },
            { sourceName: { contains: pagination.search, mode: 'insensitive' } },
          ],
        },
      ];
    }

    const orderBy = buildOrderBy(
      pagination.sortBy,
      pagination.sortOrder,
      ['name', 'rowCount', 'columnCount', 'createdAt', 'updatedAt'],
      { updatedAt: 'desc' }
    );

    const [items, total] = await Promise.all([
      prisma.dataset.findMany({
        where: baseWhere,
        skip: pagination.skip,
        take: pagination.take,
        orderBy,
        include: {
          owner: { select: { id: true, fullName: true, email: true } },
          _count: {
            select: {
              shares: { where: { revokedAt: null } },
              fileAssets: { where: { deletedAt: null } },
            },
          },
        },
      }),
      prisma.dataset.count({ where: baseWhere }),
    ]);

    return sendPaginated(res, {
      message: 'Datasets retrieved',
      items,
      page: pagination.page,
      limit: pagination.limit,
      total,
    });
  })
);

router.post(
  '/',
  requirePermission(PERMISSIONS.DATASET_CREATE),
  validate({ body: createDatasetSchema }),
  asyncHandler(async (req, res) => {
    const { name, description, isPrivate, columns } = req.body;
    const usedKeys = new Set();

    const dataset = await prisma.$transaction(async (tx) => {
      const created = await tx.dataset.create({
        data: {
          name,
          description: description || null,
          isPrivate,
          ownerId: req.user.id,
          sourceType: 'EXCEL',
          columnCount: columns.length,
          rowCount: 0,
        },
      });

      if (columns.length > 0) {
        await tx.datasetColumn.createMany({
          data: columns.map((col, idx) => ({
            datasetId: created.id,
            key: safeColumnKey(col.displayName, usedKeys, idx),
            originalName: col.displayName,
            displayName: col.displayName,
            orderIndex: idx,
            detectedType: col.dataType,
            dataType: col.dataType,
            isRequired: col.isRequired,
          })),
        });
      }

      return tx.dataset.findUnique({
        where: { id: created.id },
        include: { columns: { orderBy: { orderIndex: 'asc' } } },
      });
    });

    await activityLogService.logFromRequest(req, {
      action: 'DATASET_CREATED',
      module: AUDIT_MODULES.DATASETS,
      resourceType: 'Dataset',
      resourceId: dataset.id,
      afterValue: { name: dataset.name, columnCount: dataset.columnCount },
    });

    return sendCreated(res, { message: 'Dataset created', data: dataset });
  })
);

router.get(
  '/:id',
  requirePermission(PERMISSIONS.DATASET_VIEW),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { dataset, accessLevel, via } = await assertDatasetAccess(req.user, req.params.id, 'READ', req);
    return sendSuccess(res, {
      message: 'Dataset retrieved',
      data: { ...dataset, accessLevel, accessVia: via },
    });
  })
);

router.patch(
  '/:id',
  requirePermission(PERMISSIONS.DATASET_UPDATE),
  validate({ params: z.object({ id: z.string().uuid() }), body: updateDatasetSchema }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.id, 'WRITE', req);
    const updated = await prisma.dataset.update({
      where: { id: dataset.id },
      data: {
        name: req.body.name ?? dataset.name,
        description: req.body.description !== undefined ? req.body.description : dataset.description,
        isPrivate: req.body.isPrivate !== undefined ? req.body.isPrivate : dataset.isPrivate,
      },
      include: { columns: { orderBy: { orderIndex: 'asc' } } },
    });

    await activityLogService.logFromRequest(req, {
      action: 'DATASET_UPDATED',
      module: AUDIT_MODULES.DATASETS,
      resourceType: 'Dataset',
      resourceId: dataset.id,
      beforeValue: { name: dataset.name, isPrivate: dataset.isPrivate },
      afterValue: { name: updated.name, isPrivate: updated.isPrivate },
    });

    return sendSuccess(res, { message: 'Dataset updated', data: updated });
  })
);

router.patch(
  '/:id/columns/:columnId',
  requirePermission(PERMISSIONS.DATASET_UPDATE),
  validate({
    params: z.object({ id: z.string().uuid(), columnId: z.string().uuid() }),
    body: z.object({
      displayName: z.string().min(1).max(120).optional(),
      dataType: z.string().max(40).optional(),
      isHidden: z.boolean().optional(),
      width: z.number().int().min(60).max(800).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.id, 'WRITE', req);
    const column = await prisma.datasetColumn.update({
      where: { id: req.params.columnId, datasetId: dataset.id },
      data: req.body,
    });
    return sendSuccess(res, { message: 'Column updated', data: column });
  })
);

router.get(
  '/:id/export',
  requirePermission(PERMISSIONS.DATASET_EXPORT),
  validate({
    params: z.object({ id: z.string().uuid() }),
    query: z.object({ format: z.enum(['csv', 'xlsx', 'json']).optional().default('csv') }),
  }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.id, 'READ', req);
    const format = req.query.format;
    const records = await prisma.datasetRecord.findMany({
      where: { datasetId: dataset.id, deletedAt: null },
      orderBy: [{ sourceRowNumber: 'asc' }, { createdAt: 'asc' }],
      take: 10000,
    });

    const columns = dataset.columns;
    const safeName = dataset.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 60) || 'dataset';

    await activityLogService.logFromRequest(req, {
      action: 'DATASET_EXPORTED',
      module: AUDIT_MODULES.DATASETS,
      resourceType: 'Dataset',
      resourceId: dataset.id,
      metadata: { format, rowCount: records.length },
    });

    const extractCell = (val) => {
      if (val && typeof val === 'object' && val.type === 'file') {
        return val.originalSourceUrl || val.secureUrl || `[file:${val.assetId}]`;
      }
      return val ?? '';
    };

    if (format === 'json') {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}.json"`);
      return res.send(JSON.stringify({ dataset: dataset.name, records: records.map((r) => r.data) }, null, 2));
    }

    if (format === 'xlsx') {
      const workbook = new ExcelJS.Workbook();
      const sheet = workbook.addWorksheet(dataset.sourceWorksheetName?.slice(0, 31) || 'Data');
      sheet.columns = columns.map((c) => ({ header: c.displayName, key: c.key, width: 22 }));
      for (const r of records) {
        const rowObj = {};
        for (const c of columns) {
          rowObj[c.key] = neutralizeCsvCell(extractCell(r.data?.[c.key]));
        }
        sheet.addRow(rowObj);
      }
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      res.setHeader('Content-Disposition', `attachment; filename="${safeName}.xlsx"`);
      await workbook.xlsx.write(res);
      return res.end();
    }

    // Default CSV with formula-injection neutralization
    const headers = columns.map((c) => c.displayName);
    const rows = records.map((r) => columns.map((c) => neutralizeCsvCell(extractCell(r.data?.[c.key]))));
    const csv = csvStringify([headers, ...rows]);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.csv"`);
    return res.send(csv);
  })
);

router.delete(
  '/:id',
  requirePermission(PERMISSIONS.DATASET_DELETE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const { dataset } = await assertDatasetAccess(req.user, req.params.id, 'ADMIN', req);
    await prisma.dataset.update({
      where: { id: dataset.id },
      data: { deletedAt: new Date() },
    });

    await activityLogService.logFromRequest(req, {
      action: 'DATASET_DELETED',
      module: AUDIT_MODULES.DATASETS,
      resourceType: 'Dataset',
      resourceId: dataset.id,
      beforeValue: { name: dataset.name, rowCount: dataset.rowCount },
    });

    return sendSuccess(res, { message: 'Dataset deleted successfully' });
  })
);

export default router;
