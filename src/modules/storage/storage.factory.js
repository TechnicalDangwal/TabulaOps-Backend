import { env } from '../../config/env.js';
import { CloudinaryStorageProvider } from './cloudinary.provider.js';
import { StorageProviderInterface } from './storage.interface.js';

/**
 * Fallback stub provider only used when STORAGE_PROVIDER=local_mock (e.g. unit tests)
 * or explicit test overrides. Production always uses CloudinaryStorageProvider.
 */
class MockStorageProvider extends StorageProviderInterface {
  constructor() {
    super();
    this.store = new Map();
  }

  get name() {
    return 'local_mock';
  }

  isConfigured() {
    return true;
  }

  async uploadBuffer({ buffer, fileName, mimeType = 'application/octet-stream', folder = 'mock' }) {
    const id = `${folder}/${Date.now()}-${String(fileName || 'asset').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const resourceType = mimeType.startsWith('image/') ? 'image' : mimeType.startsWith('video/') ? 'video' : 'raw';
    this.store.set(id, { buffer, mimeType, fileName });
    return {
      publicId: id,
      secureUrl: `https://res.cloudinary.com/mock-cloud/${resourceType}/authenticated/${id}`,
      resourceType,
      bytes: buffer.length,
      format: (fileName || '').split('.').pop() || '',
      version: 1,
      accessMode: 'authenticated',
    };
  }

  async deleteAsset(publicId) {
    this.store.delete(publicId);
    return { result: 'ok' };
  }

  getSignedDeliveryUrl(publicId, { resourceType = 'raw' } = {}) {
    return `https://res.cloudinary.com/mock-cloud/${resourceType}/authenticated/s--mock--/${publicId}`;
  }
}

let cachedProvider = null;

export function getStorageProvider() {
  if (cachedProvider) return cachedProvider;
  if (env.STORAGE_PROVIDER === 'local_mock') {
    cachedProvider = new MockStorageProvider();
  } else {
    cachedProvider = new CloudinaryStorageProvider();
  }
  return cachedProvider;
}

export function setStorageProviderForTest(provider) {
  cachedProvider = provider;
}
