import ExcelJS from 'exceljs';
import { parse as parseCsv } from 'csv-parse/sync';
import { BadRequestError } from '../../utils/errors.js';

function normalizeExcelCellValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if (value.hyperlink) return String(value.hyperlink);
    if (value.text) return String(value.text);
    if (Array.isArray(value.richText)) return value.richText.map((t) => t.text).join('');
    if (value.result !== undefined) return normalizeExcelCellValue(value.result);
    return JSON.stringify(value);
  }
  return value;
}

export async function inspectExcelWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw new BadRequestError('Unable to parse Excel workbook. Please upload a valid .xlsx file.', 'INVALID_EXCEL');
  }

  const sheets = workbook.worksheets.map((ws) => ({
    name: ws.name,
    rowCount: Math.max(0, ws.rowCount - 1),
    columnCount: ws.columnCount,
  }));

  if (sheets.length === 0) {
    throw new BadRequestError('The uploaded workbook contains no worksheets.', 'EMPTY_WORKBOOK');
  }

  return { workbook, sheets };
}

export async function parseExcelSheet(buffer, sheetName = null) {
  const { workbook, sheets } = await inspectExcelWorkbook(buffer);
  const worksheet = sheetName ? workbook.getWorksheet(sheetName) : workbook.worksheets[0];
  if (!worksheet) {
    throw new BadRequestError(`Worksheet "${sheetName}" not found`, 'WORKSHEET_NOT_FOUND');
  }

  const headers = [];
  const headerRow = worksheet.getRow(1);
  const colCount = Math.max(headerRow.cellCount, worksheet.columnCount);
  for (let c = 1; c <= colCount; c++) {
    const val = normalizeExcelCellValue(headerRow.getCell(c).value);
    headers.push(String(val || `Column ${c}`).trim());
  }

  const rows = [];
  for (let r = 2; r <= worksheet.rowCount; r++) {
    const row = worksheet.getRow(r);
    const values = [];
    let hasData = false;
    for (let c = 1; c <= headers.length; c++) {
      const val = normalizeExcelCellValue(row.getCell(c).value);
      if (val !== '' && val !== null && val !== undefined) hasData = true;
      values.push(val);
    }
    if (hasData) {
      rows.push(values);
    }
  }

  return {
    worksheetName: worksheet.name,
    sheets,
    headers,
    rows,
  };
}

export function parseCsvBuffer(buffer) {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, ''); // strip UTF-8 BOM
  let parsed;
  try {
    parsed = parseCsv(text, {
      skip_empty_lines: true,
      relax_column_count: true,
      trim: true,
    });
  } catch {
    throw new BadRequestError('Unable to parse CSV file. Verify encoding and delimiters.', 'INVALID_CSV');
  }

  if (!parsed || parsed.length === 0) {
    throw new BadRequestError('CSV file is empty.', 'EMPTY_CSV');
  }

  const headers = parsed[0].map((h, i) => String(h || `Column ${i + 1}`).trim());
  const rows = parsed.slice(1);

  return {
    worksheetName: 'Sheet1',
    sheets: [{ name: 'Sheet1', rowCount: rows.length, columnCount: headers.length }],
    headers,
    rows,
  };
}
