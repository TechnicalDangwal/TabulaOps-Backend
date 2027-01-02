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
      assert.equal(page.method, name === 'scan' || page.pageNumber === 2 ? 'local_ml' : 'embedded_text');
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

import { projectPolicy } from '../src/modules/ocr/projectPolicy.js';
import { reconcile } from '../src/modules/ocr/premium.js';
async function scan(name) {
  const bytes = await readFile('node_modules/.cache/ocr/'+name+'.pdf');
  const {pages} = await provider.extract(bytes);
  assert.equal(pages[0].method,'local_ml');
  return pages[0];
}
const person = await scan('person');
assert.deepEqual(person.extractedFields,{'Insured Name':'RINA DEMO','Policy Number':'008352',
  'Net Premium':'15000',IGST:'2700','Total Payable':'17700'});
const alternate = await scan('alternate');
assert.deepEqual(alternate.extractedFields,{Name:'MAYA TEST','Policy No':'009873',
  'Net Premium':'5000',IGST:'900','Gross Premium':'5900'});
for (const [column,key] of [['Username','client_x'],['Grahak Naam','local_y'],['Customer Name','buyer']]) {
  const dest = [{id:'col',key,displayName:column,dataType:'text'}];
  const samples = {[key]:['Asha Demo','Rina Test','Demo Customer']};
  assert.equal(projectPolicy(dest,[person],{},[],samples).row[key],'RINA DEMO');
}
const wrong = await scan('wrong');
assert.throws(() => reconcile(wrong.extractedFields),/Printed total/);
await assert.rejects(scan('unknown'),/unavailable/);
console.log('Two name scans, three column layouts, amount mismatch and unknown-label rejection passed');
const reordered = await scan('reordered');
assert.deepEqual(reordered.extractedFields,{IGST:'1800',Name:'NEHA DEMO','Total Payable':'11800',
  'Policy No':'004926','Net Premium':'10000'});
console.log('Reordered synthetic schedule passed');
