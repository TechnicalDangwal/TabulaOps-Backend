/**
 * Abstract storage provider interface.
 * Implement this contract to add AWS S3, Azure Blob, GCS, etc. without rewriting
 * migration, file management, or OCR services.
 */
export class StorageProviderInterface {
  get name() {
    throw new Error('StorageProvider.name getter must be implemented');
  }

  isConfigured() {
    throw new Error('StorageProvider.isConfigured() must be implemented');
  }

  /**
   * @param {object} params
   * @param {Buffer} params.buffer
   * @param {string} params.fileName
   * @param {string} params.mimeType
   * @param {string} params.folder
   * @param {string} [params.resourceType]
   * @param {string} [params.accessMode] 'authenticated' | 'private' | 'public'
   * @param {string} [params.publicId]
   * @returns {Promise<{publicId: string, secureUrl: string, resourceType: string, bytes: number, format: string, version: number}>}
   */
  async uploadBuffer(_params) {
    throw new Error('StorageProvider.uploadBuffer() must be implemented');
  }

  async deleteAsset(_publicId, _resourceType = 'raw', _accessMode = 'authenticated') {
    throw new Error('StorageProvider.deleteAsset() must be implemented');
  }

  getSignedDeliveryUrl(_publicId, _options = {}) {
    throw new Error('StorageProvider.getSignedDeliveryUrl() must be implemented');
  }
}
