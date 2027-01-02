import { sourceStore } from './source.js';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { jobQueue } from '../../jobs/queue.js';
import { getOcrProvider } from './ocr.providers.js';

export const OCR_QUEUE_NAME = 'ocr-processing';

// Transient staging buffer map for immediate extraction after upload
const pdfStagingBuffers = new Map();

export function stagePdfBuffer(documentId, buffer) {
  pdfStagingBuffers.set(documentId, { buffer, expiresAt: Date.now() + 30 * 60 * 1000 });
}

function consumeStagedPdfBuffer(documentId) {
  const entry = pdfStagingBuffers.get(documentId);
  if (!entry) return null;
  if (entry.expiresAt < Date.now()) {
    pdfStagingBuffers.delete(documentId);
    return null;
  }
  return entry.buffer;
}

export const ocrService = {
  async enqueueOcrJob(documentId, createdById, providerName = env.OCR_PROVIDER) {
    const job = await prisma.ocrJob.create({
      data: {
        documentId,
        provider: providerName,
        status: 'PENDING',
        createdById,
      },
    });

    await prisma.document.update({
      where: { id: documentId },
      data: { status: 'QUEUED' },
    });

    const queued = await jobQueue.enqueue(
      OCR_QUEUE_NAME,
      'process-pdf',
      { ocrJobId: job.id, documentId, providerName },
      { jobId: `ocr-${job.id}` }
    );

    return prisma.ocrJob.update({
      where: { id: job.id },
      data: { jobId: String(queued.id) },
    });
  },

  async executeOcrJob({ ocrJobId, documentId, providerName }) {
    const claim = await prisma.ocrJob.updateMany({
      where: { id: ocrJobId, documentId, status: 'PENDING', attempts: { lt: 3 } },
      data: { status: 'PROCESSING', startedAt: new Date(), attempts: { increment: 1 } },
    });
    if (!claim.count) return;
    try {
      const document = await prisma.document.update({
      where: { id: documentId, deletedAt: null },
      data: { status: 'PROCESSING' },
    });

      const buffer = document.metadata?.sourceHash
        ? await sourceStore().load(documentId, document.metadata.sourceHash)
        : consumeStagedPdfBuffer(documentId);
      if (!buffer) throw new Error('Source unavailable. Upload the PDF again.');

      const provider = getOcrProvider(providerName);
      const extraction = await provider.extract(buffer, { mimeType: 'application/pdf' });

      const confidences = extraction.pages
        .map((p) => p.confidence)
        .filter((c) => typeof c === 'number' && Number.isFinite(c));
      const avgConfidence = confidences.length
        ? confidences.reduce((a, b) => a + b, 0) / confidences.length
        : null;

      await prisma.$transaction(async (tx) => {

        if (extraction.pages.length > 0) {
          await tx.ocrResult.createMany({
            data: extraction.pages.map((p) => ({
              ocrJobId,
              documentId,
              pageNumber: p.pageNumber,
              extractionMethod: p.method || provider.name,
              rawText: p.rawText || '',
              extractedFields: p.extractedFields || {},
              extractedTables: p.extractedTables || [],
              confidence: p.confidence ?? null,
            })),
          });
        }

        await tx.ocrJob.update({
          where: { id: ocrJobId },
          data: {
            status: 'COMPLETED',
            confidence: avgConfidence,
            completedAt: new Date(),
            errorMessage: null,
          },
        });

        await tx.document.update({
          where: { id: documentId },
          data: {
            status: 'READY', pageCount: extraction.pageCount,
            metadata: {
              ...document.metadata,
              scanEvidence: extraction.pages.filter(p => p.evidence).map(p => ({
                pageNumber:p.pageNumber, version:p.evidence.version,
                unreadLines:p.evidence.unreadLines, height:p.evidence.height,
                regions:p.evidence.lines.map(({label,y,bottom}) => ({label,y,bottom})),
              })),
            },
          },
        });
      });

      pdfStagingBuffers.delete(documentId);
    } catch (err) {
      pdfStagingBuffers.delete(documentId);
      logger.error({ ocrJobId, documentId }, 'OCR extraction failed');
      await prisma.ocrJob.update({
        where: { id: ocrJobId },
        data: {
          status: 'FAILED',
          errorMessage: err.message?.includes('local OCR') || err.message?.startsWith('Local OCR')
            ? 'Local OCR unavailable or page unreadable. Check the scanner and retry.'
            : 'Processing failed. Check the original is readable, unlocked and at most 50 pages.',
          completedAt: new Date(),
        },
      });
      await prisma.document.update({
        where: { id: documentId },
        data: { status: 'FAILED' },
      });
    }
  },
};

export async function registerOcrProcessor() {
  await jobQueue.registerProcessor(
    OCR_QUEUE_NAME,
    (payload) => ocrService.executeOcrJob(payload),
    { concurrency: 2 }
  );
}
