// Header and value evidence are kept separate. Samples never leave the server.
export const normalize = label => String(label).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu,'');
const groups = [
  ['policy number','policy no','policy id','beema number','पॉलिसी नंबर','policy ref'],
  ['insured name','name','insured','customer name','grahak naam','grahak ka naam','ग्राहक नाम','client name','policyholder name','insured person','customer full name'],
  ['vehicle registration','vehicle r no','registration no','gadi number','गाड़ी नंबर','vehicle number','regn no','vehicle reg no'],
  ['net premium','net amount','premium before tax','premium excluding gst'],
  ['gross premium','total amount','total payable','premium including gst'],
  ['expiry date','exp date','khatam tarikh','valid till','end date','policy expiry'],
  ['phone','mobile number','phone no','mobile','contact no','मोबाइल नंबर'],
  ['email','email address','email id'],
  ['start date','valid from','policy start','inception date'],
  ['insurer','insurance company','underwriter'],
  ['agent name','agent','intermediary name'],
  ['gst','gst amount','total gst'],
];
const dictionary = new Map(groups.flatMap(g => g.map(n => [normalize(n),g[0]])));
export const meaning = label => dictionary.get(normalize(label)) ?? normalize(label);

function shape(value) {
  const s = String(value).trim();
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s)) return 'email';
  if (/^[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{4}$/i.test(s.replace(/[- ]/g,''))) return 'vehicle';
  if (/^(?:\+?91[- ]?)?[6-9]\d{9}$/.test(s)) return 'phone';
  if (/^\d{1,4}[-/]\d{1,2}[-/]\d{1,4}(?:T.*)?$/.test(s)) return 'date';
  if (/^[\p{L}\p{M}.'-]+(?:\s+[\p{L}\p{M}.'-]+)+$/u.test(s)) return 'person';
  if (/^[+-]?[₹\d,. ]+$/.test(s)) return 'amount';
  return 'other';
}

// Nearest labelled header using character trigrams, including spelling variations.
function grams(text) {
  const s = ' '+normalize(text)+' ';
  return new Set(Array.from({length:s.length-2},(_,i) => s.slice(i,i+3)));
}
function similarity(a,b) {
  const left = grams(a), right = grams(b);
  let common = 0;
  for (const token of left) if (right.has(token)) common++;
  return 2*common / Math.max(1,left.size+right.size);
}

export function matchColumn(field,columns,samples,saved) {
  const fact = meaning(field.label);
  const prior = saved.find(m => m.label === field.label) ??
    saved.find(m => meaning(m.label) === fact);
  const candidates = [];
  for (const col of columns) {
    if (col.stats?.sequence || col.isHidden) continue;
    const headers = [col.displayName,col.originalName].filter(Boolean);
    const values = (samples[col.key] ?? []).filter(v => v != null && v !== '');
    const pattern = shape(field.value);
    const consistent = values.length >= 3 && values.every(v => shape(v) === pattern);
    const exact = headers.some(h => meaning(h) === fact);
    const nameLike = fact === 'insured name' && headers.some(h => /^(user|userfull|member|account)name$/.test(normalize(h)));
    const incompatible = col.dataType && col.dataType !== 'text' &&
      !({number:['amount','phone'],date:['date'],email:['email']}[col.dataType] ?? []).includes(pattern);
    const known = prior?.columnId === col.id && (!prior.header || prior.header === col.displayName);
    if (known && !incompatible) return {columnId:col.id,reason:'Previously confirmed for this dataset'};
    const conflicts = headers.some(h => dictionary.has(normalize(h)) && meaning(h) !== fact);
    if (exact && !incompatible && !conflicts && !(fact === 'insured name' && values.some(v => /[\d@_]/.test(String(v))))) {
      candidates.push({id:col.id,score:100,reason:'Matching field label'});
    } else if (nameLike || exact) {
      candidates.push({id:col.id,score:consistent && pattern === 'person' && !incompatible && !conflicts ? 90 : 65,reason:'Check whether this column stores a person’s name or an account identifier'});
    } else if (!incompatible && !conflicts) {
      const labels = groups.find(g => g[0] === fact) ?? [field.label];
      const score = Math.max(0,...headers.flatMap(h => labels.map(l => similarity(l,h))));
      if (score >= .62) candidates.push({id:col.id,score:70,reason:'Similar header spelling'});
      else if (consistent && ['vehicle','email','phone','date','person'].includes(pattern)) {
        candidates.push({id:col.id,score:50,reason:'Similar existing values'});
      }
    }
  }
  candidates.sort((a,b) => b.score-a.score);
  const best = candidates[0];
  if (!best) return {columnId:'',reason:'No reliable match'};
  if (candidates[1]?.score === best.score) return {columnId:'',reason:'Several columns match'};
  if (best.score >= 90) return {columnId:best.id,reason:best.score === 90 ? 'Name-like values and header' : best.reason};
  return {columnId:'',suggestion:best.id,reason:best.reason};
}
