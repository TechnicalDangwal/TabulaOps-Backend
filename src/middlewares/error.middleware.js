import { logger } from '../config/logger.js';
import { env } from '../config/env.js';
import { AppError, NotFoundError } from '../utils/errors.js';
import { sendError } from '../utils/response.js';

export function notFoundHandler(req, _res, next) {
  next(new NotFoundError(`Route not found: ${req.method} ${req.originalUrl}`, 'ROUTE_NOT_FOUND'));
}

export function errorHandler(err, req, res, _next) {
  // Handle known operational errors
  if (err instanceof AppError) {
    if (err.statusCode >= 500) {
      logger.error({ err, requestId: req.id, path: req.originalUrl }, err.message);
    }
    return sendError(res, {
      message: err.message,
      code: err.code,
      statusCode: err.statusCode,
      errors: err.errors,
    });
  }

  // Handle Prisma initialization / unreachable DB / connection errors cleanly (never leak hostnames or Prisma details)
  const msg = String(err?.message || '');
  const isDbConnectivityError =
    err?.name === 'PrismaClientInitializationError' ||
    err?.name === 'PrismaClientUnknownRequestError' ||
    (typeof err?.code === 'string' && /^P10\d{2}$/.test(err.code)) ||
    /Can't reach database server|ConnectionReset|ECONNREFUSED|ETIMEDOUT|Timed out fetching a new connection/i.test(msg);

  if (isDbConnectivityError) {
    logger.error({ err, requestId: req.id, path: req.originalUrl }, 'Database connection unavailable');
    return sendError(res, {
      message: 'Service is temporarily unavailable while reconnecting. Please try again in a moment.',
      code: 'SERVICE_UNAVAILABLE',
      statusCode: 503,
    });
  }

  // Handle Prisma known request errors cleanly
  if (err?.code && typeof err.code === 'string' && err.code.startsWith('P')) {
    if (err.code === 'P2002') {
      const target = Array.isArray(err.meta?.target) ? err.meta.target.join(', ') : 'field';
      return sendError(res, {
        message: `A record with that ${target} already exists`,
        code: 'UNIQUE_CONSTRAINT_VIOLATION',
        statusCode: 409,
      });
    }
    if (err.code === 'P2025') {
      return sendError(res, {
        message: 'Requested record was not found',
        code: 'RECORD_NOT_FOUND',
        statusCode: 404,
      });
    }
    if (err.code === 'P2003') {
      return sendError(res, {
        message: 'Referenced record constraint violation',
        code: 'FOREIGN_KEY_VIOLATION',
        statusCode: 409,
      });
    }
  }

  // Handle Multer upload errors
  if (err?.name === 'MulterError') {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `File exceeds maximum allowed size (${env.CLOUDINARY_MAX_FILE_SIZE_MB} MB)`
        : err.message;
    return sendError(res, {
      message,
      code: 'UPLOAD_ERROR',
      statusCode: 400,
    });
  }

  // Handle malformed JSON body
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return sendError(res, {
      message: 'Malformed JSON payload',
      code: 'INVALID_JSON',
      statusCode: 400,
    });
  }

  // Unhandled internal error — never leak internals, hostnames, or Prisma traces to end users
  logger.error({ err, requestId: req.id, path: req.originalUrl, method: req.method }, 'Unhandled error');
  const leaksInternalDetails = /prisma|SELECT |INSERT |UPDATE |DELETE |neon\.tech|cloudinary|ECONN|ENOTFOUND/i.test(msg);
  return sendError(res, {
    message: env.isProduction || leaksInternalDetails
      ? 'Something went wrong on our side. Please try again in a moment.'
      : err.message || 'Something went wrong on our side. Please try again in a moment.',
    code: 'INTERNAL_ERROR',
    statusCode: 500,
  });
}
