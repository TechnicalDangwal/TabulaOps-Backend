# Three-minute internal rehearsal

Blocked for client presentation. This sequence follows existing controls. No signed-in browser run or Excel comparison has passed yet.

From TabulaOps-Backend on macOS with Swift and installed dependencies, generate fictional inputs and check the actual parser.

```sh
mkdir -p node_modules/.cache/ocr
swiftc -module-cache-path node_modules/.cache/ocr scripts/scan-page.swift -o node_modules/.bin/tabula-scan
swift -module-cache-path node_modules/.cache/ocr scripts/fictional-pdf.swift node_modules/.cache/ocr
node scripts/check-pdf.js
```

The command fails if any supported sample fails. Use only an isolated local PostgreSQL database with schema and fictional users provisioned. Leave cloud and messaging credentials unset. Use the embedded provider, no Redis, and a reviewer with OCR_VIEW, OCR_UPLOAD, OCR_UPDATE and dataset view and export access. Start npm run dev in each repository in separate terminals. The frontend defaults to localhost port 5173. Do not proceed if the database target is uncertain.

- **0–45 seconds** — Sign in and open OCR Documents. Upload node_modules/.cache/ocr/digital.pdf. Compare the original PDF with the extracted policy number 000741.
- **45–110 seconds** — Select Review fields. Change Total Payable to 1416 and save reviewed fields. Expect rejection. Restore 14160 and save. Check 12000 plus CGST 1080 and SGST 1080. This demonstrates arithmetic only.
- **110–155 seconds** — Approve & Save to Dataset. Reload Datasets and open the resulting OCR dataset. Choose Excel. Check one row, the leading zeros and each printed amount. Stop if the values disagree.
- **155–180 seconds** — Upload the identical file and check that the original opens. For a failed local scan use Retry original PDF after restoring the scanner. Do not present a failed scan as extracted.

Use another disposable account for a fresh rehearsal. Never present dataset approval as insurer confirmation.

## Unsent scope note

A fictional text-based schedule has been checked for field extraction and premium arithmetic. Human comparison with the original is required. Scanned documents, independent model verification, the complete register and export journey, and live data handling are outside the demonstrated scope. A pilot requires agreed document formats and accuracy thresholds, representative authorized samples, verified role boundaries, financial rule approval and recovery testing.
