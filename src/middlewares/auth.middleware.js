import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { ForbiddenError, UnauthorizedError } from '../utils/errors.js';
import { SYSTEM_ROLE_CODES } from '../constants/permissions.js';

/**
 * Resolves effective RBAC permissions for a user from the database:
 * 1. Role permissions (union across all assigned roles)
 * 2. Active user-specific ALLOW overrides (not expired, global scope)
 * 3. Active user-specific DENY overrides (explicit DENY always wins!)
 */
export async function resolveUserAuthContext(userId) {
  const now = new Date();
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      fullName: true,
      avatarUrl: true,
      isActive: true,
      mustChangePassword: true,
      deletedAt: true,
      authProvider: true,
      userRoles: {
        include: {
          role: {
            include: {
              rolePermissions: {
                include: {
                  permission: { select: { code: true } },
                },
              },
            },
          },
        },
      },
      permissionOverrides: {
        where: {
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
        include: {
          permission: { select: { code: true } },
        },
      },
    },
  });

  if (!user || user.deletedAt || !user.isActive) {
    return null;
  }

  const roles = user.userRoles.map((ur) => ({
    id: ur.role.id,
    code: ur.role.code,
    name: ur.role.name,
  }));
  const roleCodes = roles.map((r) => r.code);
  const isSuperAdmin = roleCodes.includes(SYSTEM_ROLE_CODES.SUPER_ADMIN);

  const effectivePermissions = new Set();
  const deniedPermissions = new Set();
  const datasetScopedAllows = new Map();
  const datasetScopedDenies = new Map();

  for (const ur of user.userRoles) {
    for (const rp of ur.role.rolePermissions) {
      effectivePermissions.add(rp.permission.code);
    }
  }

  // Apply global overrides first (ALLOW then DENY so explicit DENY wins)
  for (const ov of user.permissionOverrides) {
    const code = ov.permission.code;
    if (ov.datasetId) {
      if (ov.effect === 'DENY') {
        if (!datasetScopedDenies.has(ov.datasetId)) datasetScopedDenies.set(ov.datasetId, new Set());
        datasetScopedDenies.get(ov.datasetId).add(code);
      } else {
        if (!datasetScopedAllows.has(ov.datasetId)) datasetScopedAllows.set(ov.datasetId, new Set());
        datasetScopedAllows.get(ov.datasetId).add(code);
      }
      continue;
    }

    if (ov.effect === 'ALLOW') {
      effectivePermissions.add(code);
    } else if (ov.effect === 'DENY') {
      deniedPermissions.add(code);
    }
  }

  // Explicit global DENY removes permission even if granted by a role or ALLOW override
  for (const code of deniedPermissions) {
    effectivePermissions.delete(code);
  }

  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    avatarUrl: user.avatarUrl,
    authProvider: user.authProvider,
    mustChangePassword: user.mustChangePassword,
    isSuperAdmin,
    roles,
    roleCodes,
    permissions: Array.from(effectivePermissions).sort(),
    permissionSet: effectivePermissions,
    deniedPermissionSet: deniedPermissions,
    datasetScopedAllows,
    datasetScopedDenies,
  };
}

function extractAccessToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.cookies?.access_token) {
    return req.cookies.access_token;
  }
  return null;
}

export function requireAuth({ allowMustChangePassword = false } = {}) {
  return async (req, _res, next) => {
    try {
      const token = extractAccessToken(req);
      if (!token) {
        return next(new UnauthorizedError('Authentication token missing', 'TOKEN_MISSING'));
      }

      let payload;
      try {
        payload = jwt.verify(token, env.JWT_ACCESS_SECRET);
      } catch (err) {
        if (err.name === 'TokenExpiredError') {
          return next(new UnauthorizedError('Access token expired', 'TOKEN_EXPIRED'));
        }
        return next(new UnauthorizedError('Invalid access token', 'TOKEN_INVALID'));
      }

      if (payload.type !== 'access' || !payload.sub) {
        return next(new UnauthorizedError('Invalid token type', 'TOKEN_INVALID'));
      }

      const authContext = await resolveUserAuthContext(payload.sub);
      if (!authContext) {
        return next(new UnauthorizedError('Account is inactive or no longer exists', 'ACCOUNT_INACTIVE'));
      }

      if (authContext.mustChangePassword && !allowMustChangePassword) {
        return next(
          new ForbiddenError('Password change is required before accessing this resource', 'PASSWORD_CHANGE_REQUIRED')
        );
      }

      req.user = authContext;
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

export function hasPermission(user, permissionCode, datasetId = null) {
  if (!user) return false;

  // Explicit DENY always wins (even check dataset-scoped denies)
  if (user.deniedPermissionSet?.has(permissionCode)) {
    return false;
  }
  if (datasetId && user.datasetScopedDenies?.get(datasetId)?.has(permissionCode)) {
    return false;
  }

  // Super Admin has full access unless explicitly denied above
  if (user.isSuperAdmin) {
    return true;
  }

  if (user.permissionSet?.has(permissionCode)) {
    return true;
  }

  if (datasetId && user.datasetScopedAllows?.get(datasetId)?.has(permissionCode)) {
    return true;
  }

  return false;
}

export function requirePermission(permissionCode) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new UnauthorizedError('Authentication required', 'UNAUTHORIZED'));
    }
    const datasetId = req.params.datasetId ?? (req.baseUrl.endsWith('/datasets') ? req.params.id : null);
    if (!hasPermission(req.user, permissionCode, datasetId)) {
      return next(new ForbiddenError(`Missing required permission: ${permissionCode}`, 'PERMISSION_DENIED'));
    }
    return next();
  };
}

export function requireAnyPermission(permissionCodes = []) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new UnauthorizedError('Authentication required', 'UNAUTHORIZED'));
    }
    const allowed = permissionCodes.some((code) => hasPermission(req.user, code));
    if (!allowed) {
      return next(
        new ForbiddenError(`Missing required permission (one of: ${permissionCodes.join(', ')})`, 'PERMISSION_DENIED')
      );
    }
    return next();
  };
}

export function requireRole(roleCode) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(new UnauthorizedError('Authentication required', 'UNAUTHORIZED'));
    }
    if (!req.user.roleCodes?.includes(roleCode)) {
      return next(new ForbiddenError(`Required role: ${roleCode}`, 'ROLE_DENIED'));
    }
    return next();
  };
}
