import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const binary = fileURLToPath(new URL('../../../node_modules/.bin/tabula-scan', import.meta.url));

export function scanPage(buffer, index) {
  return new Promise((resolve, reject) => {
    const child = execFile(binary, [String(index)], {
      timeout: 15000, maxBuffer: 512 * 1024, killSignal: 'SIGKILL', env: {},
    }, (err, text) => {
      if (err || !text.trim()) reject(new Error('Local OCR unavailable or unreadable page. Check the scanner and retry with a clear PDF.'));
      else resolve(text.trim());
    });
    child.stdin.on('error', () => reject(new Error('Unable to send page to local OCR. Check the scanner and retry.')));
    child.stdin.end(buffer);
  });
}
