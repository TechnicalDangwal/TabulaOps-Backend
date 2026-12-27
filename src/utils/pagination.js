export function parsePagination(query = {}, { defaultLimit = 20, maxLimit = 100 } = {}) {
  const rawPage = Number.parseInt(query.page, 10);
  const rawLimit = Number.parseInt(query.limit, 10);
  const page = Number.isFinite(rawPage) && rawPage > 0 ? rawPage : 1;
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, maxLimit) : defaultLimit;
  const skip = (page - 1) * limit;
  const sortOrder = String(query.sortOrder || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
  const sortBy = typeof query.sortBy === 'string' && query.sortBy.trim() ? query.sortBy.trim() : null;
  const search = typeof query.search === 'string' ? query.search.trim() : '';

  return { page, limit, skip, take: limit, sortOrder, sortBy, search };
}

export function buildOrderBy(sortBy, sortOrder, allowedFields = [], defaultOrder = { createdAt: 'desc' }) {
  if (sortBy && allowedFields.includes(sortBy)) {
    return { [sortBy]: sortOrder };
  }
  return defaultOrder;
}

export function safeColumnKey(originalHeader, existingKeys = new Set(), index = 0) {
  const base = String(originalHeader || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);

  let key = base || `column_${index + 1}`;
  if (/^\d/.test(key)) {
    key = `col_${key}`;
  }
  // Guard against prototype pollution keys
  if (['__proto__', 'constructor', 'prototype'].includes(key)) {
    key = `col_${key}`;
  }

  let candidate = key;
  let suffix = 2;
  while (existingKeys.has(candidate)) {
    candidate = `${key}_${suffix}`;
    suffix += 1;
  }
  existingKeys.add(candidate);
  return candidate;
}

export function neutralizeCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str = typeof value === 'object' ? JSON.stringify(value) : String(value);
  // Prevent CSV formula injection in spreadsheet tools
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return str;
}
