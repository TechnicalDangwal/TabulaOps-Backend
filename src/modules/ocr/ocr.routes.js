import { reviewPremium } from './premium.js';
import { fingerprint, sourceStore } from './source.js';
import { checkReview } from './review.js';
import { ConflictError } from '../../utils/errors.js';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { hasPermission, requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import { BadRequestError, ForbiddenError, NotFoundError } from '../../utils/errors.js';
import { computeRowHash } from '../../utils/crypto.js';
import { parsePagination, safeColumnKey } from '../../utils/pagination.js';
import { sendCreated, sendPaginated, sendSuccess } from '../../utils/response.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { storageService } from '../storage/storage.service.js';
import { ocrService, stagePdfBuffer } from './ocr.service.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: env.maxFileSizeBytes },
});

const router = Router();
router.use(requireAuth());

function canViewDocument(user, doc) {
  if (user.isSuperAdmin || hasPermission(user, PERMISSIONS.DATASET_VIEW_ALL)) return true;
  if (doc.ownerId === user.id) return true;
  if (!doc.isPrivate) return true;
  return false;
}

// List documents with latest OCR job status
router.get(
  '/',
  requirePermission(PERMISSIONS.OCR_VIEW),
  asyncHandler(async (req, res) => {
    const pagination = parsePagination(req.query);
    const where = { deletedAt: null };
    if (!req.user.isSuperAdmin && !hasPermission(req.user, PERMISSIONS.DATASET_VIEW_ALL)) {
      where.OR = [{ ownerId: req.user.id }, { isPrivate: false }];
    }
    if (req.query.status) where.status = String(req.query.status);
    if (pagination.search) {
      where.AND = [
        {
          OR: [
            { title: { contains: pagination.search, mode: 'insensitive' } },
            { description: { contains: pagination.search, mode: 'insensitive' } },
          ],
        },
      ];
    }

    const [items, total] = await Promise.all([
      prisma.document.findMany({
        where,
        skip: pagination.skip,
        take: pagination.take,
        orderBy: { createdAt: 'desc' },
        include: {
          owner: { select: { id: true, fullName: true, email: true } },
          fileAsset: {
            select: { id: true, originalFileName: true, fileSize: true, mimeType: true, processingStatus: true },
          },
          ocrJobs: {
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
        },
      }),
      prisma.document.count({ where }),
    ]);

    return sendPaginated(res, {
      message: 'OCR documents retrieved',
      items,
      page: pagination.page,
      limit: pagination.limit,
      total,
    });
  })
);

router.get(
  '/:id',
  requirePermission(PERMISSIONS.OCR_VIEW),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const doc = await prisma.document.findUnique({
      where: { id: req.params.id },
      include: {
        owner: { select: { id: true, fullName: true, email: true } },
        fileAsset: true,
        ocrJobs: {
          orderBy: { createdAt: 'desc' },
          include: {
            ocrResults: { orderBy: { pageNumber: 'asc' } },
          },
        },
      },
    });
    if (!doc || doc.deletedAt) throw new NotFoundError('Document not found');
    if (!canViewDocument(req.user, doc)) {
      throw new ForbiddenError('You do not have access to this document');
    }

    for (const job of doc.ocrJobs) {
      for (const page of job.ocrResults) {
        try {
          page.premium = reviewPremium(page.extractedFields, page.correctedFields ?? page.extractedFields);
        } catch (error) {
          if (!(error instanceof BadRequestError)) throw error;
          page.premiumWarning = error.message;
        }
      }
    }
    const signedUrl = await storageService.getSignedAccessUrl(doc.fileAsset);
    return sendSuccess(res, {
      message: 'OCR document details retrieved',
      data: { ...doc, fileUrl: signedUrl },
    });
  })
);

// Upload PDF, save metadata, and trigger OCR job asynchronously
router.post(
  '/upload',
  requirePermission(PERMISSIONS.OCR_UPLOAD),
  upload.single('file'),
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw new BadRequestError('Please upload a PDF file.');
    }
    if (req.file.buffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new BadRequestError('Only PDF documents are supported for OCR extraction.', 'PDF_REQUIRED');
    }

    const local = !env.isProduction && !storageService.getProviderStatus().configured;
    const sourceHash = fingerprint(req.file.buffer);
    const idempotencyKey = local ? 'ocr:' + req.user.id + ':' + sourceHash : null;
    if (local) {
      const duplicate = await prisma.document.findFirst({
        where: { ownerId: req.user.id, deletedAt: null, fileAsset: { idempotencyKey } },
      });
      if (duplicate) return sendSuccess(res, {
        message: 'Already uploaded', data: { document: duplicate, duplicate: true },
      });
    }

    // Store in Cloudinary when configured; if cloud storage rejects the upload (e.g. PDF policy),
    // record the asset metadata and still run OCR extraction on the uploaded buffer.
    let fileAsset;
    let storageWarning = null;
    const providerStatus = storageService.getProviderStatus();
    if (providerStatus.configured) {
      try {
        const uploaded = await storageService.uploadBufferAsset({
          buffer: req.file.buffer,
          originalFileName: req.file.originalname,
          declaredMimeType: 'application/pdf',
          uploadedById: req.user.id,
          folder: `${env.CLOUDINARY_UPLOAD_FOLDER}/ocr-documents`,
        });
        fileAsset = uploaded.asset;
      } catch (err) {
        logger.warn(
          { httpCode: err?.http_code },
          'Cloud storage rejected PDF during OCR upload; proceeding with in-memory extraction'
        );
        storageWarning = 'PDF was processed directly because cloud file storage rejected the upload.';
      }
    }

    const document = await prisma.$transaction(async (tx) => {
      if (!fileAsset) {
        fileAsset = await tx.fileAsset.create({
          data: {
            originalFileName: req.file.originalname,
            mimeType: 'application/pdf',
            fileSize: req.file.buffer.length,
            fileExtension: 'pdf',
            resourceType: 'raw',
            storageProvider: local ? 'local_private' : providerStatus.provider,
            idempotencyKey,
            checksum: sourceHash,
            processingStatus: local ? 'UPLOADED' : storageWarning ? 'FAILED' : 'PENDING',
            uploadedById: req.user.id,
            errorMessage: local ? null :
              storageWarning || 'Cloud file storage is not configured; extracted directly from uploaded file.',
          },
        });
      }

      const document = await tx.document.create({
        data: {
          metadata: local ? { sourceHash } : undefined,
          title: req.body.title?.trim() || req.file.originalname.replace(/\.pdf$/i, ''),
          description: req.body.description?.trim() || null,
          fileAssetId: fileAsset.id,
          ownerId: req.user.id,
          isPrivate: local || req.body.isPrivate !== 'false',
          status: 'UPLOADED',
        },
      });

      if (local) await sourceStore().save(document.id, req.file.buffer);
      return document;
    });
    if (!local) stagePdfBuffer(document.id, req.file.buffer);
    const ocrJob = await ocrService.enqueueOcrJob(document.id, req.user.id, env.OCR_PROVIDER);

    await activityLogService.logFromRequest(req, {
      action: 'OCR_DOCUMENT_UPLOADED',
      module: AUDIT_MODULES.OCR,
      resourceType: 'Document',
      resourceId: document.id,
      afterValue: { title: document.title, fileAssetId: fileAsset.id, ocrJobId: ocrJob.id },
    });

    return sendCreated(res, {
      message: 'PDF uploaded and OCR extraction queued',
      data: { document, ocrJob, fileAsset },
    });
  })
);

router.get('/:id/source', requirePermission(PERMISSIONS.OCR_VIEW), asyncHandler(async (req, res) => {
  const doc = await prisma.document.findFirst({ where: { id: req.params.id, deletedAt: null } });
  if (!doc?.metadata?.sourceHash || !canViewDocument(req.user, doc)) throw new NotFoundError('Source unavailable');
  const bytes = await sourceStore().load(doc.id, doc.metadata.sourceHash);
  res.set('Cache-Control', 'private, no-store').type('application/pdf').send(bytes);
}));

router.post('/:id/retry', requirePermission(PERMISSIONS.OCR_UPLOAD), asyncHandler(async (req, res) => {
  const doc = await prisma.document.findFirst({
    where: { id: req.params.id, ownerId: req.user.id, deletedAt: null, status: 'FAILED' },
    include: { ocrJobs: { orderBy: { createdAt: 'desc' }, take: 1 } },
  });
  const job = doc?.ocrJobs[0];
  if (!job || !doc.metadata?.sourceHash) throw new ConflictError('No recoverable job.');
  await sourceStore().load(doc.id, doc.metadata.sourceHash);
  const retry = await prisma.ocrJob.updateMany({
    where: { id: job.id, status: 'FAILED', attempts: { lt: Math.min(3, job.maxAttempts) } },
    data: { status: 'PENDING', errorMessage: null, completedAt: null },
  });
  if (!retry.count) throw new ConflictError('Retry unavailable or already running.');
  await ocrService.executeOcrJob({ documentId: doc.id, ocrJobId: job.id, providerName: job.provider });
  return sendSuccess(res, { message: 'Retry finished. Check the document status.' });
}));

// Update/correct extracted fields manually
router.patch(
  '/results/:resultId',
  requirePermission(PERMISSIONS.OCR_UPDATE),
  validate({
    params: z.object({ resultId: z.string().uuid() }),
    body: z.object({
      correctedFields: z.record(z.any()),
      updatedAt: z.string().datetime(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const existing = await prisma.ocrResult.findUnique({
      where: { id: req.params.resultId },
      include: { document: true },
    });
    if (!existing || existing.document.deletedAt) throw new NotFoundError('OCR result not found');
    if (!canViewDocument(req.user, existing.document)) {
      throw new ForbiddenError('You do not have access to edit this OCR result');
    }

    if (!existing.rawText.trim() || existing.extractionMethod === 'scanned_requires_ocr') {
      throw new BadRequestError('This page needs a readable source. Upload a clearer PDF.');
    }
    reviewPremium(existing.extractedFields, req.body.correctedFields);
    const updated = await prisma.$transaction(async (tx) => {
      // Serialize edits and approval on the same job row.
      const lock = await tx.ocrJob.updateMany({
        where: { id: existing.ocrJobId, status: { in: ['COMPLETED', 'REVIEWED'] } },
        data: { status: 'REVIEWED' },
      });
      if (!lock.count) throw new ConflictError('This job cannot be edited.');
      const changed = await tx.ocrResult.updateMany({
        where: { id: existing.id, updatedAt: new Date(req.body.updatedAt), approvedDatasetId: null },
        data: {
          correctedFields: req.body.correctedFields,
          isReviewed: true,
          reviewedById: req.user.id,
          reviewedAt: new Date(),
          updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)),
        },
      });
      if (!changed.count) throw new ConflictError('Page changed. Reopen the document before editing.');
      return tx.ocrResult.findUniqueOrThrow({ where: { id: existing.id } });
    });

    await activityLogService.logFromRequest(req, {
      action: 'OCR_RESULT_CORRECTED',
      module: AUDIT_MODULES.OCR,
      resourceType: 'OcrResult',
      resourceId: existing.id,
      beforeValue: existing.correctedFields || existing.extractedFields,
      afterValue: updated.correctedFields,
    });

    return sendSuccess(res, { message: 'OCR extraction corrections saved', data: updated });
  })
);

// Approve reviewed OCR result and insert into a new or existing dataset
router.post(
  '/:id/approve',
  requirePermission(PERMISSIONS.OCR_UPDATE),
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      versions: z.array(z.object({ id: z.string().uuid(), updatedAt: z.string().datetime() })).min(1),
      datasetId: z.string().uuid().optional(),
      datasetName: z.string().min(2).max(160).optional(),
    }),
  }),
  asyncHandler(async (req, res) => {
    const doc = await prisma.document.findUnique({
      where: { id: req.params.id },
      include: {
        ocrJobs: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { ocrResults: { orderBy: { pageNumber: 'asc' } } },
        },
      },
    });
    if (!doc || doc.deletedAt) throw new NotFoundError('Document not found');
    if (!canViewDocument(req.user, doc)) {
      throw new ForbiddenError('You do not have access to approve this document');
    }

    const latestJob = doc.ocrJobs[0];
    if (!latestJob || latestJob.ocrResults.length === 0) {
      throw new BadRequestError('No OCR extraction results are available to approve.');
    }

    checkReview(latestJob, doc.pageCount, req.body.versions);
    const mergedRows = latestJob.ocrResults.map((r) => ({
      page_number: r.pageNumber,
      ...(r.correctedFields || r.extractedFields || {}),
      raw_text_excerpt: (r.rawText || '').slice(0, 500),
    }));

    const allKeys = new Set();
    for (const row of mergedRows) {
      Object.keys(row).forEach((k) => {
        if (!k.startsWith('_')) allKeys.add(k);
      });
    }

    const usedKeys = new Set();
    const keyMap = new Map();
    const columnDefs = Array.from(allKeys).map((name, idx) => {
      const key = safeColumnKey(name, usedKeys, idx);
      keyMap.set(name, key);
      return { key, originalName: name, displayName: name, orderIndex: idx, detectedType: 'text', dataType: 'text' };
    });

    const dataset = await prisma.$transaction(async (tx) => {
      const claim = await tx.ocrJob.updateMany({
        where: { id: latestJob.id, status: 'REVIEWED' },
        data: { status: 'APPROVED' },
      });
      if (!claim.count) throw new ConflictError('Job already approved or changed.');
      const current = await tx.ocrResult.findMany({
        where: { ocrJobId: latestJob.id }, orderBy: { pageNumber: 'asc' },
      });
      checkReview({ ...latestJob, ocrResults: current }, doc.pageCount, req.body.versions);
      let targetDataset;
      if (req.body.datasetId) {
        targetDataset = await tx.dataset.findUnique({ where: { id: req.body.datasetId } });
        if (!targetDataset || targetDataset.deletedAt || targetDataset.ownerId !== req.user.id || (doc.isPrivate && !targetDataset.isPrivate)) throw new NotFoundError('Target dataset not found');
      } else {
        targetDataset = await tx.dataset.create({
          data: {
            name: req.body.datasetName || `OCR: ${doc.title}`,
            description: `Approved OCR extraction from "${doc.title}"`,
            sourceType: 'CSV',
            sourceName: doc.title,
            ownerId: req.user.id,
            isPrivate: doc.isPrivate,
            columnCount: columnDefs.length,
            rowCount: mergedRows.length,
          },
        });
        await tx.datasetColumn.createMany({
          data: columnDefs.map((c) => ({ ...c, datasetId: targetDataset.id })),
        });
      }

      for (let i = 0; i < mergedRows.length; i++) {
        const dataObj = {};
        for (const [origKey, val] of Object.entries(mergedRows[i])) {
          if (origKey.startsWith('_')) continue;
          const mappedKey = keyMap.get(origKey) || origKey;
          dataObj[mappedKey] = val;
        }
        await tx.datasetRecord.create({
          data: {
            datasetId: targetDataset.id,
            sourceRowNumber: i + 1,
            data: dataObj,
            rawData: mergedRows[i],
            rowHash: computeRowHash(dataObj),
            createdById: req.user.id,
            updatedById: req.user.id,
          },
        });
      }

      await tx.ocrResult.updateMany({
        where: { ocrJobId: latestJob.id },
        data: { approvedDatasetId: targetDataset.id },
      });

      return targetDataset;
    });

    await activityLogService.logFromRequest(req, {
      action: 'OCR_APPROVED_TO_DATASET',
      module: AUDIT_MODULES.OCR,
      resourceType: 'Document',
      resourceId: doc.id,
      metadata: { datasetId: dataset.id, rowsInserted: mergedRows.length },
    });

    return sendSuccess(res, {
      message: 'OCR results approved and saved to dataset',
      data: { datasetId: dataset.id, datasetName: dataset.name, rowsInserted: mergedRows.length },
    });
  })
);

export default router;
