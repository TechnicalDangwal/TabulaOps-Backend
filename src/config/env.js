import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const booleanString = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    return val.toLowerCase() === 'true' || val === '1';
  });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  FRONTEND_URL: z.string().url().default('http://localhost:5173'),
  BACKEND_URL: z.string().url().default('http://localhost:5000'),
  CORS_ORIGINS: z.string().default('http://localhost:5173'),

  DATABASE_URL: z.string().min(1).optional(),
  DIRECT_URL: z.string().min(1).optional(),

  JWT_ACCESS_SECRET: z.string().min(16).default('dev-access-secret-change-in-production-min32'),
  JWT_REFRESH_SECRET: z.string().min(16).default('dev-refresh-secret-change-in-production-min32'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),
  COOKIE_SECURE: booleanString.default(false),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  ALLOW_SELF_REGISTRATION: booleanString.default(false),

  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),
  GOOGLE_REDIRECT_URI: z.string().optional().default('http://localhost:5000/api/v1/auth/google/callback'),

  STORAGE_PROVIDER: z.enum(['cloudinary', 'local_mock']).default('cloudinary'),
  CLOUDINARY_CLOUD_NAME: z.string().optional().default(''),
  CLOUDINARY_API_KEY: z.string().optional().default(''),
  CLOUDINARY_API_SECRET: z.string().optional().default(''),
  CLOUDINARY_UPLOAD_FOLDER: z.string().default('enterprise-data-platform'),
  CLOUDINARY_MAX_FILE_SIZE_MB: z.coerce.number().int().positive().max(100).default(25),
  SIGNED_URL_TTL_SECONDS: z.coerce.number().int().positive().default(3600),

  OCR_PROVIDER: z.enum(['embedded', 'tesseract', 'google_document_ai']).default('embedded'),
  OCR_API_KEY: z.string().optional().default(''),
  GOOGLE_DOCUMENT_AI_PROJECT_ID: z.string().optional().default(''),
  GOOGLE_DOCUMENT_AI_LOCATION: z.string().optional().default('us'),
  GOOGLE_DOCUMENT_AI_PROCESSOR_ID: z.string().optional().default(''),

  REDIS_URL: z.string().optional().default(''),

  // Campaign Email (SMTP or HTTPS API: Brevo / Resend — HTTPS works on Render Free Tier!)
  BREVO_API_KEY: z.string().optional().default(''),
  RESEND_API_KEY: z.string().optional().default(''),
  SMTP_HOST: z.string().optional().default(''),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_SECURE: booleanString.default(false),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  SMTP_FROM: z.string().optional().default(''),

  WHATSAPP_PROVIDER: z.enum(['meta', 'twilio']).default('meta'),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional().default(''),
  WHATSAPP_ACCESS_TOKEN: z.string().optional().default(''),
  WHATSAPP_API_VERSION: z.string().default('v21.0'),
  TWILIO_ACCOUNT_SID: z.string().optional().default(''),
  TWILIO_AUTH_TOKEN: z.string().optional().default(''),
  TWILIO_WHATSAPP_FROM: z.string().optional().default(''),
  TWILIO_CONTENT_SID: z.string().optional().default(''),
  TWILIO_CONTENT_VARIABLES: z.string().optional().default(''),

  MIGRATION_BATCH_SIZE: z.coerce.number().int().positive().max(2000).default(250),
  MIGRATION_FILE_CONCURRENCY: z.coerce.number().int().positive().max(10).default(3),
  MAX_DOWNLOAD_SIZE_MB: z.coerce.number().int().positive().max(100).default(25),
  EXTERNAL_FETCH_TIMEOUT_MS: z.coerce.number().int().positive().max(60000).default(15000),

  RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(900000),
  RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(300),
  AUTH_RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().positive().default(20),
});

export function validateEnv(rawEnv = process.env) {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const formatted = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }

  const data = parsed.data;
  if (data.NODE_ENV === 'production') {
    if (!data.DATABASE_URL) {
      throw new Error('DATABASE_URL is required in production.');
    }
    if (
      data.JWT_ACCESS_SECRET.startsWith('dev-') ||
      data.JWT_REFRESH_SECRET.startsWith('dev-') ||
      data.JWT_ACCESS_SECRET.length < 32 ||
      data.JWT_REFRESH_SECRET.length < 32
    ) {
      throw new Error('Strong JWT secrets (>= 32 chars) are required in production.');
    }
  }

  return {
    ...data,
    corsOrigins: data.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),
    isProduction: data.NODE_ENV === 'production',
    isTest: data.NODE_ENV === 'test',
    isGoogleConfigured: Boolean(data.GOOGLE_CLIENT_ID && data.GOOGLE_CLIENT_SECRET),
    isCloudinaryConfigured: Boolean(
      data.CLOUDINARY_CLOUD_NAME && data.CLOUDINARY_API_KEY && data.CLOUDINARY_API_SECRET
    ),
    isRedisConfigured: Boolean(data.REDIS_URL),
    isEmailConfigured: Boolean(
      data.BREVO_API_KEY ||
        data.RESEND_API_KEY ||
        (data.SMTP_HOST && data.SMTP_USER && data.SMTP_PASS)
    ),
    isWhatsAppConfigured:
      data.WHATSAPP_PROVIDER === 'twilio'
        ? Boolean(data.TWILIO_ACCOUNT_SID && data.TWILIO_AUTH_TOKEN && data.TWILIO_WHATSAPP_FROM)
        : Boolean(data.WHATSAPP_PHONE_NUMBER_ID && data.WHATSAPP_ACCESS_TOKEN),
    maxFileSizeBytes: data.CLOUDINARY_MAX_FILE_SIZE_MB * 1024 * 1024,
    maxDownloadSizeBytes: data.MAX_DOWNLOAD_SIZE_MB * 1024 * 1024,
  };
}

export const env = validateEnv();
