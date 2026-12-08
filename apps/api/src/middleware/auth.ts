import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { getPrismaClient, type PrismaClient } from '@nexora/db';
import { AppError } from './errorHandler';

export const SESSION_COOKIE_NAME = 'nexora_session';

export interface AuthenticatedContext {
  sessionId: string;
  userId: string;
  role: 'CUSTOMER' | 'ADMIN';
}

export interface AuthenticatedRequest extends Request {
  auth?: AuthenticatedContext;
  rawBody?: Buffer;
}

interface SessionLookupRow {
  sessionId: string;
  userId: string;
  role: 'CUSTOMER' | 'ADMIN';
  userStatus: 'ACTIVE' | 'SUSPENDED' | 'DISABLED';
  revokedAt: Date | string | null;
  expiresAt: Date | string;
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!cookieHeader) {
    return cookies;
  }

  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }

  return cookies;
}

export function extractSessionToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) {
      const token = match[1].trim();
      if (token.length >= 16) {
        return token;
      }
      return null;
    }
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[SESSION_COOKIE_NAME]?.trim();
  if (cookieToken && cookieToken.length >= 16) {
    return cookieToken;
  }

  return null;
}

export interface SessionAuthOptions {
  client?: Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;
}

/**
 * Authenticates requests exclusively via persistent `Session` records in PostgreSQL.
 * Never trusts client-supplied `x-user-id` headers or body user identifiers.
 */
export function createSessionAuthMiddleware(options: SessionAuthOptions = {}) {
  return async (
    req: AuthenticatedRequest,
    _res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const rawToken = extractSessionToken(req);
      if (!rawToken) {
        next(new AppError(401, 'UNAUTHORIZED', 'Authentication is required'));
        return;
      }

      const tokenHash = hashSessionToken(rawToken);
      const db = options.client ?? getPrismaClient();

      const rows = await db.$queryRawUnsafe<SessionLookupRow[]>(
        `SELECT
           s."id"::text AS "sessionId",
           s."userId"::text AS "userId",
           u."role"::text AS "role",
           u."status"::text AS "userStatus",
           s."revokedAt",
           s."expiresAt"
         FROM "Session" s
         JOIN "User" u ON u."id" = s."userId"
         WHERE s."tokenHash" = $1
         LIMIT 1`,
        tokenHash
      );

      const session = rows[0];
      if (!session || session.revokedAt !== null) {
        next(new AppError(401, 'SESSION_INVALID', 'Session is invalid or revoked'));
        return;
      }

      const expiresAt =
        session.expiresAt instanceof Date ? session.expiresAt : new Date(session.expiresAt);
      if (expiresAt.getTime() <= Date.now()) {
        next(new AppError(401, 'SESSION_EXPIRED', 'Session has expired'));
        return;
      }

      if (session.userStatus !== 'ACTIVE') {
        next(new AppError(403, 'ACCOUNT_INACTIVE', 'User account is not active'));
        return;
      }

      req.auth = {
        sessionId: session.sessionId,
        userId: session.userId,
        role: session.role,
      };

      // Best-effort lastUsedAt update; failure does not abort authenticated requests.
      void db
        .$executeRawUnsafe(
          `UPDATE "Session" SET "lastUsedAt" = NOW() WHERE "id" = $1::uuid`,
          session.sessionId
        )
        .catch(() => {});

      next();
    } catch (error) {
      next(error);
    }
  };
}

export function requireAuthContext(req: AuthenticatedRequest): AuthenticatedContext {
  if (!req.auth) {
    throw new AppError(401, 'UNAUTHORIZED', 'Authentication is required');
  }
  return req.auth;
}

export function requireRole(...allowedRoles: Array<'CUSTOMER' | 'ADMIN'>) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    if (!req.auth) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication is required'));
      return;
    }
    if (!allowedRoles.includes(req.auth.role)) {
      next(new AppError(403, 'FORBIDDEN', 'You do not have permission to perform this action'));
      return;
    }
    next();
  };
}
