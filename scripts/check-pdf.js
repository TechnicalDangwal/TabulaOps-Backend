import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { EmbeddedPdfOcrProvider } from '../src/modules/ocr/ocr.providers.js';
const provider = new EmbeddedPdfOcrProvider();
for (const name of ['digital', 'scan', 'mixed']) {
  try {
    const pdf = await readFile('node_modules/.cache/ocr/' + name + '.pdf');
    const { pages } = await provider.extract(pdf);
    assert.equal(pages.length, name === 'mixed' ? 2 : 1);
    for (const page of pages) {
      assert.equal(page.method, name === 'scan' || page.pageNumber === 2 ? 'local_vision' : 'embedded_text');
      assert.deepEqual(page.extractedFields, {
        'Policy No':'000741', 'Net Premium':'12000', CGST:'1080', SGST:'1080', 'Total Payable':'14160',
      });
    }
    console.log(name, 'pass');
  } catch (error) {
    console.error(name, error.message);
    process.exitCode = 1;
  }
}
await assert.rejects(provider.extract(Buffer.from('%PDF-1.4 broken')));
console.log('corrupt PDF rejected');
