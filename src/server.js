import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { connectDatabase, disconnectDatabase } from './config/prisma.js';
import { jobQueue } from './jobs/queue.js';
import { registerMigrationProcessor } from './modules/migration/migration.service.js';
import { registerOcrProcessor } from './modules/ocr/ocr.service.js';
import { startCampaignScheduler, stopCampaignScheduler } from './modules/campaigns/campaign.service.js';

async function bootstrap() {
  if (env.DATABASE_URL) {
    try {
      await connectDatabase();
    } catch (err) {
      logger.warn({ err: err.message }, 'Database connection not yet available at startup; API will retry on query.');
    }
  } else {
    logger.warn('DATABASE_URL is not set. Configure backend/.env to connect to Neon PostgreSQL.');
  }

  await registerMigrationProcessor();
  await registerOcrProcessor();
  startCampaignScheduler(30000);

  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info(
      {
        port: env.PORT,
        env: env.NODE_ENV,
        docs: `${env.BACKEND_URL}/api/docs`,
        storage: env.STORAGE_PROVIDER,
        ocr: env.OCR_PROVIDER,
        queue: jobQueue.getStatus().mode,
      },
      'TabulaOps API server listening'
    );
  });

  const gracefulShutdown = async (signal) => {
    logger.info({ signal }, 'Graceful shutdown initiated');
    server.close(async () => {
      stopCampaignScheduler();
      await jobQueue.shutdown();
      await disconnectDatabase().catch(() => {});
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.fatal({ err }, 'Fatal error during server bootstrap');
  process.exit(1);
});
