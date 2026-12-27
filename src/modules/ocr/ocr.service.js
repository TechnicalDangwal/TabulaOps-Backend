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
    await prisma.ocrJob.update({
      where: { id: ocrJobId },
      data: { status: 'PROCESSING', startedAt: new Date(), attempts: { increment: 1 } },
    });
    await prisma.document.update({
      where: { id: documentId },
      data: { status: 'PROCESSING' },
    });

    try {
      const buffer = consumeStagedPdfBuffer(documentId);
      if (!buffer) {
        throw new Error(
          'Document binary is not staged in memory. Re-upload the PDF or fetch from configured Cloudinary signed URL.'
        );
      }

      const provider = getOcrProvider(providerName);
      const extraction = await provider.extract(buffer, { mimeType: 'application/pdf' });

      const confidences = extraction.pages
        .map((p) => p.confidence)
        .filter((c) => typeof c === 'number' && Number.isFinite(c));
      const avgConfidence = confidences.length
        ? confidences.reduce((a, b) => a + b, 0) / confidences.length
        : null;

      await prisma.$transaction(async (tx) => {
        await tx.ocrResult.deleteMany({ where: { ocrJobId } });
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
          data: { status: 'READY', pageCount: extraction.pageCount },
        });
      });

      pdfStagingBuffers.delete(documentId);
    } catch (err) {
      logger.error({ err, ocrJobId, documentId }, 'OCR extraction failed');
      await prisma.ocrJob.update({
        where: { id: ocrJobId },
        data: {
          status: 'FAILED',
          errorMessage: err.message || 'OCR processing failed',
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
