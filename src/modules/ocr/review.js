import { reviewPremium } from './premium.js';
import { ConflictError } from '../../utils/errors.js';

export function checkReview(job, pageCount, versions) {
  if (job.status !== 'REVIEWED' || !pageCount || job.ocrResults.length !== pageCount ||
      versions.length !== pageCount) {
    throw new ConflictError('Review every page before approving this document.');
  }
  job.ocrResults.forEach((page, index) => {
    reviewPremium(page.extractedFields, page.correctedFields);
    const version = versions[index];
    if (page.pageNumber !== index + 1 || !page.isReviewed || !page.reviewedById ||
        page.approvedDatasetId || !page.rawText.trim() || page.extractionMethod === 'scanned_requires_ocr' ||
        version.id !== page.id || version.updatedAt !== page.updatedAt.toISOString()) {
      throw new ConflictError('Page review is incomplete or out of date. Reopen the document.');
    }
  });
}
