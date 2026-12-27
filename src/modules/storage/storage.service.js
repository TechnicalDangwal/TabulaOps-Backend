import path from 'path';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { AUDIT_MODULES } from '../../constants/permissions.js';
import { sha256 } from '../../utils/crypto.js';
import { safeFetchBuffer } from '../../utils/ssrf.js';
import { ConflictError, NotFoundError } from '../../utils/errors.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { getStorageProvider } from './storage.factory.js';
import { storageRepository } from './storage.repository.js';
import { validateFileBuffer } from './storage.validators.js';

export const storageService = {
  getProviderStatus() {
    const provider = getStorageProvider();
    return {
      provider: provider.name,
      configured: provider.isConfigured(),
      maxFileSizeMb: env.CLOUDINARY_MAX_FILE_SIZE_MB,
    };
  },

  async uploadBufferAsset({
    buffer,
    originalFileName,
    declaredMimeType,
    uploadedById,
    datasetId = null,
    recordId = null,
    columnName = null,
    originalSourceUrl = null,
    folder = env.CLOUDINARY_UPLOAD_FOLDER,
    accessMode = 'authenticated',
    idempotencyKey = null,
  }) {
    if (idempotencyKey) {
      const existingByKey = await storageRepository.findByIdempotencyKey(idempotencyKey);
      if (existingByKey && existingByKey.processingStatus === 'UPLOADED') {
        return { asset: existingByKey, deduplicated: true };
      }
    }

    const validated = await validateFileBuffer(buffer, {
      originalFileName,
      declaredMimeType,
    });
    const checksum = sha256(buffer);
    const provider = getStorageProvider();

    const uploadResult = await provider.uploadBuffer({
      buffer,
      fileName: originalFileName,
      mimeType: validated.mimeType,
      folder,
      accessMode,
    });

    const assetData = {
      originalFileName: path.basename(originalFileName || 'upload'),
      storedFileName: uploadResult.publicId,
      originalSourceUrl,
      cloudinaryPublicId: uploadResult.publicId,
      cloudinarySecureUrl: uploadResult.secureUrl,
      resourceType: uploadResult.resourceType,
      mimeType: validated.mimeType,
      fileSize: uploadResult.bytes || validated.size,
      fileExtension: validated.extension || uploadResult.format || null,
      storageProvider: provider.name,
      accessMode: uploadResult.accessMode || accessMode,
      checksum,
      idempotencyKey: idempotencyKey || null,
      datasetId,
      recordId,
      columnName,
      uploadedById,
      processingStatus: 'UPLOADED',
      errorMessage: null,
    };

    const asset = await storageRepository.create(assetData);
    return { asset, deduplicated: false };
  },

  /**
   * Downloads a verified external URL (with SSRF defense, redirect validation,
   * byte limit, and magic-byte MIME check) and uploads it to Cloudinary.
   * On failure, preserves the original URL and records a FAILED FileAsset so it can be retried.
   */
  async ingestFromExternalUrl({
    sourceUrl,
    uploadedById,
    datasetId = null,
    recordId = null,
    columnName = null,
    folder = `${env.CLOUDINARY_UPLOAD_FOLDER}/migrations`,
    idempotencyKey = null,
  }) {
    const key = idempotencyKey || sha256(`${datasetId || 'global'}:${sourceUrl}`);
    const existing = await storageRepository.findByIdempotencyKey(key);
    if (existing && existing.processingStatus === 'UPLOADED') {
      return { asset: existing, status: 'deduplicated' };
    }

    let assetRecord = existing;
    if (!assetRecord) {
      const parsedName = deriveFileNameFromUrl(sourceUrl);
      assetRecord = await storageRepository.create({
        originalFileName: parsedName,
        originalSourceUrl: sourceUrl,
        storageProvider: getStorageProvider().name,
        accessMode: 'authenticated',
        idempotencyKey: key,
        datasetId,
        recordId,
        columnName,
        uploadedById,
        processingStatus: 'DOWNLOADING',
      });
    } else {
      assetRecord = await storageRepository.update(assetRecord.id, {
        processingStatus: 'DOWNLOADING',
        retryCount: { increment: 1 },
        errorMessage: null,
      });
    }

    try {
      const downloaded = await safeFetchBuffer(sourceUrl, {
        timeoutMs: env.EXTERNAL_FETCH_TIMEOUT_MS,
        maxBytes: env.maxDownloadSizeBytes,
      });

      const validated = await validateFileBuffer(downloaded.buffer, {
        originalFileName: assetRecord.originalFileName,
        declaredMimeType: downloaded.contentType,
        maxBytes: env.maxDownloadSizeBytes,
      });

      const checksum = sha256(downloaded.buffer);
      await storageRepository.update(assetRecord.id, { processingStatus: 'UPLOADING' });

      const provider = getStorageProvider();
      const uploadResult = await provider.uploadBuffer({
        buffer: downloaded.buffer,
        fileName: assetRecord.originalFileName,
        mimeType: validated.mimeType,
        folder,
        accessMode: 'authenticated',
      });

      const updated = await storageRepository.update(assetRecord.id, {
        storedFileName: uploadResult.publicId,
        cloudinaryPublicId: uploadResult.publicId,
        cloudinarySecureUrl: uploadResult.secureUrl,
        resourceType: uploadResult.resourceType,
        mimeType: validated.mimeType,
        fileSize: uploadResult.bytes || validated.size,
        fileExtension: validated.extension || uploadResult.format || null,
        storageProvider: provider.name,
        checksum,
        processingStatus: 'UPLOADED',
        errorMessage: null,
      });

      return { asset: updated, status: 'uploaded' };
    } catch (err) {
      const updated = await storageRepository.update(assetRecord.id, {
        processingStatus: 'FAILED',
        errorMessage: err.message || 'Failed to ingest external file URL',
      });
      return { asset: updated, status: 'failed', error: err.message };
    }
  },

  async retryFailedAsset(assetId, actorUserId, req) {
    const asset = await storageRepository.findById(assetId);
    if (!asset || asset.deletedAt) throw new NotFoundError('File asset not found');
    if (!asset.originalSourceUrl) {
      throw new ConflictError('Only URL-ingested assets can be retried automatically');
    }
    const result = await this.ingestFromExternalUrl({
      sourceUrl: asset.originalSourceUrl,
      uploadedById: actorUserId,
      datasetId: asset.datasetId,
      recordId: asset.recordId,
      columnName: asset.columnName,
      idempotencyKey: asset.idempotencyKey,
    });
    await activityLogService.logFromRequest(req, {
      actorUserId,
      action: 'FILE_RETRY',
      module: AUDIT_MODULES.FILES,
      resourceType: 'FileAsset',
      resourceId: assetId,
      metadata: { status: result.status },
    });
    return result;
  },

  async replaceAssetFile(assetId, { buffer, originalFileName, declaredMimeType }, req) {
    const existing = await storageRepository.findById(assetId);
    if (!existing || existing.deletedAt) throw new NotFoundError('File asset not found');

    const validated = await validateFileBuffer(buffer, { originalFileName, declaredMimeType });
    const provider = getStorageProvider();
    const uploadResult = await provider.uploadBuffer({
      buffer,
      fileName: originalFileName,
      mimeType: validated.mimeType,
      folder: env.CLOUDINARY_UPLOAD_FOLDER,
      accessMode: existing.accessMode || 'authenticated',
    });

    const updated = await storageRepository.update(existing.id, {
      originalFileName: path.basename(originalFileName),
      storedFileName: uploadResult.publicId,
      cloudinaryPublicId: uploadResult.publicId,
      cloudinarySecureUrl: uploadResult.secureUrl,
      resourceType: uploadResult.resourceType,
      mimeType: validated.mimeType,
      fileSize: uploadResult.bytes || validated.size,
      fileExtension: validated.extension || null,
      checksum: sha256(buffer),
      processingStatus: 'UPLOADED',
      errorMessage: null,
    });

    // Best-effort cleanup of replaced asset from storage provider
    if (existing.cloudinaryPublicId && existing.cloudinaryPublicId !== uploadResult.publicId && provider.isConfigured()) {
      provider.deleteAsset(existing.cloudinaryPublicId, existing.resourceType, existing.accessMode).catch(() => {});
    }

    await activityLogService.logFromRequest(req, {
      action: 'FILE_REPLACED',
      module: AUDIT_MODULES.FILES,
      resourceType: 'FileAsset',
      resourceId: existing.id,
      beforeValue: { originalFileName: existing.originalFileName, fileSize: existing.fileSize },
      afterValue: { originalFileName: updated.originalFileName, fileSize: updated.fileSize },
    });

    return updated;
  },

  async getSignedAccessUrl(asset) {
    if (!asset?.cloudinaryPublicId) return asset?.originalSourceUrl || null;
    const provider = getStorageProvider();
    if (!provider.isConfigured()) return asset.originalSourceUrl || null;
    return provider.getSignedDeliveryUrl(asset.cloudinaryPublicId, {
      resourceType: asset.resourceType,
      accessMode: asset.accessMode,
      format: asset.fileExtension && asset.resourceType === 'image' ? asset.fileExtension : undefined,
    });
  },

  async safeDeleteAsset(assetId, req) {
    const asset = await storageRepository.findById(assetId);
    if (!asset || asset.deletedAt) throw new NotFoundError('File asset not found');

    // Protect files referenced by OCR Documents
    if (asset._count?.documents > 0) {
      throw new ConflictError(
        `Cannot delete file while referenced by ${asset._count.documents} document(s).`,
        'FILE_IN_USE'
      );
    }

    // Protect files referenced by active dataset records
    const refCount = await storageRepository.countRecordReferences(asset.id);
    if (refCount > 0) {
      throw new ConflictError(
        `Cannot delete file while referenced by ${refCount} active dataset record(s).`,
        'FILE_IN_USE'
      );
    }

    await prisma.fileAsset.update({
      where: { id: asset.id },
      data: { deletedAt: new Date() },
    });

    const provider = getStorageProvider();
    if (asset.cloudinaryPublicId && provider.isConfigured()) {
      await provider.deleteAsset(asset.cloudinaryPublicId, asset.resourceType, asset.accessMode).catch(() => {});
    }

    await activityLogService.logFromRequest(req, {
      action: 'FILE_DELETED',
      module: AUDIT_MODULES.FILES,
      resourceType: 'FileAsset',
      resourceId: asset.id,
      beforeValue: { originalFileName: asset.originalFileName, cloudinaryPublicId: asset.cloudinaryPublicId },
    });

    return true;
  },

  generateSignedUploadParams(options) {
    const provider = getStorageProvider();
    if (typeof provider.generateSignedUploadParams === 'function') {
      return provider.generateSignedUploadParams(options);
    }
    return null;
  },
};

function deriveFileNameFromUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    const base = path.basename(parsed.pathname || '');
    return base && base.length > 0 && base !== '/' ? decodeURIComponent(base).slice(0, 120) : 'remote-asset';
  } catch {
    return 'remote-asset';
  }
}
