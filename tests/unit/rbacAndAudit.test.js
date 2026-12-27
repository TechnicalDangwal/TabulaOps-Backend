import { describe, expect, it } from 'vitest';
import { hasPermission } from '../../src/middlewares/auth.middleware.js';
import { maskSensitiveFields } from '../../src/modules/activity-logs/activityLogs.service.js';
import { extractStructuredFieldsFromText } from '../../src/modules/ocr/ocr.interface.js';

describe('Dynamic RBAC & Explicit Deny Precedence', () => {
  it('grants permission when present in role permission set', () => {
    const user = {
      isSuperAdmin: false,
      permissionSet: new Set(['DATASET_VIEW', 'DATASET_EXPORT']),
      deniedPermissionSet: new Set(),
      datasetScopedAllows: new Map(),
      datasetScopedDenies: new Map(),
    };
    expect(hasPermission(user, 'DATASET_VIEW')).toBe(true);
    expect(hasPermission(user, 'USERS_DELETE')).toBe(false);
  });

  it('enforces explicit DENY override even if granted globally or to Super Admin', () => {
    const superAdminWithDeny = {
      isSuperAdmin: true,
      permissionSet: new Set(['DATASET_DELETE']),
      deniedPermissionSet: new Set(['DATASET_DELETE']),
      datasetScopedAllows: new Map(),
      datasetScopedDenies: new Map(),
    };
    expect(hasPermission(superAdminWithDeny, 'DATASET_DELETE')).toBe(false);
    expect(hasPermission(superAdminWithDeny, 'USERS_VIEW')).toBe(true);
  });

  it('supports dataset-scoped ALLOW and DENY overrides without leaking across datasets', () => {
    const user = {
      isSuperAdmin: false,
      permissionSet: new Set(['DATASET_VIEW']),
      deniedPermissionSet: new Set(),
      datasetScopedAllows: new Map([['ds-1', new Set(['DATA_RECORD_UPDATE'])]]),
      datasetScopedDenies: new Map([['ds-2', new Set(['DATASET_VIEW'])]]),
    };
    expect(hasPermission(user, 'DATA_RECORD_UPDATE', 'ds-1')).toBe(true);
    expect(hasPermission(user, 'DATA_RECORD_UPDATE', 'ds-2')).toBe(false);
    expect(hasPermission(user, 'DATASET_VIEW', 'ds-2')).toBe(false);
    expect(hasPermission(user, 'DATASET_VIEW', 'ds-1')).toBe(true);
  });
});

describe('Audit Log Sensitive Field Masking', () => {
  it('redacts passwords, tokens, and secrets recursively', () => {
    const masked = maskSensitiveFields({
      email: 'admin@corp.com',
      password: 'plaintext-password',
      nested: {
        apiKey: 'sk-12345',
        refreshToken: 'jwt-refresh',
        safeField: 'hello',
      },
    });
    expect(masked.email).toBe('admin@corp.com');
    expect(masked.password).toBe('[REDACTED]');
    expect(masked.nested.apiKey).toBe('[REDACTED]');
    expect(masked.nested.refreshToken).toBe('[REDACTED]');
    expect(masked.nested.safeField).toBe('hello');
  });
});

describe('OCR Structured Extraction', () => {
  it('extracts key-value fields, emails, dates, amounts, and tables from text', () => {
    const sample = `
Invoice Number: INV-2026-0042
Vendor: Acme Cloud Systems
Date: 2026-12-01
Contact: billing@acmecloud.io
Total Amount: $4,250.00

Item   Qty   Price
Hosting   1   $3,000.00
Support   1   $1,250.00
    `;
    const { fields, tables } = extractStructuredFieldsFromText(sample);
    expect(fields['Invoice Number']).toBe('INV-2026-0042');
    expect(fields['Vendor']).toBe('Acme Cloud Systems');
    expect(fields._detectedEmails).toContain('billing@acmecloud.io');
    expect(fields._detectedAmounts).toContain('$4,250.00');
    expect(fields._detectedDates).toContain('2026-12-01');
    expect(tables.length).toBe(1);
    expect(tables[0].headers).toEqual(['Item', 'Qty', 'Price']);
    expect(tables[0].rows.length).toBe(2);
  });
});
