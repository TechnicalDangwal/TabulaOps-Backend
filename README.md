# TabulaOps-Backend

Production-grade REST API for the **TabulaOps** Enterprise Data Management Platform.

## Features
- **Authentication & Sessions**: Email/password (bcrypt), Google OAuth 2.0 (CSRF state validated), JWT access + rotating HttpOnly refresh token families with reuse detection, account lockout, forced first-login password rotation.
- **Dynamic RBAC**: Database-backed custom roles, granular permissions, and per-user `ALLOW`/`DENY` overrides (explicit `DENY` always takes precedence).
- **Data Migration**: Excel (`.xlsx`), CSV, and Google Sheets imports with intelligent column/URL detection, batched inserts (`createManyAndReturn`), duplicate hashing, background queue (BullMQ/Redis or in-process fallback), and cancellation.
- **Cloud File Storage**: Provider abstraction with Cloudinary, SSRF-safe external URL downloader, magic-byte MIME verification, signed delivery URLs, and reference-safe deletion.
- **Dynamic Datasets & Sharing**: PostgreSQL `JSONB` records, optimistic concurrency control (`version`), atomic cell-level revisions, rollback, formula-injection-safe CSV/Excel/JSON export, and explicit sharing with expiration & revocation.
- **PDF OCR**: Replaceable provider architecture (`embedded` text extraction and `google_document_ai` adapter) with manual review and dataset approval.
- **Audit Logs & Analytics**: Append-only activity logs with automatic secret redaction and real-time dashboard metrics.

## Quick Start
```bash
cp .env.example .env
# Fill in DATABASE_URL, DIRECT_URL, JWT secrets (and optional Google/Cloudinary/Redis/OCR keys)
npm install
npm run prisma:generate
npm run prisma:push
npm run db:seed
npm run dev
```

- API server: `http://localhost:5000`
- OpenAPI / Swagger UI: `http://localhost:5000/api/docs`
- Health check: `http://localhost:5000/api/v1/health`

## Testing
```bash
npm test
```
