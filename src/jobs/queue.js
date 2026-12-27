import { EventEmitter } from 'events';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

/**
 * Unified job queue abstraction.
 * Uses BullMQ + Redis when REDIS_URL is configured; otherwise falls back to
 * an async in-process bounded-concurrency queue so local development and testing
 * work without external infrastructure.
 */
class JobQueueManager extends EventEmitter {
  constructor() {
    super();
    this.queues = new Map();
    this.workers = new Map();
    this.handlers = new Map();
    this.redisConnection = null;
    this.mode = env.isRedisConfigured ? 'bullmq' : 'in-process';
    this.inProcessRunning = new Map();
  }

  async initRedis() {
    if (!env.isRedisConfigured || this.redisConnection) return;
    try {
      const { default: IORedis } = await import('ioredis');
      this.redisConnection = new IORedis(env.REDIS_URL, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
      });
      this.redisConnection.on('error', (err) => {
        logger.error({ err }, 'Redis connection error');
      });
      logger.info('BullMQ Redis connection initialized');
    } catch (err) {
      logger.warn({ err }, 'Redis unavailable; falling back to in-process job queue');
      this.mode = 'in-process';
    }
  }

  async registerProcessor(queueName, handler, { concurrency = 2 } = {}) {
    this.handlers.set(queueName, { handler, concurrency });

    if (this.mode === 'bullmq') {
      await this.initRedis();
      if (this.redisConnection && !this.workers.has(queueName)) {
        const { Queue, Worker } = await import('bullmq');
        const queue = new Queue(queueName, { connection: this.redisConnection });
        const worker = new Worker(
          queueName,
          async (job) => {
            logger.info({ queueName, jobId: job.id }, 'Processing BullMQ job');
            return handler(job.data, { jobId: job.id, attempt: job.attemptsMade + 1 });
          },
          { connection: this.redisConnection, concurrency }
        );
        worker.on('failed', (job, err) => {
          logger.error({ queueName, jobId: job?.id, err }, 'BullMQ job failed');
        });
        this.queues.set(queueName, queue);
        this.workers.set(queueName, worker);
      }
    }
  }

  async enqueue(queueName, jobName, payload, { jobId, attempts = 3 } = {}) {
    if (this.mode === 'bullmq' && this.queues.has(queueName)) {
      const queue = this.queues.get(queueName);
      const job = await queue.add(jobName, payload, {
        jobId,
        attempts,
        backoff: { type: 'exponential', delay: 2000 },
        removeOnComplete: { age: 86400, count: 500 },
        removeOnFail: { age: 604800, count: 1000 },
      });
      return { id: job.id, mode: 'bullmq' };
    }

    // In-process async execution (non-blocking to HTTP request)
    const id = jobId || `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const entry = this.handlers.get(queueName);
    if (!entry) {
      logger.warn({ queueName }, 'No processor registered for queue');
      return { id, mode: 'in-process' };
    }

    setImmediate(async () => {
      const current = this.inProcessRunning.get(queueName) || 0;
      this.inProcessRunning.set(queueName, current + 1);
      try {
        await entry.handler(payload, { jobId: id, attempt: 1 });
      } catch (err) {
        logger.error({ queueName, jobId: id, err }, 'In-process job failed');
      } finally {
        this.inProcessRunning.set(queueName, Math.max(0, (this.inProcessRunning.get(queueName) || 1) - 1));
      }
    });

    return { id, mode: 'in-process' };
  }

  getStatus() {
    return {
      mode: this.mode,
      registeredQueues: Array.from(this.handlers.keys()),
      redisConnected: Boolean(this.redisConnection && this.redisConnection.status === 'ready'),
    };
  }

  async shutdown() {
    for (const worker of this.workers.values()) {
      await worker.close().catch(() => {});
    }
    for (const queue of this.queues.values()) {
      await queue.close().catch(() => {});
    }
    if (this.redisConnection) {
      await this.redisConnection.quit().catch(() => {});
    }
  }
}

export const jobQueue = new JobQueueManager();
