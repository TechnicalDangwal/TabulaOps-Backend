import { PrismaClient } from '@prisma/client';
import { env } from './env.js';
import { logger } from './logger.js';

const globalForPrisma = globalThis;

export const prisma =
  globalForPrisma.__prismaClient ||
  new PrismaClient({
    log:
      env.NODE_ENV === 'development'
        ? [
            { emit: 'event', level: 'error' },
            { emit: 'event', level: 'warn' },
          ]
        : [{ emit: 'event', level: 'error' }],
  });

if (env.NODE_ENV !== 'production') {
  globalForPrisma.__prismaClient = prisma;
}

prisma.$on?.('error', (e) => {
  logger.error({ prismaError: e }, 'Prisma client error');
});

prisma.$on?.('warn', (e) => {
  logger.warn({ prismaWarn: e }, 'Prisma client warning');
});

export async function connectDatabase() {
  await prisma.$connect();
  logger.info('Connected to PostgreSQL database');
}

export async function disconnectDatabase() {
  await prisma.$disconnect();
  logger.info('Disconnected from PostgreSQL database');
}
