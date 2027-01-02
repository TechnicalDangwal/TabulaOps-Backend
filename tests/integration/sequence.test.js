import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { appendRecord, lockDataset, suggest } from '../../src/modules/datasets/sequence.js';

// Explicit opt-in only. Never inherit DATABASE_URL as the target of this test.
const url = process.env.TABULA_SEQUENCE_TEST_URL;
it.skipIf(!url)('serializes concurrent inserts and rolls back an aborted allocation after 5000 rows', async () => {
  const target = new URL(url);
  if (!['postgres:','postgresql:'].includes(target.protocol) ||
      !['127.0.0.1','localhost'].includes(target.hostname) ||
      target.pathname !== '/tabula_sequence_test' || target.search || target.hash) {
    throw new Error('Use a dedicated local tabula_sequence_test database without URL options.');
  }
  const db = new PrismaClient({datasourceUrl:url});
  const id = randomUUID();
  const userId = randomUUID();
  try {
    await db.user.create({data:{id:userId,email:userId+'@example.invalid',fullName:'Fictional Reviewer'}});
    const refs = Array.from({length:5000},(_,i) => 'M-'+String(i+1).padStart(4,'0'));
    await db.dataset.create({data:{
      id, name:'Demo '+id,ownerId:userId,rowCount:refs.length,columnCount:2,
      columns:{create:[
        {key:'ref',displayName:'Ref',originalName:'Ref',stats:{sequence:suggest(refs)}},
        {key:'name',displayName:'Name',originalName:'Name',orderIndex:1},
      ]},
    }});
    await db.datasetRecord.createMany({data:refs.map((ref,i) => ({
      datasetId:id,sourceRowNumber:i+2,data:{ref,name:'Demo '+i},
    }))});
    const insert = (source,abort=false) => db.$transaction(async tx => {
      const dataset = await lockDataset(tx,id);
      const row = await appendRecord(tx,dataset,{name:'Fictional '+source},{},userId,{source});
      if (abort) throw new Error('Abort allocation');
      return row;
    });
    await expect(insert('aborted',true)).rejects.toThrow('Abort allocation');
    expect((await insert('ocr')).data.ref).toBe('M-5001');
    expect(await db.datasetRecord.count({where:{datasetId:id}})).toBe(5001);
    const results = await Promise.all([insert('manual'),insert('ocr')]);
    expect(results.map(r => r.data.ref).sort()).toEqual(['M-5002','M-5003']);
    expect(await db.recordRevision.count({where:{datasetId:id}})).toBe(3);
    expect((await db.dataset.findUniqueOrThrow({where:{id}})).rowCount).toBe(5003);
  } finally {
    try {
      await db.dataset.deleteMany({where:{id,ownerId:userId}});
      await db.user.deleteMany({where:{id:userId,email:userId+'@example.invalid'}});
    } finally {
      await db.$disconnect();
    }
  }
},30000);
