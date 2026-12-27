import { z } from 'zod';
import { fileTypeFromBuffer } from 'file-type';
import { BadRequestError } from '../../utils/errors.js';
import { env } from '../../config/env.js';

export const ALLOWED_MIME_TYPES = new Set([
  // Images
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/tiff',
  'image/bmp',
  // PDF & documents
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
  // Video
  'video/mp4',
  'video/webm',
  'video/quicktime',
]);

// Explicitly disallow executable/script MIME types and extensions
const BLOCKED_EXTENSIONS = new Set([
  'exe', 'dll', 'bat', 'cmd', 'sh', 'ps1', 'vbs', 'js', 'mjs', 'cjs', 'php', 'py', 'rb', 'jar', 'html', 'htm', 'svg',
]);

export function extractFileExtension(fileName = '') {
  const clean = String(fileName).split('?')[0].split('#')[0];
  const parts = clean.split('.');
  if (parts.length < 2) return '';
  return parts.pop().toLowerCase().slice(0, 12);
}

/**
 * Validates file buffer size, extension safety, and verifies actual MIME type
 * using magic-byte file signatures when detectable.
 */
export async function validateFileBuffer(buffer, { originalFileName = '', declaredMimeType = '', maxBytes = env.maxFileSizeBytes } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new BadRequestError('Uploaded file is empty', 'EMPTY_FILE');
  }
  if (buffer.length > maxBytes) {
    throw new BadRequestError(
      `File size exceeds limit of ${Math.round(maxBytes / (1024 * 1024))} MB`,
      'FILE_TOO_LARGE'
    );
  }

  const ext = extractFileExtension(originalFileName);
  if (ext && BLOCKED_EXTENSIONS.has(ext)) {
    throw new BadRequestError(`File extension .${ext} is not permitted for security reasons`, 'BLOCKED_EXTENSION');
  }

  const detected = await fileTypeFromBuffer(buffer).catch(() => null);
  const resolvedMime = (detected?.mime || declaredMimeType || 'application/octet-stream').toLowerCase();

  // Reject HTML/SVG disguised as image/doc
  const headText = buffer.subarray(0, 256).toString('utf8').toLowerCase();
  if (resolvedMime === 'image/svg+xml' || headText.includes('<script') || headText.startsWith('<!doctype html')) {
    throw new BadRequestError('Potentially unsafe active document content rejected', 'UNSAFE_FILE_CONTENT');
  }

  if (!ALLOWED_MIME_TYPES.has(resolvedMime)) {
    throw new BadRequestError(`Unsupported file MIME type: ${resolvedMime}`, 'UNSUPPORTED_MIME_TYPE');
  }

  return {
    mimeType: resolvedMime,
    extension: detected?.ext || ext || '',
    size: buffer.length,
  };
}

export const fileListQuerySchema = z.object({
  page: z.string().optional(),
  limit: z.string().optional(),
  search: z.string().optional(),
  sortBy: z.string().optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
  resourceType: z.enum(['image', 'video', 'raw']).optional(),
  processingStatus: z.enum(['PENDING', 'DOWNLOADING', 'UPLOADING', 'UPLOADED', 'FAILED', 'SKIPPED', 'REVIEW_REQUIRED']).optional(),
  datasetId: z.string().uuid().optional(),
});
