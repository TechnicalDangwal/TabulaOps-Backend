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
