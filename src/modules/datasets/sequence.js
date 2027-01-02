import { BadRequestError, ConflictError, NotFoundError } from '../../utils/errors.js';
import { computeRowHash } from '../../utils/crypto.js';

export function formatNext(rule) {
  return rule.prefix + rule.next.padStart(rule.width, '0') + rule.suffix;
}

// Infer only a consistent, increasing final digit group. Never enable on inference.
export function suggest(values) {
  const parts = values.filter(v => v != null && v !== '').map(v => String(v).match(/^(.*?)(\d+)(\D*)$/u));
  if (parts.length < 2 || parts.some(p => !p || p[2].length > 40)) return null;
  const [,prefix,digits,suffix] = parts[0];
  const width = digits.startsWith('0') ? digits.length : 1;
  const step = BigInt(parts[1][2]) - BigInt(digits);
  if (step <= 0n) return null;
  let next = BigInt(digits);
  for (const [value] of parts) {
    if (value !== formatNext({prefix,suffix,width,next:String(next)})) return null;
    next += step;
  }
  return {prefix,suffix,width,next:String(next),step:String(step)};
}

export function validateRule(rule, values) {
  for (const value of values) {
    const text = String(value ?? '');
    if (!text.startsWith(rule.prefix) || !text.endsWith(rule.suffix)) continue;
    const digits = text.slice(rule.prefix.length, text.length - rule.suffix.length);
    if (/^\d+$/.test(digits) && (digits.length > 100 || BigInt(digits) >= BigInt(rule.next))) {
      throw new ConflictError('Start above all existing and archived numbers for this format.');
    }
  }
}

export function protectNumbers(columns, before, after) {
  for (const col of columns) {
    if (col.stats?.sequence && before[col.key] !== after[col.key]) {
      throw new BadRequestError(col.displayName + ' is assigned automatically.');
    }
  }
}

// All writers take the same PostgreSQL row lock before reading the counters.
export async function lockDataset(tx, id) {
  const locked = await tx.$queryRaw`SELECT id FROM datasets WHERE id = ${id} AND deleted_at IS NULL FOR UPDATE`;
  if (!locked.length) throw new NotFoundError('Dataset unavailable');
  const dataset = await tx.dataset.findUnique({
    where:{id}, include:{columns:{orderBy:{orderIndex:'asc'}},
      migrations:{where:{status:{in:['QUEUED','PROCESSING']}},select:{id:true}}},
  });
  if (dataset.migrations.length) throw new ConflictError('Wait for the import to finish.');
  return dataset;
}

export async function appendRecord(tx, dataset, input, rawData, userId, metadata) {
  const datasetId = dataset.id;
  const data = {...input};
  for (const col of dataset.columns) {
    const rule = col.stats?.sequence;
    if (rule) {
      if (data[col.key] != null && data[col.key] !== '') throw new BadRequestError('Leave automatic numbers blank.');
      data[col.key] = formatNext(rule);
      const sequence = {...rule, next:String(BigInt(rule.next) + BigInt(rule.step))};
      await tx.datasetColumn.update({where:{id:col.id},data:{stats:{...col.stats,sequence}}});
    }
    if (col.isRequired && !String(data[col.key] ?? '').trim()) throw new BadRequestError('Missing ' + col.displayName);
  }
  const last = await tx.datasetRecord.aggregate({where:{datasetId},_max:{sourceRowNumber:true}});
  const created = await tx.datasetRecord.create({data:{
    datasetId, sourceRowNumber:(last._max.sourceRowNumber ?? 0)+1, data, rawData,
    rowHash:computeRowHash(data), createdById:userId, updatedById:userId,
  }});
  await tx.dataset.update({where:{id:datasetId},data:{rowCount:{increment:1}}});
  await tx.recordRevision.create({data:{
    datasetId, recordId:created.id, newValue:data, operationType:'CREATE',
    versionBefore:0, versionAfter:1, modifiedById:userId, metadata,
  }});
  return created;
}
