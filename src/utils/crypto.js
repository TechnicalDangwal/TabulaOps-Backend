import crypto from 'crypto';
import bcrypt from 'bcryptjs';

const BCRYPT_ROUNDS = 12;

export async function hashPassword(plainPassword) {
  return bcrypt.hash(plainPassword, BCRYPT_ROUNDS);
}

export async function verifyPassword(plainPassword, hash) {
  if (!plainPassword || !hash) return false;
  return bcrypt.compare(plainPassword, hash);
}

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function generateSecureToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function generateTemporaryPassword(length = 16) {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '!@#$%^&*-_+=?';
  const all = upper + lower + digits + symbols;

  const pick = (chars) => chars[crypto.randomInt(0, chars.length)];
  const required = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  const remaining = Array.from({ length: Math.max(8, length) - required.length }, () => pick(all));
  const combined = [...required, ...remaining];

  // Fisher-Yates shuffle using crypto RNG
  for (let i = combined.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [combined[i], combined[j]] = [combined[j], combined[i]];
  }
  return combined.join('');
}

export function sanitizeUser(user) {
  if (!user) return null;
  const {
    passwordHash,
    googleAccessToken,
    googleRefreshToken,
    googleTokenExpiry,
    failedLoginAttempts,
    lockedUntil,
    ...safe
  } = user;
  return safe;
}

export function computeRowHash(recordData) {
  const normalized = JSON.stringify(recordData, Object.keys(recordData || {}).sort());
  return sha256(normalized);
}
