import { appendRecord, lockDataset } from '../datasets/sequence.js';
import { projectPolicy } from './projectPolicy.js';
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
import { sha256 } from '../../utils/crypto.js';
import { parsePagination } from '../../utils/pagination.js';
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

// Destinations require an explicit write grant or ownership. Global read access is insufficient.
function destinations(user) {
  return {deletedAt:null, OR:[
    {ownerId:user.id},
    {shares:{some:{userId:user.id,recordId:null,revokedAt:null,accessLevel:{in:['WRITE','ADMIN']},
      OR:[{expiresAt:null},{expiresAt:{gt:new Date()}}]}}},
  ]};
}

function canAppend(user,id) {
  return [PERMISSIONS.DATASET_VIEW,PERMISSIONS.DATA_RECORD_CREATE,PERMISSIONS.OCR_UPDATE]
    .every(code => hasPermission(user,code,id));
}

router.get('/:id/destinations',requirePermission(PERMISSIONS.OCR_VIEW),asyncHandler(async (req,res) => {
  const doc = await prisma.document.findUnique({where:{id:req.params.id}});
  if (!doc || doc.deletedAt || !canViewDocument(req.user,doc)) throw new NotFoundError('Document unavailable');
  const items = await prisma.dataset.findMany({
    where:{...destinations(req.user),...(doc.isPrivate ? {isPrivate:true} : {})},
    select:{id:true,name:true,rowCount:true,columnCount:true},orderBy:{name:'asc'},
  });
  return sendSuccess(res,{data:items.filter(item => canAppend(req.user,item.id))});
}));

const submission = z.object({
  versions:z.array(z.object({id:z.string().uuid(),updatedAt:z.string().datetime()})).min(1),
  datasetId:z.string().uuid(),
  mapping:z.record(z.string().max(120),z.union([z.string().uuid(),z.literal('')])).default({}),
  previewId:z.string().length(64).optional(),
});

for (const action of ['preview','approve']) {
  router.post('/:id/' + action,requirePermission(PERMISSIONS.OCR_VIEW),requirePermission(PERMISSIONS.OCR_UPDATE),
    validate({params:z.object({id:z.string().uuid()}),body:submission}),
    asyncHandler(async (req,res) => {
      const {datasetId,versions,mapping,previewId} = req.body;
      if (!canAppend(req.user,datasetId)) throw new ForbiddenError('Record creation permission required.');
      const doc = await prisma.document.findUnique({where:{id:req.params.id}});
      if (!doc || doc.deletedAt || !canViewDocument(req.user,doc)) throw new NotFoundError('Document unavailable');
      const target = {...destinations(req.user),id:datasetId,...(doc.isPrivate ? {isPrivate:true} : {})};
      if (!await prisma.dataset.findFirst({where:target,select:{id:true}})) throw new ForbiddenError('Select an authorized dataset.');
      if (action === 'approve' && doc.metadata?.sourceHash) await sourceStore().load(doc.id,doc.metadata.sourceHash);

      const result = await prisma.$transaction(async tx => {
        const dataset = await lockDataset(tx,datasetId);
        if (!await tx.dataset.findFirst({where:target,select:{id:true}})) throw new ForbiddenError('Dataset access changed.');
        const job = await tx.ocrJob.findFirst({where:{documentId:doc.id},orderBy:{createdAt:'desc'}});
        if (!job || job.status !== 'REVIEWED') throw new ConflictError('Job already approved or awaiting review.');
        if (action === 'approve') {
          const claim = await tx.ocrJob.updateMany({where:{id:job.id,status:'REVIEWED'},data:{status:'APPROVED'}});
          if (!claim.count) throw new ConflictError('Job already approved or changed.');
        }
        const pages = await tx.ocrResult.findMany({where:{ocrJobId:job.id},orderBy:{pageNumber:'asc'}});
        checkReview({...job,ocrResults:pages},doc.pageCount,versions);
        const recent = await tx.datasetRecord.findMany({
          where:{datasetId,deletedAt:null}, orderBy:[{createdAt:'desc'},{id:'asc'}], take:24, select:{data:true},
        });
        const samples = Object.fromEntries(dataset.columns.map(c => [c.key,recent.map(r => r.data?.[c.key])]));
        const projection = projectPolicy(dataset.columns,pages,mapping,dataset.metadata?.ocrMapping ?? [],samples);
        const {input,fields,row,missing} = projection;
        const columns = dataset.columns.map(c => ({id:c.id,key:c.key,name:c.displayName,automatic:!!c.stats?.sequence,version:c.updatedAt}));
        const fingerprint = sha256(JSON.stringify([doc.id,doc.metadata?.sourceHash,job.id,versions,datasetId,columns,fields,row]));
        const mapped = Object.keys(input).length > 0;
        const duplicates = mapped ? await tx.$queryRaw`SELECT id FROM dataset_records
          WHERE dataset_id = ${datasetId} AND deleted_at IS NULL AND data @> ${JSON.stringify(input)}::jsonb LIMIT 1` : [];
        const identity = projection.identity;
        const samePolicy = identity ? await tx.$queryRaw`SELECT id FROM dataset_records
          WHERE dataset_id = ${datasetId} AND deleted_at IS NULL
          AND lower(trim(data ->> ${identity.key})) = lower(${identity.value}) LIMIT 1` : [];
        const duplicate = duplicates.length > 0 || samePolicy.length > 0;
        if (action === 'preview') return {...projection,columns,previewId:fingerprint,duplicate,mapped};
        if (projection.unresolved.length || !mapped || missing.length || duplicate || previewId !== fingerprint) {
          throw new ConflictError('Duplicate, incomplete or outdated row. Refresh the preview before approving.');
        }
        const record = await appendRecord(tx,dataset,input,input,req.user.id,{
          source:'ocr',documentId:doc.id,jobId:job.id,versions,previewId,
          mapping:fields.map(({label,columnId}) => ({label,columnId})),
        });
        if (dataset.ownerId === req.user.id && hasPermission(req.user,PERMISSIONS.DATASET_UPDATE,datasetId)) {
          const labels = new Set(fields.map(field => field.label));
          const kept = (dataset.metadata?.ocrMapping ?? []).filter(m => !labels.has(m.label));
          const approved = fields.filter(f => f.columnId).map(({label,columnId}) => ({label,columnId,header:columns.find(c => c.id === columnId).name}));
          await tx.dataset.update({where:{id:datasetId},data:{metadata:{
            ...dataset.metadata, ocrMapping:[...approved,...kept].slice(0,500),
          }}});
        }
        await tx.ocrResult.updateMany({where:{ocrJobId:job.id},data:{approvedDatasetId:datasetId}});
        return {datasetId,datasetName:dataset.name,recordId:record.id,rowsInserted:1};
      });
      if (action === 'approve') await activityLogService.logFromRequest(req,{
        action:'OCR_APPROVED_TO_DATASET',module:AUDIT_MODULES.OCR,resourceType:'Document',
        resourceId:doc.id,metadata:{datasetId,recordId:result.recordId,rowsInserted:1},
      });
      return sendSuccess(res,{data:result});
    }));
}

export default router;
