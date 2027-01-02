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
