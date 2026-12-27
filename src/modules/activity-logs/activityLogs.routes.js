import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth, requirePermission } from '../../middlewares/auth.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { parsePagination } from '../../utils/pagination.js';
import { sendPaginated, sendSuccess } from '../../utils/response.js';
import { NotFoundError } from '../../utils/errors.js';
import { activityLogService } from './activityLogs.service.js';

const router = Router();

const listQuerySchema = z.object({
  page: z.string().optional(),
  limit: z.string().optional(),
  search: z.string().optional(),
  sortBy: z.string().optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
  actorUserId: z.string().uuid().optional(),
  module: z.string().max(64).optional(),
  action: z.string().max(128).optional(),
  resourceType: z.string().max(64).optional(),
  resourceId: z.string().max(128).optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
});

router.use(requireAuth());

router.get(
  '/',
  requirePermission(PERMISSIONS.ACTIVITY_LOGS_VIEW),
  validate({ query: listQuerySchema }),
  asyncHandler(async (req, res) => {
    const pagination = parsePagination(req.query);
    const { items, total } = await activityLogService.list(req.query, pagination);
    return sendPaginated(res, {
      message: 'Activity logs retrieved',
      items,
      page: pagination.page,
      limit: pagination.limit,
      total,
    });
  })
);

router.get(
  '/:id',
  requirePermission(PERMISSIONS.ACTIVITY_LOGS_VIEW),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(async (req, res) => {
    const log = await activityLogService.getById(req.params.id);
    if (!log) throw new NotFoundError('Activity log not found');
    return sendSuccess(res, { message: 'Activity log retrieved', data: log });
  })
);

export default router;
