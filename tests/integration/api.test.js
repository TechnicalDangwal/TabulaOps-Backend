import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';

const app = createApp();

describe('API Integration & Auth Enforcement', () => {
  it('returns consistent JSON response on /api/v1/health', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.status).toBe('ok');
    expect(res.headers['x-request-id']).toBeTruthy();
  });

  it('exposes OpenAPI specification at /api/docs.json', async () => {
    const res = await request(app).get('/api/docs.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.0.3');
    expect(res.body.info.title).toContain('TabulaOps');
  });

  it('blocks unauthenticated access to every protected endpoint (401)', async () => {
    const protectedEndpoints = [
      { method: 'get', path: '/api/v1/users' },
      { method: 'get', path: '/api/v1/roles' },
      { method: 'get', path: '/api/v1/permissions' },
      { method: 'get', path: '/api/v1/dashboard/summary' },
      { method: 'get', path: '/api/v1/activity-logs' },
      { method: 'get', path: '/api/v1/datasets' },
      { method: 'get', path: '/api/v1/migrations' },
      { method: 'get', path: '/api/v1/files' },
      { method: 'get', path: '/api/v1/ocr' },
      { method: 'get', path: '/api/v1/settings' },
    ];

    for (const ep of protectedEndpoints) {
      const res = await request(app)[ep.method](ep.path);
      expect(res.status, `${ep.method.toUpperCase()} ${ep.path}`).toBe(401);
      expect(res.body.success).toBe(false);
    }
  });

  it('rejects malformed login payloads with 422 validation error', async () => {
    const res = await request(app).post('/api/v1/auth/login').send({ email: 'not-an-email', password: '' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('returns structured 404 for unknown routes', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe('ROUTE_NOT_FOUND');
  });
});
