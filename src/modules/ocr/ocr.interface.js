/**
 * Replaceable OCR Provider interface.
 * Supports embedded PDF text extraction, Tesseract, Google Document AI, or custom providers.
 */
export class OcrProviderInterface {
  get name() {
    throw new Error('OcrProvider.name getter must be implemented');
  }

  /**
   * @param {Buffer} buffer PDF or image buffer
   * @param {object} options
   * @returns {Promise<{pageCount: number, pages: Array<{pageNumber: number, rawText: string, method: string, confidence: number|null, extractedFields: object, extractedTables: Array}>}>}
   */
  async extract(_buffer, _options = {}) {
    throw new Error('OcrProvider.extract() must be implemented');
  }
}

/**
 * Extracts structured key-value pairs and heuristic table rows from raw document text.
 */
export function extractStructuredFieldsFromText(rawText = '') {
  const fields = {};
  const lines = String(rawText)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  for (const line of lines) {
    // Key: Value pattern (common in invoices, forms, certificates)
    const kv = line.match(/^([A-Za-z][A-Za-z0-9 _/#-]{1,36})\s*[:=]\s*(.+)$/);
    if (kv) {
      const key = kv[1].trim();
      const val = kv[2].trim();
      if (val && !(key in fields)) {
        fields[key] = val;
      }
    }
  }

  // Extract common entities
  const emails = [...new Set(rawText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [])];
  if (emails.length) fields._detectedEmails = emails;

  const amounts = [...new Set(rawText.match(/(?:\$|USD|EUR|GBP|INR|₹|€|£)\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?/gi) || [])];
  if (amounts.length) fields._detectedAmounts = amounts;

  const dates = [...new Set(rawText.match(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b/g) || [])];
  if (dates.length) fields._detectedDates = dates;

  // Heuristic table extraction (lines separated by tabs or 2+ spaces with consistent column counts)
  const tableRows = [];
  for (const line of lines) {
    const cells = line.split(/\t|\s{2,}/).map((c) => c.trim()).filter(Boolean);
    if (cells.length >= 3) {
      tableRows.push(cells);
    }
  }

  const tables =
    tableRows.length >= 2
      ? [
          {
            headers: tableRows[0],
            rows: tableRows.slice(1).filter((r) => r.length === tableRows[0].length),
          },
        ].filter((t) => t.rows.length > 0)
      : [];

  return { fields, tables };
}
