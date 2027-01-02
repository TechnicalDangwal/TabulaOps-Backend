import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { parsePagination } from '../../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../../utils/response.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { googleSheetsService } from './googleSheets.service.js';
import { migrationService } from './migration.service.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.maxFileSizeBytes },
});

const router = Router();
router.use(requireAuth());

router.get(
  '/',
  requirePermission(PERMISSIONS.MIGRATION_VIEW),
  asyncHandler(async (req, res) => {
    const pagination = parsePagination(req.query);
    const where = {};
    if (req.query.status) where.status = String(req.query.status);
    if (req.query.sourceType) where.sourceType = String(req.query.sourceType);
    if (!req.user.isSuperAdmin && !req.user.permissionSet.has(PERMISSIONS.DATASET_VIEW_ALL)) {
      where.createdById = req.user.id;
    }

    const [items, total] = await Promise.all([
      prisma.migration.findMany({
        where,
        skip: pagination.skip,
        take: pagination.take,
        orderBy: { createdAt: 'desc' },
        include: {
          createdBy: { select: { id: true, fullName: true, email: true } },
          dataset: { select: { id: true, name: true, rowCount: true, deletedAt: true } },
        },
      }),
      prisma.migration.count({ where }),
    ]);

    return sendPaginated(res, {
      message: 'Migrations retrieved',
      items,
      page: pagination.page,
      limit: pagination.limit,
      total,
    });
  })
);

router.get(
  '/:id',
  requirePermission(PERMISSIONS.MIGRATION_VIEW),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const migration = await prisma.migration.findUnique({
      where: { id: req.params.id },
      include: {
        createdBy: { select: { id: true, fullName: true, email: true } },
        dataset: { select: { id: true, name: true, rowCount: true, columnCount: true, deletedAt: true } },
        logs: { orderBy: { createdAt: 'desc' }, take: 200 },
      },
    });
    if (!migration) throw new NotFoundError('Migration not found');
    return sendSuccess(res, { message: 'Migration details retrieved', data: migration });
  })
);

router.post(
  '/upload/preview',
  requirePermission(PERMISSIONS.MIGRATION_CREATE),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new BadRequestError('Please upload an Excel (.xlsx) or CSV (.csv) file.');
    }
    const lowerName = req.file.originalname.toLowerCase();
    let sourceType;
    if (lowerName.endsWith('.csv')) sourceType = 'CSV';
    else if (lowerName.endsWith('.xlsx')) sourceType = 'EXCEL';
    else {
      throw new BadRequestError('Unsupported spreadsheet format. Upload a .xlsx or .csv file.', 'UNSUPPORTED_SPREADSHEET');
    }

    const result = await migrationService.createFilePreview({
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      worksheetName: req.body.worksheetName || null,
      userId: req.user.id,
      sourceType,
    });

    return sendCreated(res, { message: 'Spreadsheet analyzed and preview ready', data: result });
  })
);

router.post(
  '/google-sheets/metadata',
  requirePermission(PERMISSIONS.MIGRATION_CREATE),
  validate({ body: z.object({ spreadsheetUrl: z.string().min(5).max(1000) }) }),
  asyncHandler(async (req, res) => {
    const metadata = await googleSheetsService.fetchMetadata(req.user.id, req.body.spreadsheetUrl);
    return sendSuccess(res, { message: 'Spreadsheet metadata fetched', data: metadata });
  })
);

router.post(
  '/google-sheets/preview',
  requirePermission(PERMISSIONS.MIGRATION_CREATE),
  validate({
    body: z.object({
      spreadsheetUrl: z.string().min(5).max(1000),
      worksheetName: z.string().min(1).max(200).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await migrationService.createGoogleSheetsPreview({
      spreadsheetUrl: req.body.spreadsheetUrl,
      worksheetName: req.body.worksheetName,
      userId: req.user.id,
    });
    return sendCreated(res, { message: 'Google Sheet analyzed and preview ready', data: result });
  })
);

router.post(
  '/:id/start',
  requirePermission(PERMISSIONS.MIGRATION_CREATE),
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      datasetName: z.string().min(2).max(160).optional(),
      description: z.string().max(1000).optional(),
      uploadFiles: z.boolean().optional().default(true),
      deduplicate: z.boolean().optional().default(true),
      isPrivate: z.boolean().optional().default(true),
      columnMappings: z
        .array(
          z.object({
            index: z.number().int().min(0),
            displayName: z.string().min(1).max(120).optional(),
            dataType: z.string().max(40).optional(),
            include: z.boolean().optional(),
            automatic: z.boolean().optional(),
          })
        )
        .optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const result = await migrationService.startMigration(req.params.id, req.body, req.user.id, req);
    return sendSuccess(res, { message: 'Migration job queued', data: result });
  })
);

router.post(
  '/:id/cancel',
  requirePermission(PERMISSIONS.MIGRATION_CANCEL),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const migration = await prisma.migration.findUnique({ where: { id: req.params.id } });
    if (!migration) throw new NotFoundError('Migration not found');
    const updated = await prisma.migration.update({
      where: { id: migration.id },
      data: { cancelRequested: true },
    });
    await activityLogService.logFromRequest(req, {
      action: 'MIGRATION_CANCEL_REQUESTED',
      module: AUDIT_MODULES.MIGRATION,
      resourceType: 'Migration',
      resourceId: migration.id,
    });
    return sendSuccess(res, { message: 'Cancellation requested', data: updated });
  })
);

router.delete(
  '/:id',
  requirePermission(PERMISSIONS.MIGRATION_CREATE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const migration = await prisma.migration.findUnique({ where: { id: req.params.id } });
    if (!migration) throw new NotFoundError('Migration not found');
    if (
      !req.user.isSuperAdmin &&
      !req.user.permissionSet.has(PERMISSIONS.DATASET_VIEW_ALL) &&
      migration.createdById !== req.user.id
    ) {
      throw new ForbiddenError('You can only delete your own migration history entries.');
    }
    if (['QUEUED', 'PROCESSING'].includes(migration.status)) {
      throw new ConflictError('Cancel the running import before deleting it from history.');
    }

    await prisma.migration.delete({ where: { id: migration.id } });
    await activityLogService.logFromRequest(req, {
      action: 'MIGRATION_HISTORY_DELETED',
      module: AUDIT_MODULES.MIGRATION,
      resourceType: 'Migration',
      resourceId: migration.id,
      beforeValue: { sourceName: migration.sourceName, status: migration.status, importedRows: migration.importedRows },
    });

    return sendSuccess(res, { message: 'Import history entry removed' });
  })
);

export default router;
