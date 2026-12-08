import { Router, type CookieOptions, type RequestHandler } from 'express';
import type { InteractiveTransactionRunner } from '@nexora/db';
import type { AppEnv } from '../config/env';
import {
  extractSessionToken,
  requireAuthContext,
  SESSION_COOKIE_NAME,
  type AuthenticatedRequest,
} from '../middleware/auth';
import {
  getCurrentUser,
  loginUser,
  logoutSession,
  registerUser,
} from '../services/auth.service';

export interface AuthRouterOptions {
  authenticate: RequestHandler;
  env: Pick<AppEnv, 'SESSION_TTL_HOURS' | 'cookieSameSite' | 'cookieSecure'>;
  txClient?: InteractiveTransactionRunner;
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const router = Router();
  const txOpts = options.txClient ? { client: options.txClient } : undefined;

  const baseCookieOptions: CookieOptions = {
    httpOnly: true,
    path: '/',
    sameSite: options.env.cookieSameSite,
    secure: options.env.cookieSecure,
  };

  router.post('/auth/register', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = await registerUser(
        {
          name: typeof body.name === 'string' ? body.name : '',
          email: typeof body.email === 'string' ? body.email : '',
          password: typeof body.password === 'string' ? body.password : '',
          sessionTtlHours: options.env.SESSION_TTL_HOURS,
        },
        txOpts
      );

      res.cookie(SESSION_COOKIE_NAME, result.sessionToken, {
        ...baseCookieOptions,
        expires: result.expiresAt,
        maxAge: options.env.SESSION_TTL_HOURS * 3600 * 1000,
      });

      res.status(201).json({ data: { user: result.user } });
    } catch (error) {
      next(error);
    }
  });

  router.post('/auth/login', async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const result = await loginUser(
        {
          email: typeof body.email === 'string' ? body.email : '',
          password: typeof body.password === 'string' ? body.password : '',
          sessionTtlHours: options.env.SESSION_TTL_HOURS,
        },
        txOpts
      );

      res.cookie(SESSION_COOKIE_NAME, result.sessionToken, {
        ...baseCookieOptions,
        expires: result.expiresAt,
        maxAge: options.env.SESSION_TTL_HOURS * 3600 * 1000,
      });

      res.status(200).json({ data: { user: result.user } });
    } catch (error) {
      next(error);
    }
  });

  router.post('/auth/logout', async (req, res, next) => {
    try {
      const rawToken = extractSessionToken(req);
      await logoutSession(rawToken, txOpts);
      res.clearCookie(SESSION_COOKIE_NAME, baseCookieOptions);
      res.status(200).json({ data: { loggedOut: true } });
    } catch (error) {
      next(error);
    }
  });

  router.get('/auth/me', options.authenticate, async (req: AuthenticatedRequest, res, next) => {
    try {
      const { userId } = requireAuthContext(req);
      const user = await getCurrentUser(userId, txOpts);
      res.status(200).json({ data: { user } });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
