# InsureOS continuation in TabulaOps

Initial source inventory, 2 January 2027. Paths start at each repository's src directory. No browser or database workflow has been verified. Missing means no dedicated implementation identified in inspected modules or Prisma models. Full feature-by-feature runtime audit remains open.

| Scope | Current evidence | Status and gap | Next acceptance check |
|---|---|---|---|
| 06D upload | features/ocr/OcrPage.jsx → modules/ocr/ocr.routes.js OCR_UPLOAD → FileAsset, Document, OcrJob | Preview, partial. One file at a time. Local deduplication by owner and content, concurrent duplicate may hit unique constraint. | P0 test concurrent upload and interrupted enqueue on isolated PostgreSQL |
| 06D PDF | modules/ocr/ocr.providers.js EmbeddedPdfOcrProvider → ocr.interface.js | Working locally for one digital fixture only. Five expected fields matched. | P0 run unseen layouts and longer documents |
| 06D image and mixed | localScan.js → scripts/scan-page.swift | Blocked. One scan and one mixed document failed. No field accuracy estimate. | P0 rerun check-pdf on Vision-capable host |
| 06D1–4 | jobs/queue.js, ocr.service.js → OcrResult | Missing trained extractor, independent verifier, second reviewer and revision history. In-process queue lacks crash recovery. | P0 implement and evaluate with withheld layouts |
| Review | OcrPage → PATCH results and POST approve with OCR_UPDATE → DatasetRecord | Preview. Version checks tested in isolation. JSON correction, page rows, no policy aggregation. Generic dataset approval cannot establish policy verification. | P0 test concurrent edits, role denial, repeat approvals and worker restart |
| 06E and 11I | premium.js → reviewPremium, page detail, save and approval | Working locally for simple arithmetic only. Unrecognized labels, missing net, adjustments, split across pages, rule versioning and two-way calculator remain gaps. | P0 complete rule service before finance use |
| 06A/B, 11H | features/migration and datasets, modules/migration and datasets, DatasetDetailPage handleExport | Unverified. Generic imports and Excel endpoint wired. Linked workbook mapping, broker register and policy search missing. | P0 reopen approved dataset and parse Excel |
| Identity and 09 | modules/auth, permissions, roles and activity-logs, database/prisma/schema.prisma | Partial. Users and grants exist. No organization membership boundary identified. Local files require retention, recovery and access testing. | P0 isolate tenants before client use |
| 04–05 and 07 | features/authentication, dashboard, users, settings | Unverified generic UI. Separate founder app, operator grants, billing and tours missing. | P1 exercise onboarding per role |
| 06C/E/F/G | features/campaigns and modules/campaigns | Campaign implementation unverified. Cover-specific renewals, callback CRM, finance reconciliation, Ask and Support missing. | P1 implement with scoped records and local-only delivery |
| 08–12 | Express, Prisma, Redis or in-process jobs, Vitest | Blocked for integrated tests. Recovery, accessibility, scale, mobile, monitoring and release gates unverified. | Test isolated stack and restore before pilot |

## Unified dataset update

The original inventory above describes the starting point. The following supersedes its upload, mapping and approval entries.

- Preview — MigrationPage offers optional future numbering. Spreadsheet parsing now handles simple merged title rows. Existing datasets use Automatic numbering in DatasetDetailPage. The shared appendRecord path writes DatasetRecord and RecordRevision for manual and approved OCR input.
- Preview — OcrPage accepts batches of up to 20 documents with separate review. DestinationReview selects an existing authorized dataset, proposes a single row and binds confirmation to reviewed pages, mapping and generated values. Conflicting evidence and known policy-number matches block insertion. There is no endorsement or renewal resolution UI yet.
- Working locally — check-unified.js verified one synthetic XLSX and one digital PDF projection. No proof of Google access, database commit, export or concurrent operation. The readiness gates remain blocked.
