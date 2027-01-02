import { it, expect } from 'vitest';
import { reconcile } from '../../src/modules/ocr/premium.js';
const split = {'Net Premium':'12,000', CGST:'1080', SGST:'1080', IGST:'0','Total Payable':'₹14,160'};
it('keeps equal split components and zero IGST', () => {
  expect(reconcile(split)).toEqual({net:'12000.00', gst:'2160.00', gross:'14160.00'});
});
for (const change of [{'Total Payable':'1416'},{'Total Payable':'14160.01'},{CGST:null},{IGST:'100'}, {GST:'1080'}, {SGST:'9%'}]) {
  it('blocks '+JSON.stringify(change), () => expect(() => reconcile({...split,...change})).toThrow());
}
it('separates missing and zero', () => {
  expect(reconcile({'Net Premium':'100', GST:'0','Total Payable':'100'}).gst).toBe('0.00');
  expect(() => reconcile({'Net Premium':'100','Total Payable':'100'})).toThrow();
});
