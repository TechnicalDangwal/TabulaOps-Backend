import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export function fingerprint(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sourceStore(directory = resolve('.private-ocr')) {
  function path(id) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid document ID');
    return resolve(directory, id + '.pdf');
  }
  return {
    async save(id, buffer) {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(path(id), buffer, { flag: 'wx', mode: 0o600 });
    },
    async load(id, checksum) {
      const buffer = await readFile(path(id));
      if (fingerprint(buffer) !== checksum) throw new Error('Source has changed');
      return buffer;
    },
  };
}
