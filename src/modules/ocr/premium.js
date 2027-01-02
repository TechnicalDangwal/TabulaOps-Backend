import { BadRequestError } from '../../utils/errors.js';

function paise(input, label) {
  const text = String(input).trim().replace(/^(?:INR|Rs\.?|₹)\s*/i, '');
  if (text.length > 32 || !/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d{1,2})?$/.test(text)) {
    throw new BadRequestError('Check the printed amount for ' + label);
  }
  const [whole, fraction = ''] = text.replaceAll(',', '').split('.');
  return BigInt(whole + fraction.padEnd(2, '0'));
}

function amount(value) {
  const abs = value < 0n ? -value : value;
  return (value < 0n ? '-' : '') + (abs / 100n) + '.' + String(abs % 100n).padStart(2, '0');
}

// Only simple, itemized schedules. No implicit tax rate or adjustment.
export function reconcile(fields) {
  const values = {};
  for (const [label, value] of Object.entries(fields || {})) {
    const key = label.toLowerCase().replace(/[ _-]/g, '');
    if (!['netpremium','cgst','sgst','utgst','igst','gst','totalgst','totalpayable','grosspremium'].includes(key)) continue;
    const normalized = key === 'totalgst' ? 'gst' : key === 'grosspremium' ? 'totalpayable' : key;
    const parsed = paise(value, label);
    if (normalized in values && parsed !== values[normalized]) throw new BadRequestError('Conflicting ' + label);
    values[normalized] = parsed;
  }
  const { netpremium: net, cgst, sgst, utgst, igst, gst, totalpayable: printed } = values;
  if (net === undefined) return null;
  if (printed === undefined) throw new BadRequestError('Printed total missing. Check the schedule.');
  if (sgst !== undefined && utgst !== undefined) throw new BadRequestError('Check SGST and UTGST.');
  const state = sgst ?? utgst;
  if ((cgst === undefined) !== (state === undefined)) throw new BadRequestError('Incomplete split GST.');
  if (igst && (cgst || state)) throw new BadRequestError('Conflicting split tax and IGST.');
  const tax = cgst !== undefined || igst !== undefined ? (cgst ?? 0n) + (state ?? 0n) + (igst ?? 0n) : gst;
  if (tax === undefined || (gst !== undefined && tax !== gst)) throw new BadRequestError('Check missing or inconsistent GST.');
  if (net + tax !== printed) throw new BadRequestError(
    'Printed total ₹' + amount(printed) + ' differs from premium plus GST ₹' + amount(net + tax) + '. Check the source.'
  );
  return { net: amount(net), gst: amount(tax), gross: amount(printed) };
}

export function reviewPremium(original, correction) {
  const result = reconcile(correction);
  if (!result && Object.keys(original || {}).some(k => /^net[ _-]*premium$/i.test(k))) {
    throw new BadRequestError('Keep the net premium in the reviewed fields.');
  }
  return result;
}
