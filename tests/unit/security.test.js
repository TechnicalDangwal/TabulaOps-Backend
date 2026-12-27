import { describe, expect, it } from 'vitest';
import { isPrivateIpAddress, validateSafeExternalUrl } from '../../src/utils/ssrf.js';
import {
  generateTemporaryPassword,
  hashPassword,
  verifyPassword,
  sanitizeUser,
  computeRowHash,
} from '../../src/utils/crypto.js';
import { neutralizeCsvCell, safeColumnKey } from '../../src/utils/pagination.js';
import { validateFileBuffer } from '../../src/modules/storage/storage.validators.js';

describe('SSRF Protection & URL Security', () => {
  it('detects private, loopback, and cloud metadata IPs', () => {
    expect(isPrivateIpAddress('127.0.0.1')).toBe(true);
    expect(isPrivateIpAddress('10.0.0.15')).toBe(true);
    expect(isPrivateIpAddress('172.16.5.4')).toBe(true);
    expect(isPrivateIpAddress('192.168.1.1')).toBe(true);
    expect(isPrivateIpAddress('169.254.169.254')).toBe(true);
    expect(isPrivateIpAddress('::1')).toBe(true);
    expect(isPrivateIpAddress('fe80::1')).toBe(true);
    expect(isPrivateIpAddress('8.8.8.8')).toBe(false);
    expect(isPrivateIpAddress('1.1.1.1')).toBe(false);
  });

  it('blocks non-HTTP protocols, embedded credentials, localhost, and internal IPs', async () => {
    await expect(validateSafeExternalUrl('file:///etc/passwd', { resolveDns: false })).rejects.toThrow();
    await expect(validateSafeExternalUrl('javascript:alert(1)', { resolveDns: false })).rejects.toThrow();
    await expect(validateSafeExternalUrl('http://user:pass@example.com/file.pdf', { resolveDns: false })).rejects.toThrow();
    await expect(validateSafeExternalUrl('http://localhost:5000/api/v1/health', { resolveDns: false })).rejects.toThrow();
    await expect(validateSafeExternalUrl('http://169.254.169.254/latest/meta-data/', { resolveDns: false })).rejects.toThrow();
    await expect(validateSafeExternalUrl('http://10.0.0.1/secret', { resolveDns: false })).rejects.toThrow();
    await expect(validateSafeExternalUrl('http://metadata.google.internal/', { resolveDns: false })).rejects.toThrow();

    const ok = await validateSafeExternalUrl('https://example.com/assets/logo.png', { resolveDns: false });
    expect(ok.hostname).toBe('example.com');
  });
});

describe('Crypto & Password Hygiene', () => {
  it('generates strong temporary passwords meeting complexity policy', () => {
    const pw = generateTemporaryPassword(16);
    expect(pw.length).toBe(16);
    expect(/[A-Z]/.test(pw)).toBe(true);
    expect(/[a-z]/.test(pw)).toBe(true);
    expect(/[0-9]/.test(pw)).toBe(true);
    expect(/[^A-Za-z0-9]/.test(pw)).toBe(true);
  });

  it('hashes and verifies passwords securely with bcrypt', async () => {
    const hash = await hashPassword('Enterprise@2026!');
    expect(hash).not.toContain('Enterprise@2026!');
    expect(await verifyPassword('Enterprise@2026!', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword!', hash)).toBe(false);
  });

  it('strips secrets and tokens when sanitizing user objects', () => {
    const safe = sanitizeUser({
      id: 'u1',
      email: 'a@b.com',
      passwordHash: 'secret-hash',
      googleAccessToken: 'tok',
      googleRefreshToken: 'rtok',
      failedLoginAttempts: 3,
    });
    expect(safe.passwordHash).toBeUndefined();
    expect(safe.googleAccessToken).toBeUndefined();
    expect(safe.googleRefreshToken).toBeUndefined();
    expect(safe.email).toBe('a@b.com');
  });

  it('computes deterministic row hashes independent of key insertion order', () => {
    const h1 = computeRowHash({ a: 1, b: 'two' });
    const h2 = computeRowHash({ b: 'two', a: 1 });
    expect(h1).toBe(h2);
  });
});

describe('Safe Column Keys & CSV Formula Neutralization', () => {
  it('generates unique safe keys avoiding prototype pollution', () => {
    const used = new Set();
    expect(safeColumnKey('Full Name', used)).toBe('full_name');
    expect(safeColumnKey('Full Name', used)).toBe('full_name_2');
    expect(safeColumnKey('__proto__', used)).toBe('proto');
    expect(safeColumnKey('constructor', used)).toBe('col_constructor');
    expect(safeColumnKey('123 Amount', used)).toBe('col_123_amount');
  });

  it('neutralizes CSV injection prefixes', () => {
    expect(neutralizeCsvCell('=CMD("calc")')).toBe("'=CMD(\"calc\")");
    expect(neutralizeCsvCell('+123')).toBe("'+123");
    expect(neutralizeCsvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(neutralizeCsvCell('Normal text')).toBe('Normal text');
  });
});

describe('File Upload Validation', () => {
  it('rejects executable extensions and spoofed HTML/SVG content', async () => {
    await expect(
      validateFileBuffer(Buffer.from('echo hi'), { originalFileName: 'payload.exe', declaredMimeType: 'application/octet-stream' })
    ).rejects.toThrow();

    await expect(
      validateFileBuffer(Buffer.from('<!doctype html><script>alert(1)</script>'), { originalFileName: 'fake.png', declaredMimeType: 'image/png' })
    ).rejects.toThrow();
  });

  it('accepts valid PNG binary signatures', async () => {
    // Minimal PNG magic header bytes
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    const res = await validateFileBuffer(pngHeader, { originalFileName: 'avatar.png', declaredMimeType: 'image/png' });
    expect(res.mimeType).toBe('image/png');
    expect(res.extension).toBe('png');
  });
});
