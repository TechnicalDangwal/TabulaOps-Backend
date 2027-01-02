import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { hasPermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { AUDIT_MODULES, PERMISSIONS } from '../../constants/permissions.js';
import { ForbiddenError, ConflictError } from '../../utils/errors.js';
import { sendSuccess } from '../../utils/response.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import { assertDatasetAccess } from './datasetAccess.service.js';
import { lockDataset, suggest, validateRule } from './sequence.js';

export const sequenceRoutes = Router();
const params = z.object({id:z.string().uuid(), columnId:z.string().uuid()});
const rule = z.object({
  prefix:z.string().max(80), suffix:z.string().max(80), width:z.number().int().min(1).max(40),
  next:z.string().regex(/^(0|[1-9]\d{0,39})$/), step:z.string().regex(/^[1-9]\d{0,39}$/),
});
const path = '/:id/columns/:columnId/sequence';

async function authorize(req) {
  const {id,columnId} = req.params;
  if (![PERMISSIONS.DATASET_UPDATE,PERMISSIONS.DATASET_VIEW].every(p => hasPermission(req.user,p,id))) {
    throw new ForbiddenError('Dataset management permission required.');
  }
  const {dataset} = await assertDatasetAccess(req.user,id,'ADMIN',req);
  const col = dataset.columns.find(c => c.id === columnId);
  if (!col || !['text','number'].includes(col.dataType)) throw new ConflictError('Choose a text or number column.');
  return col;
}

async function values(db, col) {
  const rows = await db.$queryRaw`SELECT data ->> ${col.key} AS value FROM dataset_records
    WHERE dataset_id = ${col.datasetId} ORDER BY source_row_number, created_at, id`;
  return rows.map(r => r.value);
}

sequenceRoutes.get(path, validate({params}), asyncHandler(async (req,res) => {
  const col = await authorize(req);
  const proposal = col.stats?.sequence ?? suggest(await values(prisma,col));
  return sendSuccess(res,{data:{proposal,version:col.updatedAt}});
}));

sequenceRoutes.put(path, validate({params,body:z.object({version:z.string().datetime(),sequence:rule.nullable()})}),
  asyncHandler(async (req,res) => {
    const col = await authorize(req);
    const {version,sequence} = req.body;
    const updated = await prisma.$transaction(async tx => {
      const dataset = await lockDataset(tx,col.datasetId);
      const current = dataset.columns.find(c => c.id === col.id);
      if (!current || current.updatedAt.toISOString() !== version) throw new ConflictError('Column changed. Reload settings.');
      if (sequence) validateRule(sequence,await values(tx,current));
      return tx.datasetColumn.update({where:{id:col.id},data:{stats:{...current.stats,sequence}}});
    });
    await activityLogService.logFromRequest(req,{action:'COLUMN_SEQUENCE_UPDATED',module:AUDIT_MODULES.DATASETS,
      resourceType:'DatasetColumn',resourceId:col.id,beforeValue:col.stats?.sequence ?? null,afterValue:sequence});
    return sendSuccess(res,{data:updated});
  }));
