import { BadRequestError } from '../../utils/errors.js';
import { formatNext } from '../datasets/sequence.js';
import { reconcile } from './premium.js';

import { meaning, matchColumn } from './columnMatch.js';

export function projectPolicy(columns,pages,overrides,saved = [],samples = {}) {
  const fields = new Map();
  const facts = new Map();
  for (const page of pages) {
    for (const [label,value] of Object.entries(page.correctedFields ?? page.extractedFields ?? {})) {
      if (label.startsWith('_') || value == null || value === '' || typeof value === 'object') continue;
      const fact = meaning(label);
      if (facts.has(fact) && String(facts.get(fact)) !== String(value)) {
        throw new BadRequestError('Conflicting ' + label + ' across pages. Resolve the evidence first.');
      }
      facts.set(fact,value);
      if (!fields.has(label)) fields.set(label,{label,value,pages:[]});
      fields.get(label).pages.push(page.pageNumber);
    }
  }
  const unresolved = [];
  let identity = null;
  const input = {};
  const row = {};
  const missing = [];
  const financial = {};
  for (const field of fields.values()) {
    const fact = meaning(field.label);
    if (['net premium','gross premium','cgst','sgst','utgst','igst','gst','totalgst'].includes(fact)) financial[fact] = field.value;
    const direct = Object.hasOwn(overrides,field.label);
    const match = matchColumn(field,columns,samples,saved);
    const id = direct ? overrides[field.label] : match.columnId;
    field.reason = direct ? 'Reviewer selection' : match.reason;
    if (!direct && !id) {
      field.suggestion = match.suggestion;
      unresolved.push(field.label);
    }
    field.columnId = id;
    if (!id) continue;
    const col = columns.find(c => c.id === id);
    if (!col || col.stats?.sequence) throw new BadRequestError('Choose a writable destination column.');
    if (Object.hasOwn(input,col.key) && String(input[col.key]) !== String(field.value)) throw new BadRequestError('Multiple values for ' + col.displayName);
    if (col.dataType === 'number' && !/^[+-]?[\d,]+(?:\.\d+)?$/.test(String(field.value).replace(/^(?:₹|INR)\s*/i,''))) {
      throw new BadRequestError('Expected a number for ' + col.displayName);
    }
    if (fact === 'policy number' || meaning(col.displayName) === 'policy number') {
      identity = {key:col.key,value:String(field.value).trim()};
    }
    input[col.key] = field.value;
  }
  for (const col of columns) {
    if (col.stats?.sequence) row[col.key] = formatNext(col.stats.sequence);
    else if (Object.hasOwn(input,col.key)) row[col.key] = input[col.key];
    else if (col.isRequired) missing.push(col.displayName);
  }
  return {identity,unresolved,fields:[...fields.values()], input, row, missing, premium:reconcile(financial)};
}
