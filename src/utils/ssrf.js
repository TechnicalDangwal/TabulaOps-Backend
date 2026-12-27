import dns from 'dns/promises';
import net from 'net';
import { BadRequestError } from './errors.js';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, octet) => (acc << 8) + Number.parseInt(octet, 10), 0) >>> 0;
}

function isPrivateIpv4(ip) {
  const val = ipv4ToInt(ip);
  const ranges = [
    ['0.0.0.0', '0.255.255.255'],
    ['10.0.0.0', '10.255.255.255'],
    ['100.64.0.0', '100.127.255.255'],
    ['127.0.0.0', '127.255.255.255'],
    ['169.254.0.0', '169.254.255.255'], // link-local / cloud metadata
    ['172.16.0.0', '172.31.255.255'],
    ['192.0.0.0', '192.0.0.255'],
    ['192.168.0.0', '192.168.255.255'],
    ['198.18.0.0', '198.19.255.255'],
    ['224.0.0.0', '255.255.255.255'],
  ];
  return ranges.some(([start, end]) => val >= ipv4ToInt(start) && val <= ipv4ToInt(end));
}

function isPrivateIpv6(ip) {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // unique local
  if (normalized.startsWith('fe80:')) return true; // link-local
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    if (net.isIPv4(mapped)) return isPrivateIpv4(mapped);
  }
  return false;
}

export function isPrivateIpAddress(ip) {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) return isPrivateIpv6(ip);
  return true;
}

/**
 * Validates that an external URL uses HTTP/HTTPS, does not target internal/private IPs,
 * metadata endpoints, or credentials-embedded URLs.
 */
export async function validateSafeExternalUrl(rawUrl, { resolveDns = true } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl).trim());
  } catch {
    throw new BadRequestError('Invalid URL format', 'INVALID_URL');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new BadRequestError(`Blocked URL protocol: ${parsed.protocol}`, 'UNSAFE_URL_PROTOCOL');
  }

  if (parsed.username || parsed.password) {
    throw new BadRequestError('URLs with embedded credentials are not allowed', 'UNSAFE_URL_CREDENTIALS');
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new BadRequestError('Blocked internal hostname', 'SSRF_BLOCKED');
  }

  if (net.isIP(hostname) && isPrivateIpAddress(hostname)) {
    throw new BadRequestError('Blocked private or loopback IP address', 'SSRF_BLOCKED');
  }

  if (resolveDns && !net.isIP(hostname)) {
    let records;
    try {
      records = await dns.lookup(hostname, { all: true });
    } catch {
      throw new BadRequestError(`Unable to resolve hostname: ${hostname}`, 'DNS_RESOLUTION_FAILED');
    }
    if (!records || records.length === 0) {
      throw new BadRequestError(`Hostname resolved to no addresses: ${hostname}`, 'DNS_RESOLUTION_FAILED');
    }
    for (const record of records) {
      if (isPrivateIpAddress(record.address)) {
        throw new BadRequestError('URL resolves to a restricted internal IP address', 'SSRF_BLOCKED');
      }
    }
  }

  return parsed;
}

/**
 * Fetches an external resource safely with SSRF validation, manual redirect verification,
 * request timeout, and strict byte-size enforcement.
 */
export async function safeFetchBuffer(rawUrl, { timeoutMs = 15000, maxBytes = 25 * 1024 * 1024, maxRedirects = 3 } = {}) {
  let currentUrl = rawUrl;

  for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount++) {
    const parsedUrl = await validateSafeExternalUrl(currentUrl, { resolveDns: true });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response;
    try {
      response = await fetch(parsedUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'TabulaOps-Ingestion-Bot/1.0',
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) {
        throw new BadRequestError('Redirect response missing Location header', 'INVALID_REDIRECT');
      }
      currentUrl = new URL(location, parsedUrl).toString();
      continue;
    }

    if (!response.ok) {
      throw new BadRequestError(`Failed to download file (HTTP ${response.status})`, 'DOWNLOAD_FAILED');
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader) {
      const declaredSize = Number.parseInt(contentLengthHeader, 10);
      if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
        throw new BadRequestError(`Remote file exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB)`, 'FILE_TOO_LARGE');
      }
    }

    // Stream with hard byte cap
    const reader = response.body?.getReader();
    if (!reader) {
      throw new BadRequestError('Empty response stream from remote URL', 'DOWNLOAD_EMPTY');
    }

    const chunks = [];
    let totalBytes = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new BadRequestError(`Remote file exceeds maximum allowed size (${Math.round(maxBytes / (1024 * 1024))} MB)`, 'FILE_TOO_LARGE');
      }
      chunks.push(Buffer.from(value));
    }

    return {
      buffer: Buffer.concat(chunks),
      contentType: (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(),
      finalUrl: parsedUrl.toString(),
      size: totalBytes,
    };
  }

  throw new BadRequestError('Too many HTTP redirects while downloading file', 'TOO_MANY_REDIRECTS');
}
