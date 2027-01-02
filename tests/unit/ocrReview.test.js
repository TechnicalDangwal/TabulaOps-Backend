import { describe, expect, it } from 'vitest';
import { checkReview } from '../../src/modules/ocr/review.js';

const page = { id:'p', pageNumber:1, updatedAt:new Date(), rawText:'Policy No: 000741', isReviewed:true, reviewedById:'r', correctedFields:{ policy:'000741' } };
const job = { status:'REVIEWED', ocrResults:[page] };
const versions = [{ id:page.id, updatedAt:page.updatedAt.toISOString() }];
describe('OCR approval', () => {
  it('accepts current reviewed evidence', () => expect(() => checkReview(job, 1, versions)).not.toThrow());
  for (const change of [{isReviewed:false},{approvedDatasetId:'d'},{rawText:' '},{extractionMethod:'scanned_requires_ocr'},{updatedAt:new Date(0)},{pageNumber:2}]) {
    it('blocks '+Object.keys(change)[0], () => expect(() => checkReview({...job, ocrResults:[{...page,...change}]},1,versions)).toThrow());
  }
  it('requires all pages', () => expect(() => checkReview(job,2,versions)).toThrow());
  it('rejects replay', () => expect(() => checkReview({...job,status:'APPROVED'},1,versions)).toThrow());
});
