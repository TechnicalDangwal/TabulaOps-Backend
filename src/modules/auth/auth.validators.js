import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { env } from '../../config/env.js';

export function signAccessToken(userId, extraClaims = {}) {
  return jwt.sign({ sub: userId, type: 'access', ...extraClaims }, env.JWT_ACCESS_SECRET, {
    expiresIn: env.JWT_ACCESS_EXPIRES_IN,
  });
}

export function signRefreshToken(userId, familyId, jti) {
  return jwt.sign({ sub: userId, type: 'refresh', fam: familyId, jti }, env.JWT_REFRESH_SECRET, {
    expiresIn: env.JWT_REFRESH_EXPIRES_IN,
  });
}

export function verifyRefreshToken(token) {
  return jwt.verify(token, env.JWT_REFRESH_SECRET);
}

export function parseDurationToMs(durationStr, fallbackMs = 7 * 24 * 60 * 60 * 1000) {
  const match = String(durationStr || '').match(/^(\d+)([smhd])$/);
  if (!match) return fallbackMs;
  const amount = Number.parseInt(match[1], 10);
  const unit = match[2];
  const multipliers = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
  return amount * (multipliers[unit] || 1000);
}

export function setAuthCookies(res, { accessToken, refreshToken }) {
  const base = {
    httpOnly: true,
    secure: env.COOKIE_SECURE || env.isProduction,
    sameSite: env.COOKIE_SAME_SITE,
    path: '/',
  };
  if (accessToken) {
    res.cookie('access_token', accessToken, {
      ...base,
      maxAge: parseDurationToMs(env.JWT_ACCESS_EXPIRES_IN, 15 * 60 * 1000),
    });
  }
  if (refreshToken) {
    res.cookie('refresh_token', refreshToken, {
      ...base,
      path: '/api/v1/auth',
      maxAge: parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN, 7 * 24 * 60 * 60 * 1000),
    });
  }
}

export function clearAuthCookies(res) {
  const base = {
    httpOnly: true,
    secure: env.COOKIE_SECURE || env.isProduction,
    sameSite: env.COOKIE_SAME_SITE,
  };
  res.clearCookie('access_token', { ...base, path: '/' });
  res.clearCookie('refresh_token', { ...base, path: '/api/v1/auth' });
}

export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters long')
  .max(128)
  .regex(/[A-Z]/, 'Password must include at least one uppercase letter')
  .regex(/[a-z]/, 'Password must include at least one lowercase letter')
  .regex(/[0-9]/, 'Password must include at least one digit')
  .regex(/[^A-Za-z0-9]/, 'Password must include at least one special character');

export const loginSchema = z.object({
  email: z.string().email().max(255).transform((s) => s.toLowerCase().trim()),
  password: z.string().min(1, 'Password is required').max(128),
});

export const registerSchema = z.object({
  fullName: z.string().min(2).max(120).trim(),
  email: z.string().email().max(255).transform((s) => s.toLowerCase().trim()),
  password: passwordSchema,
});

export const forgotPasswordSchema = z.object({
  email: z.string().email().max(255).transform((s) => s.toLowerCase().trim()),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(16).max(256),
  newPassword: passwordSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});

export const acceptInvitationSchema = z.object({
  token: z.string().min(16).max(256),
  password: passwordSchema,
  fullName: z.string().min(2).max(120).trim().optional(),
});
