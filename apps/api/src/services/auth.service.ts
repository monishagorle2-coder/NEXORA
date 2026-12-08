import { randomUUID } from 'node:crypto';
import {
  runInTransaction,
  type RunInTransactionOptions,
  type TransactionClient,
} from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { hashSessionToken } from '../middleware/auth';
import {
  generateSessionToken,
  hashPassword,
  verifyDummyPassword,
  verifyPassword,
} from '../utils/password';
import { rethrowMappedDbError } from './dbErrors';

export const DEFAULT_SESSION_TTL_HOURS = 24 * 7;

const registerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(8).max(128),
  sessionTtlHours: z.number().int().min(1).max(24 * 30).default(DEFAULT_SESSION_TTL_HOURS),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(128),
  sessionTtlHours: z.number().int().min(1).max(24 * 30).default(DEFAULT_SESSION_TTL_HOURS),
});

export interface SafeUserView {
  id: string;
  name: string;
  email: string;
  role: 'CUSTOMER' | 'ADMIN';
  status: 'ACTIVE' | 'SUSPENDED' | 'DISABLED';
  emailVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthSessionResult {
  user: SafeUserView;
  sessionToken: string;
  expiresAt: Date;
}

interface UserDbRow {
  id: string;
  name: string;
  email: string;
  role: 'CUSTOMER' | 'ADMIN';
  status: 'ACTIVE' | 'SUSPENDED' | 'DISABLED';
  emailVerifiedAt: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

interface LoginUserDbRow extends UserDbRow {
  passwordHash: string;
}

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function toNullableIso(value: Date | string | null): string | null {
  if (!value) {
    return null;
  }
  return toIso(value);
}

function mapUserRow(row: UserDbRow): SafeUserView {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    status: row.status,
    emailVerifiedAt: toNullableIso(row.emailVerifiedAt),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

export async function registerUser(
  input: {
    name: string;
    email: string;
    password: string;
    sessionTtlHours?: number;
  },
  txOptions?: RunInTransactionOptions
): Promise<AuthSessionResult> {
  const parsed = registerSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(
      400,
      'INVALID_AUTH_INPUT',
      'Valid name (2-120 chars), email, and password (min 8 chars) are required'
    );
  }

  const passwordHash = await hashPassword(parsed.data.password);
  const sessionToken = generateSessionToken();
  const tokenHash = hashSessionToken(sessionToken);
  const userId = randomUUID();
  const sessionId = randomUUID();
  const expiresAt = new Date(Date.now() + parsed.data.sessionTtlHours * 3600 * 1000);

  try {
    const userRow = await runInTransaction(async (tx: TransactionClient) => {
      const rows = await tx.$queryRawUnsafe<UserDbRow[]>(
        `WITH inserted_user AS (
           INSERT INTO "User" (
             "id", "name", "email", "passwordHash", "role", "status", "createdAt", "updatedAt"
           )
           VALUES (
             $1::uuid, $2, $3, $4, 'CUSTOMER'::"UserRole", 'ACTIVE'::"UserStatus", NOW(), NOW()
           )
           ON CONFLICT ("email") DO NOTHING
           RETURNING
             "id"::text AS "id",
             "name",
             "email",
             "role"::text AS "role",
             "status"::text AS "status",
             "emailVerifiedAt",
             "createdAt",
             "updatedAt"
         ),
         inserted_session AS (
           INSERT INTO "Session" (
             "id", "userId", "tokenHash", "expiresAt", "lastUsedAt", "createdAt"
           )
           SELECT
             $5::uuid, u."id"::uuid, $6, $7::timestamptz, NOW(), NOW()
           FROM inserted_user u
         )
         SELECT * FROM inserted_user`,
        userId,
        parsed.data.name,
        parsed.data.email,
        passwordHash,
        sessionId,
        tokenHash,
        expiresAt
      );

      const created = rows[0];
      if (!created) {
        throw new AppError(409, 'EMAIL_ALREADY_EXISTS', 'An account with this email already exists');
      }
      return created;
    }, txOptions);

    return {
      user: mapUserRow(userRow),
      sessionToken,
      expiresAt,
    };
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function loginUser(
  input: {
    email: string;
    password: string;
    sessionTtlHours?: number;
  },
  txOptions?: RunInTransactionOptions
): Promise<AuthSessionResult> {
  const parsed = loginSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_AUTH_INPUT', 'Valid email and password are required');
  }

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const rows = await tx.$queryRawUnsafe<LoginUserDbRow[]>(
        `SELECT
           "id"::text AS "id",
           "name",
           "email",
           "passwordHash",
           "role"::text AS "role",
           "status"::text AS "status",
           "emailVerifiedAt",
           "createdAt",
           "updatedAt"
         FROM "User"
         WHERE "email" = $1
         LIMIT 1`,
        parsed.data.email
      );

      const userRow = rows[0];
      if (!userRow) {
        await verifyDummyPassword(parsed.data.password);
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      const validPassword = await verifyPassword(parsed.data.password, userRow.passwordHash);
      if (!validPassword) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }

      if (userRow.status !== 'ACTIVE') {
        throw new AppError(403, 'ACCOUNT_INACTIVE', 'User account is not active');
      }

      const sessionToken = generateSessionToken();
      const tokenHash = hashSessionToken(sessionToken);
      const sessionId = randomUUID();
      const expiresAt = new Date(Date.now() + parsed.data.sessionTtlHours * 3600 * 1000);

      await tx.$executeRawUnsafe(
        `INSERT INTO "Session" (
           "id", "userId", "tokenHash", "expiresAt", "lastUsedAt", "createdAt"
         )
         VALUES ($1::uuid, $2::uuid, $3, $4::timestamptz, NOW(), NOW())`,
        sessionId,
        userRow.id,
        tokenHash,
        expiresAt
      );

      return {
        user: mapUserRow(userRow),
        sessionToken,
        expiresAt,
      };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function logoutSession(
  rawSessionToken: string | null,
  txOptions?: RunInTransactionOptions
): Promise<void> {
  if (!rawSessionToken) {
    return;
  }

  const tokenHash = hashSessionToken(rawSessionToken);
  try {
    await runInTransaction(async (tx: TransactionClient) => {
      await tx.$executeRawUnsafe(
        `UPDATE "Session"
         SET "revokedAt" = NOW()
         WHERE "tokenHash" = $1
           AND "revokedAt" IS NULL`,
        tokenHash
      );
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function getCurrentUser(
  userId: string,
  txOptions?: RunInTransactionOptions
): Promise<SafeUserView> {
  const parsed = z.string().uuid().safeParse(userId);
  if (!parsed.success) {
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid user session');
  }

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const rows = await tx.$queryRawUnsafe<UserDbRow[]>(
        `SELECT
           "id"::text AS "id",
           "name",
           "email",
           "role"::text AS "role",
           "status"::text AS "status",
           "emailVerifiedAt",
           "createdAt",
           "updatedAt"
         FROM "User"
         WHERE "id" = $1::uuid
         LIMIT 1`,
        parsed.data
      );

      const user = rows[0];
      if (!user) {
        throw new AppError(404, 'USER_NOT_FOUND', 'User was not found');
      }
      if (user.status !== 'ACTIVE') {
        throw new AppError(403, 'ACCOUNT_INACTIVE', 'User account is not active');
      }

      return mapUserRow(user);
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}
