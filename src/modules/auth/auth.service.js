import { randomUUID } from 'crypto';
import { google } from 'googleapis';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { AUDIT_MODULES, SYSTEM_ROLE_CODES } from '../../constants/permissions.js';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  ServiceUnavailableError,
  UnauthorizedError,
} from '../../utils/errors.js';
import {
  generateSecureToken,
  hashPassword,
  sanitizeUser,
  sha256,
  verifyPassword,
} from '../../utils/crypto.js';
import { resolveUserAuthContext } from '../../middlewares/auth.middleware.js';
import { activityLogService } from '../activity-logs/activityLogs.service.js';
import {
  parseDurationToMs,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
} from './auth.validators.js';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

async function issueSessionTokens(userId, req, existingFamilyId = null) {
  const familyId = existingFamilyId || randomUUID();
  const jti = randomUUID();
  const accessToken = signAccessToken(userId);
  const refreshToken = signRefreshToken(userId, familyId, jti);
  const expiresAt = new Date(Date.now() + parseDurationToMs(env.JWT_REFRESH_EXPIRES_IN));

  const stored = await prisma.refreshToken.create({
    data: {
      userId,
      tokenHash: sha256(refreshToken),
      familyId,
      userAgent: String(req?.headers?.['user-agent'] || '').slice(0, 512) || null,
      ipAddress: req?.ip || null,
      expiresAt,
    },
  });

  return { accessToken, refreshToken, storedToken: stored };
}

function formatAuthPayload(userContext) {
  return {
    id: userContext.id,
    email: userContext.email,
    fullName: userContext.fullName,
    avatarUrl: userContext.avatarUrl,
    authProvider: userContext.authProvider,
    mustChangePassword: userContext.mustChangePassword,
    isSuperAdmin: userContext.isSuperAdmin,
    roles: userContext.roles,
    permissions: userContext.permissions,
  };
}

export const authService = {
  async login({ email, password }, req) {
    const user = await prisma.user.findUnique({ where: { email } });

    if (!user || user.deletedAt) {
      await activityLogService.logFromRequest(req, {
        actorUserId: null,
        action: 'LOGIN_FAILED',
        module: AUDIT_MODULES.AUTH,
        resourceType: 'User',
        metadata: { email, reason: 'user_not_found' },
      });
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    if (!user.isActive) {
      throw new ForbiddenError('Your account has been deactivated. Please contact an administrator.', 'ACCOUNT_DEACTIVATED');
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutesLeft = Math.ceil((user.lockedUntil.getTime() - Date.now()) / 60000);
      throw new ForbiddenError(
        `Account temporarily locked due to repeated failed attempts. Try again in ${minutesLeft} minute(s).`,
        'ACCOUNT_LOCKED'
      );
    }

    if (!user.passwordHash) {
      throw new UnauthorizedError(
        'This account uses Google Sign-In. Please continue with Google.',
        'OAUTH_ACCOUNT'
      );
    }

    const valid = await verifyPassword(password, user.passwordHash);
    if (!valid) {
      const attempts = user.failedLoginAttempts + 1;
      const shouldLock = attempts >= MAX_FAILED_ATTEMPTS;
      await prisma.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: shouldLock ? 0 : attempts,
          lockedUntil: shouldLock ? new Date(Date.now() + LOCKOUT_MS) : null,
        },
      });
      await activityLogService.logFromRequest(req, {
        actorUserId: user.id,
        action: 'LOGIN_FAILED',
        module: AUDIT_MODULES.AUTH,
        resourceType: 'User',
        resourceId: user.id,
        metadata: { reason: 'invalid_password', attempt: attempts, locked: shouldLock },
      });
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
        lastLoginIp: req?.ip || null,
      },
    });

    const { accessToken, refreshToken } = await issueSessionTokens(user.id, req);
    const context = await resolveUserAuthContext(user.id);

    await activityLogService.logFromRequest(req, {
      actorUserId: user.id,
      action: 'LOGIN_SUCCESS',
      module: AUDIT_MODULES.AUTH,
      resourceType: 'User',
      resourceId: user.id,
      metadata: { method: 'LOCAL' },
    });

    return {
      user: formatAuthPayload(context),
      accessToken,
      refreshToken,
    };
  },

  async register({ fullName, email, password }, req) {
    // Check dynamic setting (fallback to env)
    const setting = await prisma.systemSetting.findUnique({ where: { key: 'allow_self_registration' } });
    const isEnabled = setting?.value?.enabled ?? env.ALLOW_SELF_REGISTRATION;
    if (!isEnabled) {
      throw new ForbiddenError('Self-registration is disabled by the administrator.', 'REGISTRATION_DISABLED');
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      throw new ConflictError('An account with this email already exists', 'EMAIL_EXISTS');
    }

    const viewerRole = await prisma.role.findUnique({ where: { code: SYSTEM_ROLE_CODES.VIEWER } });
    const passwordHash = await hashPassword(password);

    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          email,
          fullName,
          passwordHash,
          authProvider: 'LOCAL',
          isActive: true,
          emailVerified: false,
          mustChangePassword: false,
        },
      });
      if (viewerRole) {
        await tx.userRole.create({
          data: { userId: created.id, roleId: viewerRole.id },
        });
      }
      return created;
    });

    const { accessToken, refreshToken } = await issueSessionTokens(user.id, req);
    const context = await resolveUserAuthContext(user.id);

    await activityLogService.logFromRequest(req, {
      actorUserId: user.id,
      action: 'USER_REGISTERED',
      module: AUDIT_MODULES.AUTH,
      resourceType: 'User',
      resourceId: user.id,
      afterValue: sanitizeUser(user),
    });

    return { user: formatAuthPayload(context), accessToken, refreshToken };
  },

  async refresh(rawRefreshToken, req) {
    if (!rawRefreshToken) {
      throw new UnauthorizedError('Refresh token missing', 'REFRESH_TOKEN_MISSING');
    }

    let decoded;
    try {
      decoded = verifyRefreshToken(rawRefreshToken);
    } catch {
      throw new UnauthorizedError('Invalid or expired refresh token', 'REFRESH_TOKEN_INVALID');
    }

    if (decoded.type !== 'refresh' || !decoded.sub || !decoded.fam) {
      throw new UnauthorizedError('Malformed refresh token', 'REFRESH_TOKEN_INVALID');
    }

    const tokenHash = sha256(rawRefreshToken);
    const stored = await prisma.refreshToken.findUnique({ where: { tokenHash } });

    if (!stored || stored.expiresAt < new Date()) {
      throw new UnauthorizedError('Refresh token expired or unrecognized', 'REFRESH_TOKEN_EXPIRED');
    }

    // Reuse detection: if an already-revoked refresh token is presented, revoke the entire family!
    if (stored.revokedAt) {
      await prisma.refreshToken.updateMany({
        where: { familyId: stored.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await activityLogService.logFromRequest(req, {
        actorUserId: stored.userId,
        action: 'REFRESH_TOKEN_REUSE_DETECTED',
        module: AUDIT_MODULES.AUTH,
        resourceType: 'RefreshToken',
        resourceId: stored.id,
        metadata: { familyId: stored.familyId },
      });
      throw new UnauthorizedError('Security alert: session revoked due to token reuse', 'TOKEN_REUSE');
    }

    const context = await resolveUserAuthContext(stored.userId);
    if (!context) {
      throw new UnauthorizedError('Account inactive or deleted', 'ACCOUNT_INACTIVE');
    }

    // Rotate refresh token
    const { accessToken, refreshToken, storedToken: nextStored } = await issueSessionTokens(
      stored.userId,
      req,
      stored.familyId
    );

    await prisma.refreshToken.update({
      where: { id: stored.id },
      data: {
        revokedAt: new Date(),
        replacedById: nextStored.id,
      },
    });

    return {
      user: formatAuthPayload(context),
      accessToken,
      refreshToken,
    };
  },

  async logout(rawRefreshToken, req) {
    if (rawRefreshToken) {
      const tokenHash = sha256(rawRefreshToken);
      await prisma.refreshToken.updateMany({
        where: { tokenHash, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    if (req.user?.id) {
      await activityLogService.logFromRequest(req, {
        actorUserId: req.user.id,
        action: 'LOGOUT',
        module: AUDIT_MODULES.AUTH,
        resourceType: 'User',
        resourceId: req.user.id,
      });
    }
  },

  async listSessions(userId) {
    return prisma.refreshToken.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        userAgent: true,
        ipAddress: true,
        createdAt: true,
        expiresAt: true,
      },
    });
  },

  async revokeSession(userId, sessionId, req) {
    const updated = await prisma.refreshToken.updateMany({
      where: { id: sessionId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (updated.count > 0) {
      await activityLogService.logFromRequest(req, {
        actorUserId: userId,
        action: 'SESSION_REVOKED',
        module: AUDIT_MODULES.AUTH,
        resourceType: 'RefreshToken',
        resourceId: sessionId,
      });
    }
    return updated.count > 0;
  },

  async changePassword(userId, { currentPassword, newPassword }, req) {
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || user.deletedAt) throw new UnauthorizedError('Account not found');

    if (user.passwordHash) {
      const matches = await verifyPassword(currentPassword, user.passwordHash);
      if (!matches) {
        throw new BadRequestError('Current password is incorrect', 'INVALID_CURRENT_PASSWORD');
      }
      const sameAsOld = await verifyPassword(newPassword, user.passwordHash);
      if (sameAsOld) {
        throw new BadRequestError('New password must be different from your current password', 'PASSWORD_REUSED');
      }
    }

    const newHash = await hashPassword(newPassword);
    await prisma.$transaction([
      prisma.user.update({
        where: { id: userId },
        data: {
          passwordHash: newHash,
          mustChangePassword: false,
          passwordChangedAt: new Date(),
        },
      }),
      // Revoke existing sessions on password change
      prisma.refreshToken.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    const { accessToken, refreshToken } = await issueSessionTokens(userId, req);
    const context = await resolveUserAuthContext(userId);

    await activityLogService.logFromRequest(req, {
      actorUserId: userId,
      action: 'PASSWORD_CHANGED',
      module: AUDIT_MODULES.AUTH,
      resourceType: 'User',
      resourceId: userId,
    });

    return { user: formatAuthPayload(context), accessToken, refreshToken };
  },

  async forgotPassword(email, req) {
    // Always return uniform success message to prevent user enumeration
    const user = await prisma.user.findUnique({ where: { email } });
    let devResetToken = undefined;

    if (user && !user.deletedAt && user.isActive) {
      const rawToken = generateSecureToken(32);
      await prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash: sha256(rawToken),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000), // 1 hour
        },
      });
      await activityLogService.logFromRequest(req, {
        actorUserId: user.id,
        action: 'PASSWORD_RESET_REQUESTED',
        module: AUDIT_MODULES.AUTH,
        resourceType: 'User',
        resourceId: user.id,
      });

      // Expose token ONLY in non-production when SMTP is not configured
      if (!env.isProduction) {
        devResetToken = rawToken;
      }
    }

    return {
      message: 'If an active account matches that email, password reset instructions have been issued.',
      ...(devResetToken ? { devResetToken, resetUrl: `${env.FRONTEND_URL}/reset-password?token=${devResetToken}` } : {}),
    };
  },

  async resetPassword({ token, newPassword }, req) {
    const tokenHash = sha256(token);
    const resetRecord = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });
    if (!resetRecord || resetRecord.usedAt || resetRecord.expiresAt < new Date()) {
      throw new BadRequestError('Reset token is invalid or has expired', 'INVALID_RESET_TOKEN');
    }

    const passwordHash = await hashPassword(newPassword);
    await prisma.$transaction([
      prisma.user.update({
        where: { id: resetRecord.userId },
        data: {
          passwordHash,
          mustChangePassword: false,
          passwordChangedAt: new Date(),
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      }),
      prisma.passwordResetToken.update({
        where: { id: resetRecord.id },
        data: { usedAt: new Date() },
      }),
      prisma.refreshToken.updateMany({
        where: { userId: resetRecord.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    await activityLogService.logFromRequest(req, {
      actorUserId: resetRecord.userId,
      action: 'PASSWORD_RESET_COMPLETED',
      module: AUDIT_MODULES.AUTH,
      resourceType: 'User',
      resourceId: resetRecord.userId,
    });
  },

  async acceptInvitation({ token, password, fullName }, req) {
    const tokenHash = sha256(token);
    const invite = await prisma.invitation.findUnique({ where: { tokenHash } });
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt < new Date()) {
      throw new BadRequestError('Invitation token is invalid or has expired', 'INVALID_INVITATION');
    }

    const passwordHash = await hashPassword(password);
    const user = await prisma.$transaction(async (tx) => {
      let target = await tx.user.findUnique({ where: { email: invite.email } });
      if (target) {
        target = await tx.user.update({
          where: { id: target.id },
          data: {
            fullName: fullName || target.fullName,
            passwordHash,
            isActive: true,
            emailVerified: true,
            mustChangePassword: false,
            passwordChangedAt: new Date(),
          },
        });
      } else {
        target = await tx.user.create({
          data: {
            email: invite.email,
            fullName: fullName || invite.fullName,
            passwordHash,
            authProvider: 'LOCAL',
            isActive: true,
            emailVerified: true,
            mustChangePassword: false,
            createdById: invite.invitedById,
            passwordChangedAt: new Date(),
          },
        });
        if (invite.roleId) {
          await tx.userRole.create({
            data: { userId: target.id, roleId: invite.roleId, assignedBy: invite.invitedById },
          });
        }
      }

      if (Array.isArray(invite.datasetAccess) && invite.datasetAccess.length > 0) {
        for (const share of invite.datasetAccess) {
          if (!share?.datasetId) continue;
          await tx.datasetShare.create({
            data: {
              datasetId: share.datasetId,
              userId: target.id,
              accessLevel: share.accessLevel === 'WRITE' ? 'WRITE' : 'READ',
              grantedById: invite.invitedById,
            },
          });
        }
      }

      await tx.invitation.update({
        where: { id: invite.id },
        data: { acceptedAt: new Date(), acceptedById: target.id },
      });

      return target;
    });

    const { accessToken, refreshToken } = await issueSessionTokens(user.id, req);
    const context = await resolveUserAuthContext(user.id);

    await activityLogService.logFromRequest(req, {
      actorUserId: user.id,
      action: 'INVITATION_ACCEPTED',
      module: AUDIT_MODULES.AUTH,
      resourceType: 'Invitation',
      resourceId: invite.id,
    });

    return { user: formatAuthPayload(context), accessToken, refreshToken };
  },

  createGoogleOAuthClient() {
    if (!env.isGoogleConfigured) {
      throw new ServiceUnavailableError(
        'Google OAuth is not configured. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in backend/.env.',
        'GOOGLE_NOT_CONFIGURED'
      );
    }
    return new google.auth.OAuth2(
      env.GOOGLE_CLIENT_ID,
      env.GOOGLE_CLIENT_SECRET,
      env.GOOGLE_REDIRECT_URI
    );
  },

  async buildGoogleAuthUrl({ purpose = 'login', userId = null, redirectTo = '/dashboard' } = {}) {
    const client = this.createGoogleOAuthClient();
    const rawState = generateSecureToken(24);
    await prisma.oAuthState.create({
      data: {
        stateHash: sha256(rawState),
        purpose,
        userId,
        redirectTo,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    const scopes =
      purpose === 'google_sheets'
        ? [
            'openid',
            'email',
            'profile',
            'https://www.googleapis.com/auth/spreadsheets.readonly',
            'https://www.googleapis.com/auth/drive.readonly',
          ]
        : ['openid', 'email', 'profile'];

    const url = client.generateAuthUrl({
      access_type: 'offline',
      prompt: purpose === 'google_sheets' ? 'consent' : 'select_account',
      scope: scopes,
      state: rawState,
    });

    return { url, state: rawState };
  },

  async handleGoogleCallback({ code, state }, req) {
    if (!code || !state) {
      throw new BadRequestError('Missing OAuth code or state parameter', 'OAUTH_INVALID_CALLBACK');
    }

    const stateRecord = await prisma.oAuthState.findUnique({ where: { stateHash: sha256(state) } });
    if (!stateRecord || stateRecord.consumedAt || stateRecord.expiresAt < new Date()) {
      throw new BadRequestError('Invalid or expired OAuth state parameter', 'OAUTH_STATE_INVALID');
    }

    await prisma.oAuthState.update({
      where: { id: stateRecord.id },
      data: { consumedAt: new Date() },
    });

    const client = this.createGoogleOAuthClient();
    const { tokens } = await client.getToken(code);
    client.setCredentials(tokens);

    const oauth2 = google.oauth2({ version: 'v2', auth: client });
    const { data: profile } = await oauth2.userinfo.get();
    if (!profile?.email) {
      throw new BadRequestError('Google account did not provide an email address', 'OAUTH_EMAIL_MISSING');
    }

    const email = profile.email.toLowerCase();

    // Connecting Google Sheets/Drive for an already authenticated user
    if (stateRecord.purpose === 'google_sheets' && stateRecord.userId) {
      await prisma.user.update({
        where: { id: stateRecord.userId },
        data: {
          googleId: profile.id || undefined,
          googleAccessToken: tokens.access_token || undefined,
          googleRefreshToken: tokens.refresh_token || undefined,
          googleTokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : undefined,
        },
      });
      await activityLogService.logFromRequest(req, {
        actorUserId: stateRecord.userId,
        action: 'GOOGLE_SHEETS_CONNECTED',
        module: AUDIT_MODULES.AUTH,
        resourceType: 'User',
        resourceId: stateRecord.userId,
      });
      return { purpose: 'google_sheets', redirectTo: stateRecord.redirectTo || '/migration' };
    }

    // Standard Google login
    let user = await prisma.user.findUnique({ where: { email } });
    if (!user) {
      const setting = await prisma.systemSetting.findUnique({ where: { key: 'allow_self_registration' } });
      const isEnabled = setting?.value?.enabled ?? env.ALLOW_SELF_REGISTRATION;
      if (!isEnabled) {
        throw new ForbiddenError('No account exists for this Google email and self-registration is disabled.', 'REGISTRATION_DISABLED');
      }
      const viewerRole = await prisma.role.findUnique({ where: { code: SYSTEM_ROLE_CODES.VIEWER } });
      user = await prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            email,
            fullName: profile.name || email.split('@')[0],
            avatarUrl: profile.picture || null,
            authProvider: 'GOOGLE',
            googleId: profile.id,
            googleAccessToken: tokens.access_token || null,
            googleRefreshToken: tokens.refresh_token || null,
            googleTokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
            isActive: true,
            emailVerified: Boolean(profile.verified_email),
            mustChangePassword: false,
          },
        });
        if (viewerRole) {
          await tx.userRole.create({ data: { userId: created.id, roleId: viewerRole.id } });
        }
        return created;
      });
    } else {
      if (user.deletedAt || !user.isActive) {
        throw new ForbiddenError('Your account is inactive or disabled.', 'ACCOUNT_DEACTIVATED');
      }
      user = await prisma.user.update({
        where: { id: user.id },
        data: {
          googleId: profile.id || user.googleId,
          avatarUrl: user.avatarUrl || profile.picture || null,
          googleAccessToken: tokens.access_token || user.googleAccessToken,
          googleRefreshToken: tokens.refresh_token || user.googleRefreshToken,
          googleTokenExpiry: tokens.expiry_date ? new Date(tokens.expiry_date) : user.googleTokenExpiry,
          lastLoginAt: new Date(),
          lastLoginIp: req?.ip || null,
        },
      });
    }

    const { accessToken, refreshToken } = await issueSessionTokens(user.id, req);
    const context = await resolveUserAuthContext(user.id);

    await activityLogService.logFromRequest(req, {
      actorUserId: user.id,
      action: 'LOGIN_SUCCESS',
      module: AUDIT_MODULES.AUTH,
      resourceType: 'User',
      resourceId: user.id,
      metadata: { method: 'GOOGLE' },
    });

    return {
      purpose: 'login',
      redirectTo: stateRecord.redirectTo || '/dashboard',
      user: formatAuthPayload(context),
      accessToken,
      refreshToken,
    };
  },

  formatAuthPayload,
};
