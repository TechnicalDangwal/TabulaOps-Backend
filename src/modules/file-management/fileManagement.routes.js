import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { hasPermission, requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import { ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { parsePagination } from '../../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../../utils/response.js';
import { prisma } from '../../config/prisma.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { storageRepository } from '../storage/storage.repository.js';
import { storageService } from '../storage/storage.service.js';
import { fileListQuerySchema } from '../storage/storage.validators.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.maxFileSizeBytes },
});

const router = Router();
router.use(requireAuth());

async function canAccessAsset(user, asset) {
  if (user.isSuperAdmin || hasPermission(user, PERMISSIONS.DATASET_VIEW_ALL)) return true;
  if (asset.uploadedById === user.id) return true;
  if (asset.datasetId) {
    if (asset.dataset?.ownerId === user.id) return true;
    const share = await prisma.datasetShare.findFirst({
      where: {
        datasetId: asset.datasetId,
        userId: user.id,
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
      },
    });
    if (share) return true;
  }
  return false;
}

router.get(
  '/status',
  requirePermission(PERMISSIONS.FILE_VIEW),
  asyncHandler(async (_req, res) => {
    return sendSuccess(res, {
      message: 'Storage provider status',
      data: storageService.getProviderStatus(),
    });
  })
);

router.post(
  '/signed-upload-params',
  requirePermission(PERMISSIONS.FILE_UPLOAD),
  asyncHandler(async (_req, res) => {
    const params = storageService.generateSignedUploadParams();
    return sendSuccess(res, { message: 'Signed upload parameters generated', data: params });
  })
);

router.get(
  '/',
  requirePermission(PERMISSIONS.FILE_VIEW),
  validate({ query: fileListQuerySchema }),
  asyncHandler(async (req, res) => {
    const pagination = parsePagination(req.query);
    const where = { deletedAt: null };
    if (req.query.resourceType) where.resourceType = req.query.resourceType;
    if (req.query.processingStatus) where.processingStatus = req.query.processingStatus;
    if (req.query.datasetId) where.datasetId = req.query.datasetId;
    if (pagination.search) {
      where.OR = [
        { originalFileName: { contains: pagination.search, mode: 'insensitive' } },
        { mimeType: { contains: pagination.search, mode: 'insensitive' } },
        { originalSourceUrl: { contains: pagination.search, mode: 'insensitive' } },
      ];
    }

    // Scope non-privileged users to their own files and files inside accessible datasets
    if (!req.user.isSuperAdmin && !hasPermission(req.user, PERMISSIONS.DATASET_VIEW_ALL)) {
      const shares = await prisma.datasetShare.findMany({
        where: {
          userId: req.user.id,
          revokedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        select: { datasetId: true },
      });
      const sharedDatasetIds = shares.map((s) => s.datasetId);
      where.AND = [
        {
          OR: [
            { uploadedById: req.user.id },
            { dataset: { ownerId: req.user.id } },
            ...(sharedDatasetIds.length ? [{ datasetId: { in: sharedDatasetIds } }] : []),
          ],
        },
      ];
    }

    const { items, total } = await storageRepository.findMany({
      where,
      skip: pagination.skip,
      take: pagination.take,
      sortBy: pagination.sortBy,
      sortOrder: pagination.sortOrder,
    });

    return sendPaginated(res, {
      message: 'Files retrieved',
      items,
      page: pagination.page,
      limit: pagination.limit,
      total,
    });
  })
);

router.get(
  '/:id',
  requirePermission(PERMISSIONS.FILE_VIEW),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const asset = await storageRepository.findById(req.params.id);
    if (!asset || asset.deletedAt) throw new NotFoundError('File not found');
    if (!(await canAccessAsset(req.user, asset))) {
      throw new ForbiddenError('You do not have access to this file');
    }
    const deliveryUrl = await storageService.getSignedAccessUrl(asset);
    return sendSuccess(res, {
      message: 'File details retrieved',
      data: { ...asset, deliveryUrl },
    });
  })
);

router.get(
  '/:id/signed-url',
  requirePermission(PERMISSIONS.FILE_VIEW),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const asset = await storageRepository.findById(req.params.id);
    if (!asset || asset.deletedAt) throw new NotFoundError('File not found');
    if (!(await canAccessAsset(req.user, asset))) {
      throw new ForbiddenError('You do not have access to this file');
    }
    const url = await storageService.getSignedAccessUrl(asset);
    return sendSuccess(res, {
      message: 'Signed delivery URL generated',
      data: { url, expiresInSeconds: env.SIGNED_URL_TTL_SECONDS },
    });
  })
);

router.post(
  '/upload',
  requirePermission(PERMISSIONS.FILE_UPLOAD),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No file provided', code: 'FILE_REQUIRED' });
    }
    const { datasetId, recordId, columnName } = req.body;
    const { asset, deduplicated } = await storageService.uploadBufferAsset({
      buffer: req.file.buffer,
      originalFileName: req.file.originalname,
      declaredMimeType: req.file.mimetype,
      uploadedById: req.user.id,
      datasetId: datasetId || null,
      recordId: recordId || null,
      columnName: columnName || null,
    });

    await activityLogService.logFromRequest(req, {
      action: 'FILE_UPLOADED',
      module: AUDIT_MODULES.FILES,
      resourceType: 'FileAsset',
      resourceId: asset.id,
      afterValue: {
        originalFileName: asset.originalFileName,
        mimeType: asset.mimeType,
        fileSize: asset.fileSize,
        storageProvider: asset.storageProvider,
      },
    });

    return sendCreated(res, {
      message: deduplicated ? 'File already uploaded' : 'File uploaded successfully',
      data: asset,
    });
  })
);

router.put(
  '/:id/replace',
  requirePermission(PERMISSIONS.FILE_UPDATE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'No replacement file provided', code: 'FILE_REQUIRED' });
    }
    const existing = await storageRepository.findById(req.params.id);
    if (!existing || existing.deletedAt) throw new NotFoundError('File not found');
    if (!(await canAccessAsset(req.user, existing))) {
      throw new ForbiddenError('You do not have access to replace this file');
    }
    const updated = await storageService.replaceAssetFile(
      existing.id,
      {
        buffer: req.file.buffer,
        originalFileName: req.file.originalname,
        declaredMimeType: req.file.mimetype,
      },
      req
    );
    return sendSuccess(res, { message: 'File replaced successfully', data: updated });
  })
);

router.post(
  '/:id/retry',
  requirePermission(PERMISSIONS.FILE_UPLOAD),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const result = await storageService.retryFailedAsset(req.params.id, req.user.id, req);
    return sendSuccess(res, { message: `Retry finished with status: ${result.status}`, data: result });
  })
);

router.delete(
  '/:id',
  requirePermission(PERMISSIONS.FILE_DELETE),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const existing = await storageRepository.findById(req.params.id);
    if (!existing || existing.deletedAt) throw new NotFoundError('File not found');
    if (!(await canAccessAsset(req.user, existing))) {
      throw new ForbiddenError('You do not have access to delete this file');
    }
    await storageService.safeDeleteAsset(existing.id, req);
    return sendSuccess(res, { message: 'File deleted successfully' });
  })
);

export default router;
