/**
 * Intelligent data type detection and URL classification engine.
 * CRITICAL RULE: Do not treat every URL as a file! Ordinary websites remain in
 * Neon PostgreSQL; only verified eligible file resources are queued for Cloudinary.
 */

const IMAGE_EXTENSIONS = /\.(jpe?g|png|gif|webp|bmp|tiff?)(\?.*|#.*)?$/i;
const PDF_EXTENSIONS = /\.pdf(\?.*|#.*)?$/i;
const DOCUMENT_EXTENSIONS = /\.(docx?|xlsx?|pptx?|csv|txt|rtf|odt|ods)(\?.*|#.*)?$/i;
const VIDEO_EXTENSIONS = /\.(mp4|webm|mov|avi|mkv|m4v)(\?.*|#.*)?$/i;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const BOOLEAN_TRUE = new Set(['true', 'yes', 'y', '1']);
const BOOLEAN_FALSE = new Set(['false', 'no', 'n', '0']);
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/;
const SLASH_DATE_REGEX = /^\d{1,2}[/-]\d{1,2}[/-]\d{2,4}$/;

export const URL_CATEGORIES = {
  WEBSITE: 'url',
  IMAGE: 'image_url',
  PDF: 'pdf_url',
  DOCUMENT: 'document_url',
  VIDEO: 'video_url',
  GOOGLE_DRIVE: 'gdrive_url',
  GOOGLE_SHEETS: 'gsheet_url',
  UNSUPPORTED: 'unsupported_url',
};

export function extractGoogleSpreadsheetId(rawUrl) {
  const str = String(rawUrl || '').trim();
  const match = str.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) return match[1];
  // Allow raw ID if valid format
  if (/^[a-zA-Z0-9-_]{20,60}$/.test(str)) return str;
  return null;
}

export function extractGoogleDriveFileId(rawUrl) {
  const str = String(rawUrl || '').trim();
  const patterns = [
    /\/file\/d\/([a-zA-Z0-9-_]+)/,
    /[?&]id=([a-zA-Z0-9-_]+)/,
    /\/open\?id=([a-zA-Z0-9-_]+)/,
  ];
  for (const p of patterns) {
    const m = str.match(p);
    if (m) return m[1];
  }
  return null;
}

export function classifyUrl(rawValue) {
  const str = String(rawValue || '').trim();
  let parsed;
  try {
    parsed = new URL(str);
  } catch {
    return null;
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return {
      isUrl: true,
      category: URL_CATEGORIES.UNSUPPORTED,
      shouldUploadToCloudinary: false,
      requiresReview: true,
      reason: `Unsupported protocol: ${parsed.protocol}`,
    };
  }

  const host = parsed.hostname.toLowerCase();
  const pathWithQuery = `${parsed.pathname}${parsed.search}`;

  // Google Sheets
  if (host === 'docs.google.com' && parsed.pathname.includes('/spreadsheets/')) {
    return {
      isUrl: true,
      category: URL_CATEGORIES.GOOGLE_SHEETS,
      shouldUploadToCloudinary: false,
      requiresGoogleApi: true,
      googleId: extractGoogleSpreadsheetId(str),
      reason: 'Google Sheets resource',
    };
  }

  // Google Drive
  if (host === 'drive.google.com' || (host === 'docs.google.com' && parsed.pathname.includes('/document/'))) {
    return {
      isUrl: true,
      category: URL_CATEGORIES.GOOGLE_DRIVE,
      shouldUploadToCloudinary: false,
      requiresGoogleApi: true,
      googleId: extractGoogleDriveFileId(str),
      reason: 'Google Drive resource (requires Drive API / OAuth)',
    };
  }

  // Direct PDF
  if (PDF_EXTENSIONS.test(parsed.pathname) || /[?&](format|ext)=pdf(&|$)/i.test(pathWithQuery)) {
    return {
      isUrl: true,
      category: URL_CATEGORIES.PDF,
      shouldUploadToCloudinary: true,
      requiresMimeVerification: true,
      reason: 'Potential direct PDF URL',
    };
  }

  // Direct Image
  if (IMAGE_EXTENSIONS.test(parsed.pathname) || /[?&](format|fm)=(jpe?g|png|gif|webp)(&|$)/i.test(pathWithQuery)) {
    return {
      isUrl: true,
      category: URL_CATEGORIES.IMAGE,
      shouldUploadToCloudinary: true,
      requiresMimeVerification: true,
      reason: 'Potential direct image URL',
    };
  }

  // Direct Document
  if (DOCUMENT_EXTENSIONS.test(parsed.pathname)) {
    return {
      isUrl: true,
      category: URL_CATEGORIES.DOCUMENT,
      shouldUploadToCloudinary: true,
      requiresMimeVerification: true,
      reason: 'Potential direct document URL',
    };
  }

  // Video URL
  if (VIDEO_EXTENSIONS.test(parsed.pathname)) {
    return {
      isUrl: true,
      category: URL_CATEGORIES.VIDEO,
      shouldUploadToCloudinary: false,
      requiresReview: true,
      reason: 'Direct video URL (review before uploading large media)',
    };
  }

  // Ordinary website URL (NEVER upload to Cloudinary!)
  return {
    isUrl: true,
    category: URL_CATEGORIES.WEBSITE,
    shouldUploadToCloudinary: false,
    requiresReview: false,
    reason: 'Ordinary website URL — stored directly in PostgreSQL',
  };
}

export function classifyCellValue(value) {
  if (value === null || value === undefined || value === '') return 'empty';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  if (value instanceof Date && !Number.isNaN(value.getTime())) return 'date';

  const str = String(value).trim();
  if (!str) return 'empty';

  const lower = str.toLowerCase();
  if (BOOLEAN_TRUE.has(lower) || BOOLEAN_FALSE.has(lower)) {
    // Only treat literal 'true'/'false'/'yes'/'no' as boolean (not plain '0'/'1' which could be numbers)
    if (['true', 'false', 'yes', 'no'].includes(lower)) return 'boolean';
  }

  if (/^https?:\/\//i.test(str) || /^(ftp|file|javascript|data):/i.test(str)) {
    const info = classifyUrl(str);
    return info ? info.category : 'url';
  }

  if (EMAIL_REGEX.test(str)) return 'email';

  const numericCandidate = str.replace(/[,$\s]/g, '');
  if (numericCandidate && /^-?\d+(\.\d+)?$/.test(numericCandidate) && Number.isFinite(Number(numericCandidate))) {
    // Don't misclassify leading-zero IDs like ZIP codes / phone numbers as numeric
    if (!/^0\d+/.test(numericCandidate.replace(/^-/, ''))) {
      return 'number';
    }
  }

  if (ISO_DATE_REGEX.test(str) || SLASH_DATE_REGEX.test(str)) {
    const parsed = Date.parse(str);
    if (!Number.isNaN(parsed)) return 'date';
  }

  return 'text';
}

/**
 * Analyzes an entire table (headers + rows) and produces rich column statistics,
 * dominant types, URL counts, Cloudinary upload estimates, and validation warnings.
 */
export function analyzeSpreadsheetData(headers = [], rows = []) {
  const counts = {
    totalRows: rows.length,
    totalColumns: headers.length,
    textColumns: 0,
    numericColumns: 0,
    dateColumns: 0,
    booleanColumns: 0,
    emailColumns: 0,
    urlColumns: 0,
    imageUrls: 0,
    pdfUrls: 0,
    documentUrls: 0,
    videoUrls: 0,
    gdriveUrls: 0,
    gsheetUrls: 0,
    ordinaryUrls: 0,
    unsupportedUrls: 0,
    filesRequiringUpload: 0,
    warnings: [],
  };

  const columns = headers.map((header, colIdx) => {
    const typeCounts = {};
    let nonEmpty = 0;
    let sampleValues = [];
    let fileCandidates = 0;

    for (let r = 0; r < rows.length; r++) {
      const val = rows[r]?.[colIdx];
      const cellType = classifyCellValue(val);
      if (cellType === 'empty') continue;

      nonEmpty += 1;
      typeCounts[cellType] = (typeCounts[cellType] || 0) + 1;

      if (sampleValues.length < 3) {
        sampleValues.push(val instanceof Date ? val.toISOString() : String(val).slice(0, 120));
      }

      if (cellType === URL_CATEGORIES.IMAGE) {
        counts.imageUrls += 1;
        counts.filesRequiringUpload += 1;
        fileCandidates += 1;
      } else if (cellType === URL_CATEGORIES.PDF) {
        counts.pdfUrls += 1;
        counts.filesRequiringUpload += 1;
        fileCandidates += 1;
      } else if (cellType === URL_CATEGORIES.DOCUMENT) {
        counts.documentUrls += 1;
        counts.filesRequiringUpload += 1;
        fileCandidates += 1;
      } else if (cellType === URL_CATEGORIES.VIDEO) {
        counts.videoUrls += 1;
      } else if (cellType === URL_CATEGORIES.GOOGLE_DRIVE) {
        counts.gdriveUrls += 1;
        counts.filesRequiringUpload += 1;
        fileCandidates += 1;
      } else if (cellType === URL_CATEGORIES.GOOGLE_SHEETS) {
        counts.gsheetUrls += 1;
      } else if (cellType === URL_CATEGORIES.WEBSITE) {
        counts.ordinaryUrls += 1;
      } else if (cellType === URL_CATEGORIES.UNSUPPORTED) {
        counts.unsupportedUrls += 1;
      }
    }

    // Choose dominant detected type
    let detectedType = 'text';
    if (nonEmpty > 0) {
      const sorted = Object.entries(typeCounts).sort((a, b) => b[1] - a[1]);
      detectedType = sorted[0][0];
    }

    if (detectedType === 'number') counts.numericColumns += 1;
    else if (detectedType === 'date') counts.dateColumns += 1;
    else if (detectedType === 'boolean') counts.booleanColumns += 1;
    else if (detectedType === 'email') counts.emailColumns += 1;
    else if (
      ['url', 'image_url', 'pdf_url', 'document_url', 'video_url', 'gdrive_url', 'gsheet_url'].includes(detectedType)
    ) {
      counts.urlColumns += 1;
    } else {
      counts.textColumns += 1;
    }

    return {
      index: colIdx,
      originalName: String(header || `Column ${colIdx + 1}`),
      detectedType,
      nonEmptyCount: nonEmpty,
      emptyCount: rows.length - nonEmpty,
      fileCandidates,
      typeBreakdown: typeCounts,
      sampleValues,
    };
  });

  if (counts.unsupportedUrls > 0) {
    counts.warnings.push(`${counts.unsupportedUrls} URL(s) use unsupported protocols and will be preserved for manual review.`);
  }
  if (counts.gdriveUrls > 0) {
    counts.warnings.push(`${counts.gdriveUrls} Google Drive link(s) detected; Drive API/OAuth access may be required to ingest them.`);
  }
  if (rows.length === 0) {
    counts.warnings.push('No data rows detected in the selected worksheet.');
  }

  return { columns, summary: counts };
}

export function coerceCellValue(rawValue, targetType) {
  if (rawValue === null || rawValue === undefined || rawValue === '') return null;
  if (targetType === 'number') {
    const cleaned = String(rawValue).replace(/[,$\s]/g, '');
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : String(rawValue);
  }
  if (targetType === 'boolean') {
    if (typeof rawValue === 'boolean') return rawValue;
    const lower = String(rawValue).trim().toLowerCase();
    if (BOOLEAN_TRUE.has(lower)) return true;
    if (BOOLEAN_FALSE.has(lower)) return false;
    return String(rawValue);
  }
  if (targetType === 'date') {
    if (rawValue instanceof Date) return rawValue.toISOString();
    const dmy = String(rawValue).trim().match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
    if (dmy) {
      const [,d,m,y] = dmy;
      const date = y + '-' + m.padStart(2,'0') + '-' + d.padStart(2,'0');
      const timestamp = Date.parse(date);
      return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(date) ? date : String(rawValue);
    }
    const parsed = Date.parse(String(rawValue));
    return Number.isNaN(parsed) ? String(rawValue) : new Date(parsed).toISOString();
  }
  if (rawValue instanceof Date) return rawValue.toISOString();
  return String(rawValue).trim();
}
