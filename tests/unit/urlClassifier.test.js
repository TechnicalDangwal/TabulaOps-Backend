import { describe, expect, it } from 'vitest';
import {
  analyzeSpreadsheetData,
  classifyCellValue,
  classifyUrl,
  extractGoogleSpreadsheetId,
  coerceCellValue,
  URL_CATEGORIES,
} from '../../src/modules/migration/urlClassifier.js';
import { parseCsvBuffer } from '../../src/modules/migration/spreadsheetParser.js';

describe('Intelligent Data Type & URL Classifier', () => {
  it('extracts spreadsheet ID from Google Sheets URLs', () => {
    const id = extractGoogleSpreadsheetId('https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0');
    expect(id).toBe('1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms');
    expect(extractGoogleSpreadsheetId('not-a-valid-sheet')).toBeNull();
  });

  it('never classifies ordinary website URLs for Cloudinary upload', () => {
    const site = classifyUrl('https://example.com/about-us');
    expect(site.category).toBe(URL_CATEGORIES.WEBSITE);
    expect(site.shouldUploadToCloudinary).toBe(false);
  });

  it('classifies direct image, PDF, document, Google Drive, Google Sheets, and unsupported URLs accurately', () => {
    expect(classifyUrl('https://cdn.example.com/photo.jpg').category).toBe(URL_CATEGORIES.IMAGE);
    expect(classifyUrl('https://cdn.example.com/photo.jpg').shouldUploadToCloudinary).toBe(true);

    expect(classifyUrl('https://cdn.example.com/invoice.pdf').category).toBe(URL_CATEGORIES.PDF);
    expect(classifyUrl('https://cdn.example.com/invoice.pdf').shouldUploadToCloudinary).toBe(true);

    expect(classifyUrl('https://cdn.example.com/report.docx').category).toBe(URL_CATEGORIES.DOCUMENT);
    expect(classifyUrl('https://cdn.example.com/report.docx').shouldUploadToCloudinary).toBe(true);

    expect(classifyUrl('https://drive.google.com/file/d/abc123def456/view').category).toBe(URL_CATEGORIES.GOOGLE_DRIVE);
    expect(classifyUrl('https://docs.google.com/spreadsheets/d/abc123def456/edit').category).toBe(URL_CATEGORIES.GOOGLE_SHEETS);
    expect(classifyUrl('javascript:alert(1)').category).toBe(URL_CATEGORIES.UNSUPPORTED);
  });

  it('classifies scalar cell types properly without misclassifying leading-zero codes', () => {
    expect(classifyCellValue('alice@enterprise.com')).toBe('email');
    expect(classifyCellValue('42.50')).toBe('number');
    expect(classifyCellValue('02134')).toBe('text'); // ZIP code
    expect(classifyCellValue('2026-05-10')).toBe('date');
    expect(classifyCellValue('true')).toBe('boolean');
    expect(classifyCellValue('Hello World')).toBe('text');
  });

  it('analyzes spreadsheet tables accurately for migration preview', () => {
    const headers = ['Name', 'Email', 'Revenue', 'Website', 'Avatar', 'Contract'];
    const rows = [
      ['Acme Corp', 'ops@acme.com', '15000', 'https://acme.com', 'https://cdn.acme.com/logo.png', 'https://cdn.acme.com/msa.pdf'],
      ['Beta LLC', 'hi@beta.io', '8200', 'https://beta.io', 'https://cdn.beta.io/pic.webp', 'https://drive.google.com/file/d/123456/view'],
    ];

    const result = analyzeSpreadsheetData(headers, rows);
    expect(result.summary.totalRows).toBe(2);
    expect(result.summary.totalColumns).toBe(6);
    expect(result.summary.ordinaryUrls).toBe(2);
    expect(result.summary.imageUrls).toBe(2);
    expect(result.summary.pdfUrls).toBe(1);
    expect(result.summary.gdriveUrls).toBe(1);
    expect(result.summary.filesRequiringUpload).toBe(4); // 2 images + 1 PDF + 1 Google Drive file (NOT ordinary websites)
    expect(result.summary.warnings.length).toBeGreaterThan(0);
  });

  it('coerces values according to user-selected column types', () => {
    expect(coerceCellValue('$1,250.50', 'number')).toBe(1250.5);
    expect(coerceCellValue('yes', 'boolean')).toBe(true);
    expect(coerceCellValue('no', 'boolean')).toBe(false);
    expect(coerceCellValue('2026-01-15', 'date')).toContain('2026-01-15');
  });
});

describe('CSV Parser', () => {
  it('parses UTF-8 CSV buffers including BOM', () => {
    const csv = Buffer.from('\uFEFFName,Email,Website\nAlice,alice@example.com,https://example.com\nBob,bob@example.com,https://beta.org');
    const parsed = parseCsvBuffer(csv);
    expect(parsed.headers).toEqual(['Name', 'Email', 'Website']);
    expect(parsed.rows.length).toBe(2);
    expect(parsed.rows[0][0]).toBe('Alice');
  });
});
