import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, TransactionClient } from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';

export const DEFAULT_IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;
export const MAX_IDEMPOTENCY_TTL_SECONDS = 7 * 24 * 60 * 60;

const idempotencyAcquireSchema = z.object({
  userId: z.string().uuid(),
  scope: z.string().trim().min(1).max(120),
  key: z.string().trim().min(1).max(255),
  requestHash: z.string().regex(/^[0-9a-f]{64}$/),
  ttlSeconds: z.number().int().min(1).max(MAX_IDEMPOTENCY_TTL_SECONDS).default(DEFAULT_IDEMPOTENCY_TTL_SECONDS),
});

export interface AcquireIdempotencyInput {
  userId: string;
  scope: string;
  key: string;
  requestHash: string;
  ttlSeconds?: number;
  now: Date;
}

export type IdempotencyAcquisitionResult<TResponse> =
  | { kind: 'acquired'; recordId: string }
  | { kind: 'replay'; statusCode: number; response: TResponse };

interface InsertedKeyRow {
  id: string;
}

interface ExistingKeyRow {
  id: string;
  requestHash: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'FAILED';
  statusCode: number | null;
  response: unknown;
  expiresAt: Date;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const prop = (value as Record<string, unknown>)[key];
      if (prop !== undefined) {
        sorted[key] = canonicalizeValue(prop);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Produces a deterministic 64-character SHA-256 hex digest for request-payload comparison.
 */
export function computeRequestHash(payload: unknown): string {
  const canonicalJson = JSON.stringify(canonicalizeValue(payload));
  return createHash('sha256').update(canonicalJson).digest('hex');
}

/**
 * Acquires or replays an `IdempotencyKey` inside an active `READ COMMITTED` transaction.
 *
 * Concurrency & expiration behavior:
 * - Uses `INSERT ... ON CONFLICT ("userId", "scope", "key") DO NOTHING` inside `tx` so any concurrent
 *   transaction with the same tuple blocks on the unique index until the first transaction commits or rolls back.
 * - Leaves `lockedUntil` and `leaseToken` untouched (`NULL`).
 * - Compares `requestHash` before replaying or reusing an existing key.
 * - Never resets an unexpired key with a different `requestHash`.
 * - An expired key (`expiresAt <= now`) is eligible for in-place reset and re-execution ONLY when `requestHash`
 *   matches the stored `requestHash`; hash mismatches always fail with `422 IDEMPOTENCY_KEY_MISMATCH`.
 */
export async function acquireIdempotencyKeyInTx<TResponse = unknown>(
  tx: TransactionClient,
  input: AcquireIdempotencyInput
): Promise<IdempotencyAcquisitionResult<TResponse>> {
  const parsed = idempotencyAcquireSchema.safeParse({
    userId: input.userId,
    scope: input.scope,
    key: input.key,
    requestHash: input.requestHash,
    ttlSeconds: input.ttlSeconds,
  });

  if (!parsed.success) {
    throw new AppError(400, 'INVALID_IDEMPOTENCY_INPUT', 'Invalid idempotency key parameters');
  }

  const { userId, scope, key, requestHash, ttlSeconds } = parsed.data;
  const now = input.now;
  const expiresAt = new Date(now.getTime() + ttlSeconds * 1_000);
  const newId = randomUUID();

  const inserted = await tx.$queryRawUnsafe<InsertedKeyRow[]>(
    `INSERT INTO "IdempotencyKey" (
       "id", "userId", "scope", "key", "requestHash",
       "status", "expiresAt", "createdAt", "updatedAt"
     ) VALUES (
       $1::uuid, $2::uuid, $3, $4, $5,
       'IN_PROGRESS'::"IdempotencyStatus", $6::timestamptz, $7::timestamptz, $7::timestamptz
     )
     ON CONFLICT ("userId", "scope", "key") DO NOTHING
     RETURNING "id"::text AS "id"`,
    newId,
    userId,
    scope,
    key,
    requestHash,
    expiresAt,
    now
  );

  if (inserted.length === 1 && inserted[0]) {
    return { kind: 'acquired', recordId: inserted[0].id };
  }

  const existingRows = await tx.$queryRawUnsafe<ExistingKeyRow[]>(
    `SELECT
       "id"::text AS "id",
       "requestHash" AS "requestHash",
       "status"::text AS "status",
       "statusCode" AS "statusCode",
       "response" AS "response",
       "expiresAt" AS "expiresAt"
     FROM "IdempotencyKey"
     WHERE "userId" = $1::uuid AND "scope" = $2 AND "key" = $3
     FOR UPDATE`,
    userId,
    scope,
    key
  );

  const existing = existingRows[0];
  if (!existing) {
    throw new AppError(
      409,
      'IDEMPOTENCY_CONFLICT',
      'Idempotency record state changed concurrently; retry request'
    );
  }

  if (existing.requestHash !== requestHash) {
    throw new AppError(
      422,
      'IDEMPOTENCY_KEY_MISMATCH',
      'Idempotency key has already been used with a different request payload'
    );
  }

  const existingExpiresAt =
    existing.expiresAt instanceof Date ? existing.expiresAt : new Date(existing.expiresAt);
  const isExpired = existingExpiresAt.getTime() <= now.getTime();

  if (isExpired) {
    await tx.$executeRawUnsafe(
      `UPDATE "IdempotencyKey"
       SET "status" = 'IN_PROGRESS'::"IdempotencyStatus",
           "statusCode" = NULL,
           "response" = NULL,
           "expiresAt" = $2::timestamptz,
           "updatedAt" = $3::timestamptz
       WHERE "id" = $1::uuid`,
      existing.id,
      expiresAt,
      now
    );
    return { kind: 'acquired', recordId: existing.id };
  }

  if (existing.status === 'COMPLETED') {
    return {
      kind: 'replay',
      statusCode: existing.statusCode ?? 200,
      response: existing.response as TResponse,
    };
  }

  if (existing.status === 'IN_PROGRESS') {
    throw new AppError(
      409,
      'IDEMPOTENCY_IN_PROGRESS',
      'A request with this idempotency key is already in progress'
    );
  }

  throw new AppError(
    409,
    'IDEMPOTENCY_KEY_FAILED',
    'Previous attempt for this idempotency key did not succeed'
  );
}

/**
 * Persists the completed status code and JSON response inside the same transaction.
 */
export async function completeIdempotencyKeyInTx(
  tx: TransactionClient,
  input: {
    recordId: string;
    statusCode: number;
    response: Prisma.InputJsonValue | unknown;
    now: Date;
  }
): Promise<void> {
  if (!Number.isInteger(input.statusCode) || input.statusCode < 100 || input.statusCode > 599) {
    throw new AppError(400, 'INVALID_STATUS_CODE', 'Idempotency statusCode must be between 100 and 599');
  }

  await tx.$executeRawUnsafe(
    `UPDATE "IdempotencyKey"
     SET "status" = 'COMPLETED'::"IdempotencyStatus",
         "statusCode" = $2,
         "response" = $3::jsonb,
         "updatedAt" = $4::timestamptz
     WHERE "id" = $1::uuid`,
    input.recordId,
    input.statusCode,
    JSON.stringify(input.response),
    input.now
  );
}
