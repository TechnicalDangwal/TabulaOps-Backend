import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../../middlewares/asyncHandler.js';
import { requireAuth } from '../../middlewares/auth.middleware.js';
import { authRateLimiter } from '../../middlewares/rateLimit.middleware.js';
import { validate } from '../../middlewares/validate.middleware.js';
import { authController } from './auth.controller.js';
import {
  acceptInvitationSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
} from './auth.validators.js';

const router = Router();

/**
 * @openapi
 * /auth/login:
 *   post:
 *     tags: [Auth]
 *     summary: Sign in with email and password
 *     security: []
 */
router.post('/login', authRateLimiter, validate({ body: loginSchema }), asyncHandler(authController.login));

router.post('/register', authRateLimiter, validate({ body: registerSchema }), asyncHandler(authController.register));
router.post('/refresh', authRateLimiter, asyncHandler(authController.refresh));
router.post('/logout', asyncHandler(authController.logout));

router.post(
  '/forgot-password',
  authRateLimiter,
  validate({ body: forgotPasswordSchema }),
  asyncHandler(authController.forgotPassword)
);
router.post(
  '/reset-password',
  authRateLimiter,
  validate({ body: resetPasswordSchema }),
  asyncHandler(authController.resetPassword)
);
router.post(
  '/accept-invitation',
  authRateLimiter,
  validate({ body: acceptInvitationSchema }),
  asyncHandler(authController.acceptInvitation)
);

router.get('/google', asyncHandler(authController.googleStart));
router.get('/google/connect', requireAuth(), asyncHandler((req, res) => {
  req.query.purpose = 'google_sheets';
  return authController.googleStart(req, res);
}));
router.get('/google/callback', asyncHandler(authController.googleCallback));

router.get('/me', requireAuth({ allowMustChangePassword: true }), asyncHandler(authController.me));
router.post(
  '/change-password',
  requireAuth({ allowMustChangePassword: true }),
  validate({ body: changePasswordSchema }),
  asyncHandler(authController.changePassword)
);
router.get('/sessions', requireAuth(), asyncHandler(authController.listSessions));
router.delete(
  '/sessions/:id',
  requireAuth(),
  validate({ params: z.object({ id: z.string().uuid() }) }),
  asyncHandler(authController.revokeSession)
);

export default router;
