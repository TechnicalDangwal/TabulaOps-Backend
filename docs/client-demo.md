# Three-minute internal rehearsal

Blocked for client presentation. This sequence follows existing controls. No signed-in browser run or Excel comparison has passed yet.

From TabulaOps-Backend on macOS with Swift and installed dependencies, generate fictional inputs and check the actual parser.

```sh
mkdir -p node_modules/.cache/ocr
swiftc -module-cache-path node_modules/.cache/ocr scripts/scan-page.swift -o node_modules/.bin/tabula-scan
swift -module-cache-path node_modules/.cache/ocr scripts/fictional-pdf.swift node_modules/.cache/ocr
node scripts/check-unified.js
node scripts/check-pdf.js
```

The unified check creates register.xlsx and checks the digital projection. The separate scan check currently fails. Use only an isolated local PostgreSQL database with schema and fictional users provisioned. Leave cloud and messaging credentials unset. Use the embedded provider, no Redis, and a reviewer with OCR_VIEW, OCR_UPLOAD, OCR_UPDATE and DATA_RECORD_CREATE, DATASET_VIEW, DATASET_UPDATE, migration and dataset export access. Start npm run dev in each repository in separate terminals. The frontend defaults to localhost port 5173. Do not proceed if the database target is uncertain.

- **0–45 seconds** — In Migration preview node_modules/.cache/ocr/register.xlsx. Confirm automatic numbering only on Internal Ref, starting at M-5001. Disable file uploads. Import into a private dataset. Check 5,000 rows. Search DEMO-741, then clear search.
- **45–110 seconds** — Choose Add via OCR and upload node_modules/.cache/ocr/digital.pdf. Select Review fields. Change Total Payable to 1416 and save reviewed fields. Expect rejection. Restore 14160 and save. Check 12000 plus CGST 1080 and SGST 1080. This demonstrates arithmetic only.
- **110–155 seconds** — Check the selected destination, mapped columns, M-5001 and 000741. Confirm the row and choose Approve and add one row. Check 5,001 rows and search Internal Ref for M-5001. Choose Excel and compare identifiers and amounts. Stop if values differ.
- **155–180 seconds** — Upload the identical file and check that the original opens. For a failed local scan use Retry original PDF after restoring the scanner. Do not present a failed scan as extracted.

Use another disposable account for a fresh rehearsal. Never present dataset approval as insurer confirmation.

## Unsent scope note

A fictional text-based schedule has been checked for field extraction and premium arithmetic. Human comparison with the original is required. Scanned documents, independent model verification, the complete register and export journey, and live data handling are outside the demonstrated scope. A pilot requires agreed document formats and accuracy thresholds, representative authorized samples, verified role boundaries, financial rule approval and recovery testing.
