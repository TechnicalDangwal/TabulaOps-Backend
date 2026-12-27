import swaggerJsdoc from 'swagger-jsdoc';
import { env } from './env.js';

const options = {
  definition: {
    openapi: '3.0.3',
    info: {
      title: 'TabulaOps Enterprise Data Management Platform API',
      version: '1.0.0',
      description:
        'Production REST API covering Authentication, Dynamic RBAC, Admin Analytics, Append-Only Audit Logs, Google Sheets/Excel/CSV Migration, Intelligent Cloudinary Storage, Dynamic JSONB Datasets, Data Sharing, and PDF OCR.',
    },
    servers: [
      {
        url: `${env.BACKEND_URL}/api/v1`,
        description: 'Primary API server',
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: 'access_token',
        },
      },
      schemas: {
        ApiResponse: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            message: { type: 'string' },
            data: { type: 'object', nullable: true },
            meta: { type: 'object', nullable: true },
          },
        },
        ApiError: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: false },
            message: { type: 'string' },
            code: { type: 'string' },
            errors: { type: 'array', items: { type: 'object' } },
          },
        },
      },
    },
    security: [{ bearerAuth: [] }],
    tags: [
      { name: 'Auth', description: 'Authentication, sessions, OAuth 2.0, password lifecycle' },
      { name: 'Users', description: 'User administration and temporary credential invitations' },
      { name: 'Roles', description: 'Dynamic RBAC role management' },
      { name: 'Permissions', description: 'Granular permissions and user overrides' },
      { name: 'Dashboard', description: 'Real-time database-backed analytics' },
      { name: 'Activity Logs', description: 'Append-only audit trail' },
      { name: 'Migrations', description: 'Google Sheets, Excel, and CSV data migration' },
      { name: 'Datasets', description: 'Dataset metadata, schema, and exports' },
      { name: 'Data Records', description: 'Dynamic JSONB records, revisions, and rollback' },
      { name: 'Data Sharing', description: 'Controlled dataset and record sharing' },
      { name: 'Files', description: 'Cloudinary-backed file assets and signed URLs' },
      { name: 'OCR', description: 'PDF document OCR extraction and review workflow' },
      { name: 'Settings', description: 'Platform settings and integration health' },
    ],
  },
  apis: ['./src/modules/**/*.routes.js', './src/routes/*.js'],
};

export const swaggerSpec = swaggerJsdoc(options);
