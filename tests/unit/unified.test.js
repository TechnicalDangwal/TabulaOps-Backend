import { it, expect } from 'vitest';
import { suggest, formatNext, validateRule, protectNumbers } from '../../src/modules/datasets/sequence.js';
for (const [values, next] of [
  [['1','2','3'],'4'], [['099','100'],'101'], [['001','002'],'003'],
  [['100','105','110'],'115'], [['BRN/2026/001','BRN/2026/002'],'BRN/2026/003'],
  [['A001-X','A002-X'],'A003-X'], [['2026-27/0001','2026-27/0002'],'2026-27/0003'],
  [['9007199254740992','9007199254740993'],'9007199254740994'],
]) it('suggests '+next, () => expect(formatNext(suggest(values))).toBe(next));
it('rejects inconsistent sequences', () => {
  for (const input of [[],['A1'],['1','1'],['1','3','4'],['A1','B2'],['2','1'],['001','2']]) expect(suggest(input)).toBeNull();
});
it('does not reuse a number even if its row is archived', () => {
  expect(() => validateRule(suggest(['01','02']),['01','02','04'])).toThrow();
});
it('prevents changes to generated fields', () => {
  expect(() => protectNumbers([{key:'ref',stats:{sequence:suggest(['1','2'])}}],{ref:'2'},{ref:'3'})).toThrow();
});

import { projectPolicy } from '../../src/modules/ocr/projectPolicy.js';
const columns = ['Policy No.', 'Name','Vehicle R. No.', 'Net Amount','Total Amount','Serial'].map((displayName,i) =>
  ({id:'c'+i,key:'custom_'+i,displayName,dataType:'text'}));
columns[5].stats = {sequence:suggest(['M-4999','M-5000'])};
const fields = {'Policy Number':'000741','Insured Name':'Demo','Vehicle Registration':'ZZ','Net Premium':'12000','Gross Premium':'14160',CGST:'1080',SGST:'1080'};
const pages = [1,2].map(pageNumber => ({pageNumber, correctedFields:fields}));
it('maps repeated pages once to the imported keys and previews numbering', () => {
  const result = projectPolicy(columns,pages,{});
  expect(result.row).toEqual({custom_0:'000741',custom_1:'Demo',custom_2:'ZZ',custom_3:'12000',custom_4:'14160',custom_5:'M-5001'});
  expect(result.input.custom_5).toBeUndefined();
});
it('blocks conflicting pages', () => {
  expect(() => projectPolicy(columns,[...pages,{correctedFields:{'Policy Number':'000742'}}],{})).toThrow();
});
it('rejects assignment to a generated column', () => {
  expect(() => projectPolicy(columns,pages,{'Insured Name':'c5'})).toThrow();
});

import ExcelJS from 'exceljs';
import { parseExcelSheet, sheetValues } from '../../src/modules/migration/spreadsheetParser.js';
import { coerceCellValue } from '../../src/modules/migration/urlClassifier.js';
it('preserves row references after a merged title and a blank row in 5000 fictional rows', async () => {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet('Demo');
  sheet.mergeCells('A1:C1');
  sheet.getCell('A1').value = 'Demo register';
  sheet.addRow(['Ref','Policy No.','Grahak Naam']);
  sheet.addRow([]);
  for (let n=1;n<=5000;n++) sheet.addRow(['M-'+String(n).padStart(4,'0'),String(n).padStart(6,'0'),'Demo '+n]);
  const parsed = await parseExcelSheet(await wb.xlsx.writeBuffer());
  expect(parsed.headers).toEqual(['Ref','Policy No.','Grahak Naam']);
  expect(parsed.rows).toHaveLength(5000);
  expect(parsed.rowNumbers[0]).toBe(4);
  expect(parsed.rows[740][1]).toBe('000741');
  expect(formatNext(suggest(parsed.rows.map(r => r[0])))).toBe('M-5001');
},15000);
it('retains row numbers in Sheets values', () => {
  expect(sheetValues([['Title'],['Ref','Name'],[],['01','Demo']]).rowNumbers).toEqual([4]);
});
it('treats calendar dates as day first', () => {
  expect(coerceCellValue('10/02/2027','date')).toBe('2027-02-10');
});
it('uses owner-confirmed custom mappings without reusing a generated field', () => {
  const evidence = [{pageNumber:1,correctedFields:{'Custom ref':'000741'}}];
  const saved = [{label:'Custom ref',columnId:'c0'}];
  const result = projectPolicy(columns,evidence,{},saved);
  expect(result.identity).toEqual({key:'custom_0',value:'000741'});
  expect(projectPolicy(columns,evidence,{'Custom ref':''},saved).input).toEqual({});
  expect(projectPolicy(columns,evidence,{},[{label:'Custom ref',columnId:'c5'}]).input).toEqual({});
});

it('suggests a person-like username and requires a decision for an ambiguous handle', () => {
  const names = [{pageNumber:1,correctedFields:{Name:'Sana Demo'}}];
  const dest = [{id:'person',key:'custom',displayName:'User_Name',dataType:'text'}];
  const person = projectPolicy(dest,names,{},[],{custom:['Asha Demo','Nina Test','Rina Sample']});
  expect(person.row.custom).toBe('Sana Demo');
  const login = projectPolicy(dest,names,{},[],{custom:['asha_01','nina02']});
  expect(login.row.custom).toBeUndefined();
  expect(login.unresolved).toEqual(['Name']);
  expect(projectPolicy(dest,names,{Name:''}).unresolved).toEqual([]);
});
it('suggests arbitrary vehicle columns from consistent values without auto-approving', () => {
  const dest = [{id:'a',key:'client_7',displayName:'Client code X',dataType:'text'}];
  const evidence = [{pageNumber:1,correctedFields:{'Vehicle Registration':'HR02ZZ0041'}}];
  const p = projectPolicy(dest,evidence,{},[],{client_7:['DL01AA1234','MH12RR0088','RJ14BB1111']});
  expect(p.fields[0].suggestion).toBe('a');
  expect(p.unresolved).toEqual(['Vehicle Registration']);
});

it('requires a choice for two equivalent headers and preserves dataset-specific decisions', () => {
  const cols = [{id:'x',key:'one',displayName:'Grahak Naam'},{id:'y',key:'two',displayName:'Customer Name'}];
  const source = [{pageNumber:1,correctedFields:{'Insured Name':'Nila Demo'}}];
  expect(projectPolicy(cols,source,{}).unresolved).toEqual(['Insured Name']);
  expect(projectPolicy(cols,source,{},[{label:'Name',columnId:'y',header:'Customer Name'}]).input).toEqual({two:'Nila Demo'});
  expect(projectPolicy(cols,source,{},[{label:'Name',columnId:'y',header:'Old name'}]).unresolved).toHaveLength(1);
});
it('does not guess an amount basis from numbers alone', () => {
  const p = projectPolicy([{id:'x',key:'v',displayName:'Amount',dataType:'number'}],
    [{pageNumber:1,correctedFields:{'Total Payable':'14160'}}],{},[],{v:[11800,15150,8300]});
  expect(p.unresolved).toEqual(['Total Payable']);
  expect(p.input).toEqual({});
});
