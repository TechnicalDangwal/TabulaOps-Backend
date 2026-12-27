import { env } from '../../config/env.js';
import { sendCreated, sendSuccess } from '../../utils/response.js';
import { authService } from './auth.service.js';
import { clearAuthCookies, setAuthCookies } from './auth.validators.js';

export const authController = {
  async login(req, res) {
    const result = await authService.login(req.body, req);
    setAuthCookies(res, result);
    return sendSuccess(res, {
      message: 'Signed in successfully',
      data: {
        user: result.user,
        accessToken: result.accessToken,
      },
    });
  },

  async register(req, res) {
    const result = await authService.register(req.body, req);
    setAuthCookies(res, result);
    return sendCreated(res, {
      message: 'Account created successfully',
      data: {
        user: result.user,
        accessToken: result.accessToken,
      },
    });
  },

  async refresh(req, res) {
    const rawRefreshToken = req.cookies?.refresh_token || req.body?.refreshToken;
    const result = await authService.refresh(rawRefreshToken, req);
    setAuthCookies(res, result);
    return sendSuccess(res, {
      message: 'Session refreshed',
      data: {
        user: result.user,
        accessToken: result.accessToken,
      },
    });
  },

  async logout(req, res) {
    const rawRefreshToken = req.cookies?.refresh_token || req.body?.refreshToken;
    await authService.logout(rawRefreshToken, req);
    clearAuthCookies(res);
    return sendSuccess(res, { message: 'Signed out successfully' });
  },

  async me(req, res) {
    return sendSuccess(res, {
      message: 'Current user profile retrieved',
      data: authService.formatAuthPayload(req.user),
    });
  },

  async listSessions(req, res) {
    const sessions = await authService.listSessions(req.user.id);
    return sendSuccess(res, { message: 'Active sessions retrieved', data: sessions });
  },

  async revokeSession(req, res) {
    await authService.revokeSession(req.user.id, req.params.id, req);
    return sendSuccess(res, { message: 'Session revoked' });
  },

  async changePassword(req, res) {
    const result = await authService.changePassword(req.user.id, req.body, req);
    setAuthCookies(res, result);
    return sendSuccess(res, {
      message: 'Password updated successfully',
      data: {
        user: result.user,
        accessToken: result.accessToken,
      },
    });
  },

  async forgotPassword(req, res) {
    const result = await authService.forgotPassword(req.body.email, req);
    return sendSuccess(res, { message: result.message, data: result });
  },

  async resetPassword(req, res) {
    await authService.resetPassword(req.body, req);
    return sendSuccess(res, { message: 'Password reset successfully. You can now sign in.' });
  },

  async acceptInvitation(req, res) {
    const result = await authService.acceptInvitation(req.body, req);
    setAuthCookies(res, result);
    return sendSuccess(res, {
      message: 'Invitation accepted. Welcome to TabulaOps.',
      data: {
        user: result.user,
        accessToken: result.accessToken,
      },
    });
  },

  async googleStart(req, res) {
    const purpose = req.query.purpose === 'google_sheets' ? 'google_sheets' : 'login';
    const redirectTo = typeof req.query.redirectTo === 'string' && req.query.redirectTo.startsWith('/')
      ? req.query.redirectTo
      : purpose === 'google_sheets'
        ? '/migration'
        : '/dashboard';
    const result = await authService.buildGoogleAuthUrl({
      purpose,
      userId: req.user?.id || null,
      redirectTo,
    });
    return sendSuccess(res, { message: 'Google OAuth URL generated', data: result });
  },

  async googleCallback(req, res) {
    try {
      const result = await authService.handleGoogleCallback(req.query, req);
      if (result.purpose === 'login') {
        setAuthCookies(res, result);
      }
      const target = new URL(result.redirectTo, env.FRONTEND_URL);
      if (result.purpose === 'google_sheets') {
        target.searchParams.set('google', 'connected');
      } else {
        target.searchParams.set('oauth', 'success');
      }
      return res.redirect(target.toString());
    } catch (err) {
      const target = new URL('/login', env.FRONTEND_URL);
      target.searchParams.set('error', err.message || 'Google authentication failed');
      return res.redirect(target.toString());
    }
  },
};
