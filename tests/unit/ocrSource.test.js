import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fingerprint, sourceStore } from '../../src/modules/ocr/source.js';

it('reopens private original after restart and rejects replacement or tampering', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ocr-test-'));
  const id = randomUUID();
  const bytes = Buffer.from('%PDF-fiction');
  try {
    await sourceStore(dir).save(id, bytes);
    expect(await sourceStore(dir).load(id, fingerprint(bytes))).toEqual(bytes);
    await expect(sourceStore(dir).save(id, bytes)).rejects.toThrow();
    await expect(sourceStore(dir).load(id, 'wrong')).rejects.toThrow();
    await expect(sourceStore(dir).load('../other', 'wrong')).rejects.toThrow();
  } finally {
    await rm(dir, { recursive:true });
  }
});
