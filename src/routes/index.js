import { Router } from 'express';
import { prisma } from '../config/prisma.js';
import { jobQueue } from '../jobs/queue.js';
import { storageService } from '../modules/storage/storage.service.js';
import { sendSuccess } from '../utils/response.js';

import authRoutes from '../modules/auth/auth.routes.js';
import usersRoutes from '../modules/users/users.routes.js';
import rolesRoutes from '../modules/roles/roles.routes.js';
import permissionsRoutes from '../modules/permissions/permissions.routes.js';
import dashboardRoutes from '../modules/dashboard/dashboard.routes.js';
import activityLogsRoutes from '../modules/activity-logs/activityLogs.routes.js';
import migrationRoutes from '../modules/migration/migration.routes.js';
import datasetsRoutes from '../modules/datasets/datasets.routes.js';
import dataRecordsRoutes from '../modules/data-management/dataRecords.routes.js';
import fileManagementRoutes from '../modules/file-management/fileManagement.routes.js';
import dataSharingRoutes from '../modules/data-sharing/dataSharing.routes.js';
import ocrRoutes from '../modules/ocr/ocr.routes.js';
import campaignsRoutes from '../modules/campaigns/campaigns.routes.js';
import settingsRoutes from '../modules/settings/settings.routes.js';

const router = Router();

router.get('/health', async (_req, res) => {
  let dbStatus = 'disconnected';
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbStatus = 'connected';
  } catch {
    dbStatus = 'unreachable';
  }

  return sendSuccess(res, {
    message: 'TabulaOps API health check',
    data: {
      status: 'ok',
      timestamp: new Date().toISOString(),
      database: dbStatus,
      storage: storageService.getProviderStatus(),
      queue: jobQueue.getStatus(),
    },
  });
});

router.use('/auth', authRoutes);
router.use('/users', usersRoutes);
router.use('/roles', rolesRoutes);
router.use('/permissions', permissionsRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/activity-logs', activityLogsRoutes);
router.use('/migrations', migrationRoutes);
router.use('/datasets', datasetsRoutes);
router.use('/datasets/:datasetId/records', dataRecordsRoutes);
router.use('/files', fileManagementRoutes);
router.use('/documents', ocrRoutes);
router.use('/ocr', ocrRoutes);
router.use('/data-sharing', dataSharingRoutes);
router.use('/campaigns', campaignsRoutes);
router.use('/settings', settingsRoutes);

export default router;
