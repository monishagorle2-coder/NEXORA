import type { NextFunction, Request, Response } from 'express';
import { AppError } from './errorHandler';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const WEBHOOK_EXEMPT_PATH = '/api/v1/webhooks/razorpay';
const NO_BEARER_EXEMPT_PATHS = new Set(['/api/v1/auth/login', '/api/v1/auth/register']);

function normalizeHttpOrigin(rawOrigin: string): string | null {
  try {
    const parsed = new URL(rawOrigin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    if (parsed.username || parsed.password || parsed.origin === 'null') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function parseStrictOriginHeader(rawHeader: string | string[]): string | null {
  if (typeof rawHeader !== 'string') {
    return null;
  }
  const trimmed = rawHeader.trim();
  if (!trimmed || trimmed !== rawHeader || trimmed.toLowerCase() === 'null') {
    return null;
  }
  const normalized = normalizeHttpOrigin(trimmed);
  if (!normalized || normalized !== trimmed) {
    return null;
  }
  return normalized;
}

function parseRefererOrigin(rawHeader: string | string[]): string | null {
  if (typeof rawHeader !== 'string') {
    return null;
  }
  const trimmed = rawHeader.trim();
  if (!trimmed) {
    return null;
  }
  return normalizeHttpOrigin(trimmed);
}

function isValidBearerAuthHeader(rawHeader: string | string[] | undefined): boolean {
  if (typeof rawHeader !== 'string') {
    return false;
  }
  const match = rawHeader.match(/^Bearer\s+(.+)$/i);
  return Boolean(match?.[1] && match[1].trim().length >= 16);
}

function hasAnyCookieHeader(req: Request): boolean {
  const cookieHeader = req.headers.cookie;
  return typeof cookieHeader === 'string' && cookieHeader.trim().length > 0;
}

function normalizePath(path: string): string {
  return path.replace(/\/+$/, '') || '/';
}

export interface CsrfProtectionOptions {
  allowedOrigins: string[];
}

/**
 * Enforces explicit Origin validation (with strict Referer fallback) on browser-facing
 * state-changing requests (`POST`, `PUT`, `PATCH`, `DELETE`).
 *
 * - Exempts `POST /api/v1/webhooks/razorpay` (authenticated via HMAC signature over raw body).
 * - Exempts cookie-free server-to-server `Bearer` requests without browser origin/fetch headers,
 *   except on `/auth/login` and `/auth/register`, and never when cookies are present.
 */
export function createCsrfProtectionMiddleware(options: CsrfProtectionOptions) {
  const allowedOrigins = new Set(
    options.allowedOrigins
      .map((origin) => normalizeHttpOrigin(origin))
      .filter((origin): origin is string => origin !== null)
  );

  return (req: Request, _res: Response, next: NextFunction): void => {
    const method = req.method.toUpperCase();
    if (!STATE_CHANGING_METHODS.has(method)) {
      next();
      return;
    }

    const path = normalizePath(req.path);
    if (method === 'POST' && path === WEBHOOK_EXEMPT_PATH) {
      next();
      return;
    }

    const secFetchSite = req.headers['sec-fetch-site'];
    if (
      typeof secFetchSite === 'string' &&
      secFetchSite.trim().toLowerCase() === 'cross-site'
    ) {
      next(new AppError(403, 'CSRF_ORIGIN_FORBIDDEN', 'Cross-site state-changing request rejected'));
      return;
    }

    if (req.headers.origin !== undefined) {
      const parsedOrigin = parseStrictOriginHeader(req.headers.origin);
      if (!parsedOrigin || !allowedOrigins.has(parsedOrigin)) {
        next(new AppError(403, 'CSRF_ORIGIN_FORBIDDEN', 'Untrusted or invalid request Origin'));
        return;
      }
      next();
      return;
    }

    if (req.headers.referer !== undefined) {
      const parsedRefererOrigin = parseRefererOrigin(req.headers.referer);
      if (!parsedRefererOrigin || !allowedOrigins.has(parsedRefererOrigin)) {
        next(new AppError(403, 'CSRF_ORIGIN_FORBIDDEN', 'Untrusted or invalid request Referer'));
        return;
      }
      next();
      return;
    }

    const canExemptBearer =
      !NO_BEARER_EXEMPT_PATHS.has(path) &&
      !hasAnyCookieHeader(req) &&
      secFetchSite === undefined &&
      isValidBearerAuthHeader(req.headers.authorization);

    if (canExemptBearer) {
      next();
      return;
    }

    next(
      new AppError(
        403,
        'CSRF_ORIGIN_REQUIRED',
        'Origin or Referer header is required for state-changing requests'
      )
    );
  };
}
