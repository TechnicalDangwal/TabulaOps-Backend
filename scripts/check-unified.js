import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ExcelJS from 'exceljs';
import { parseExcelSheet } from '../src/modules/migration/spreadsheetParser.js';
import { EmbeddedPdfOcrProvider } from '../src/modules/ocr/ocr.providers.js';
import { projectPolicy } from '../src/modules/ocr/projectPolicy.js';
import { suggest } from '../src/modules/datasets/sequence.js';
import { safeColumnKey } from '../src/utils/pagination.js';

const dir = 'node_modules/.cache/ocr/';
const wb = new ExcelJS.Workbook();
const ws = wb.addWorksheet('Motor demo');
ws.mergeCells('A1:F1');
ws.getCell('A1').value = 'Fictional insurance register';
ws.addRow(['Internal Ref','Policy No.','Net Amount','CGST','SGST','Total Amount']);
for (let n = 1; n <= 5000; n++) {
  ws.addRow(['M-'+String(n).padStart(4,'0'),'DEMO-'+n,10000,900,900,11800]);
}
await wb.xlsx.writeFile(dir+'register.xlsx');
const parsed = await parseExcelSheet(await readFile(dir+'register.xlsx'));
assert.equal(parsed.rows.length,5000);
const columns = parsed.headers.map((displayName,i) => ({
  id:String(i),displayName,key:safeColumnKey(displayName),dataType:i < 2 ? 'text' : 'number',
}));
columns[0].stats = {sequence:suggest(parsed.rows.map(r => r[0]))};
const {pages} = await new EmbeddedPdfOcrProvider().extract(await readFile(dir+'digital.pdf'));
const {row,premium} = projectPolicy(columns,pages,{});
assert.deepEqual(columns.map(c => row[c.key]),['M-5001','000741','12000','1080','1080','14160']);
assert.equal(premium.gst,'2160.00');
console.log('5000 XLSX inputs and one digital PDF projection passed. No database writes or approvals.');
