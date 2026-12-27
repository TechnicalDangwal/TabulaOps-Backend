import path from 'path';
import { v2 as cloudinary } from 'cloudinary';
import { env } from '../../config/env.js';
import { ServiceUnavailableError } from '../../utils/errors.js';
import { StorageProviderInterface } from './storage.interface.js';

export class CloudinaryStorageProvider extends StorageProviderInterface {
  constructor() {
    super();
    this._configured = false;
    if (env.isCloudinaryConfigured) {
      cloudinary.config({
        cloud_name: env.CLOUDINARY_CLOUD_NAME,
        api_key: env.CLOUDINARY_API_KEY,
        api_secret: env.CLOUDINARY_API_SECRET,
        secure: true,
      });
      this._configured = true;
    }
  }

  get name() {
    return 'cloudinary';
  }

  isConfigured() {
    return this._configured;
  }

  assertConfigured() {
    if (!this._configured) {
      throw new ServiceUnavailableError(
        'Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in backend/.env.',
        'CLOUDINARY_NOT_CONFIGURED'
      );
    }
  }

  resolveResourceType(mimeType = '') {
    if (mimeType.startsWith('image/')) return 'image';
    if (mimeType.startsWith('video/')) return 'video';
    // PDFs and documents are safest as 'raw' or 'image' (Cloudinary handles PDF delivery reliably as 'raw' or 'image')
    return 'raw';
  }

  async uploadBuffer({
    buffer,
    fileName,
    mimeType = 'application/octet-stream',
    folder = env.CLOUDINARY_UPLOAD_FOLDER,
    resourceType,
    accessMode = 'authenticated',
    publicId,
  }) {
    this.assertConfigured();

    const resolvedType = resourceType || this.resolveResourceType(mimeType);
    const deliveryType = accessMode === 'public' ? 'upload' : 'authenticated';

    return new Promise((resolve, reject) => {
      const uploadOptions = {
        folder,
        resource_type: resolvedType,
        type: deliveryType,
        use_filename: true,
        unique_filename: true,
        overwrite: false,
      };
      if (publicId) {
        uploadOptions.public_id = publicId;
      }
      if (fileName) {
        uploadOptions.filename_override = path.basename(fileName);
        uploadOptions.context = `original_filename=${encodeURIComponent(fileName)}`;
      }

      const stream = cloudinary.uploader.upload_stream(uploadOptions, (err, result) => {
        if (err) return reject(err);
        return resolve({
          publicId: result.public_id,
          secureUrl: result.secure_url,
          resourceType: result.resource_type,
          bytes: result.bytes,
          format: result.format || '',
          version: result.version,
          accessMode: deliveryType === 'upload' ? 'public' : 'authenticated',
        });
      });

      stream.end(buffer);
    });
  }

  async deleteAsset(publicId, resourceType = 'raw', accessMode = 'authenticated') {
    this.assertConfigured();
    const deliveryType = accessMode === 'public' ? 'upload' : 'authenticated';
    return cloudinary.uploader.destroy(publicId, {
      resource_type: resourceType,
      type: deliveryType,
      invalidate: true,
    });
  }

  getSignedDeliveryUrl(publicId, { resourceType = 'raw', accessMode = 'authenticated', format, ttlSeconds } = {}) {
    this.assertConfigured();
    const deliveryType = accessMode === 'public' ? 'upload' : 'authenticated';
    const expiresAt = Math.floor(Date.now() / 1000) + (ttlSeconds || env.SIGNED_URL_TTL_SECONDS);

    if (deliveryType === 'upload') {
      return cloudinary.url(publicId, {
        resource_type: resourceType,
        type: 'upload',
        secure: true,
        format,
      });
    }

    return cloudinary.url(publicId, {
      resource_type: resourceType,
      type: 'authenticated',
      sign_url: true,
      secure: true,
      format,
      expires_at: expiresAt,
    });
  }

  /**
   * Generates signed upload parameters so authorized backend flows or direct signed widgets
   * never expose the Cloudinary API secret.
   */
  generateSignedUploadParams({ folder = env.CLOUDINARY_UPLOAD_FOLDER, resourceType = 'auto' } = {}) {
    this.assertConfigured();
    const timestamp = Math.round(Date.now() / 1000);
    const paramsToSign = { timestamp, folder, type: 'authenticated' };
    const signature = cloudinary.utils.api_sign_request(paramsToSign, env.CLOUDINARY_API_SECRET);
    return {
      cloudName: env.CLOUDINARY_CLOUD_NAME,
      apiKey: env.CLOUDINARY_API_KEY,
      timestamp,
      folder,
      resourceType,
      signature,
      type: 'authenticated',
    };
  }
}
