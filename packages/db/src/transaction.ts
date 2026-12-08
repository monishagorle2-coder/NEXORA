import { Prisma } from '@prisma/client';
import { getPrismaClient } from './client';
import { isRetryableTransactionError } from './errors';

export type TransactionClient = Prisma.TransactionClient;

export interface InteractiveTransactionOptions {
  maxWait?: number;
  timeout?: number;
  isolationLevel?: Prisma.TransactionIsolationLevel;
}

export interface InteractiveTransactionRunner {
  $transaction<T>(
    fn: (tx: TransactionClient) => Promise<T>,
    options?: InteractiveTransactionOptions
  ): Promise<T>;
}

export interface TransactionRetryOptions {
  /** Number of retries after the initial attempt (0 to MAX_ALLOWED_TRANSACTION_RETRIES). */
  maxRetries?: number;
  /** Initial backoff delay in milliseconds before the first retry. */
  baseDelayMs?: number;
  /** Maximum backoff delay in milliseconds between retries. */
  maxDelayMs?: number;
  /** Optional sleep function for deterministic testing. */
  sleep?: (ms: number) => Promise<void>;
  /** Optional random source returning values in [0, 1) for deterministic jitter testing. */
  random?: () => number;
}

export interface RunInTransactionOptions {
  /** Defaults to the shared singleton PrismaClient from `getPrismaClient()`. */
  client?: InteractiveTransactionRunner;
  /** Defaults to PostgreSQL `READ COMMITTED` (`Prisma.TransactionIsolationLevel.ReadCommitted`). */
  isolationLevel?: Prisma.TransactionIsolationLevel;
  /** Maximum time in ms to wait for a transaction slot from the pool. Defaults to `10_000`. */
  maxWait?: number;
  /** Maximum interactive transaction duration in ms. Defaults to `20_000`. */
  timeout?: number;
  /** Bounded retry policy applied only to transient `40001`, `40P01`, and `P2034` failures. */
  retry?: TransactionRetryOptions;
}

export const DEFAULT_TRANSACTION_ISOLATION_LEVEL = Prisma.TransactionIsolationLevel.ReadCommitted;
export const DEFAULT_TRANSACTION_MAX_WAIT_MS = 10_000;
export const DEFAULT_TRANSACTION_TIMEOUT_MS = 20_000;
export const DEFAULT_TRANSACTION_MAX_RETRIES = 2;
export const MAX_ALLOWED_TRANSACTION_RETRIES = 5;
export const DEFAULT_RETRY_BASE_DELAY_MS = 25;
export const DEFAULT_RETRY_MAX_DELAY_MS = 250;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function assertNonNegativeInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer`);
  }
  return value;
}

function assertPositiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive integer`);
  }
  return value;
}

function clampUnitInterval(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

/**
 * Computes bounded equal-jitter exponential backoff in milliseconds, never exceeding `maxDelayMs`.
 */
export function computeRetryDelayMs(
  attemptIndex: number,
  baseDelayMs: number,
  maxDelayMs: number,
  random: () => number = Math.random
): number {
  if (baseDelayMs === 0 || maxDelayMs === 0) {
    return 0;
  }
  const cappedDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** attemptIndex);
  const halfDelay = Math.floor(cappedDelay / 2);
  const jitterSpan = cappedDelay - halfDelay;
  const jitter = Math.round(jitterSpan * clampUnitInterval(random()));
  return Math.min(maxDelayMs, halfDelay + jitter);
}

/**
 * Executes `fn` inside a Prisma interactive transaction with explicit `maxWait`, `timeout`,
 * `READ COMMITTED` default isolation, and bounded jittered retries for transient `40001` / `40P01` / `P2034` conflicts.
 *
 * SAFETY REQUIREMENT:
 * Callbacks MUST contain only retry-safe database operations. NEVER perform HTTP requests,
 * payment-provider calls (e.g. Razorpay), emails, or external side effects inside `fn`.
 * Each retry receives a brand-new scoped `TransactionClient`; never leak or reuse `tx` across attempts.
 */
export async function runInTransaction<T>(
  fn: (tx: TransactionClient) => Promise<T>,
  options: RunInTransactionOptions = {}
): Promise<T> {
  const client = options.client ?? getPrismaClient();
  const isolationLevel = options.isolationLevel ?? DEFAULT_TRANSACTION_ISOLATION_LEVEL;
  const maxWait = assertPositiveInteger(
    options.maxWait ?? DEFAULT_TRANSACTION_MAX_WAIT_MS,
    'maxWait'
  );
  const timeout = assertPositiveInteger(
    options.timeout ?? DEFAULT_TRANSACTION_TIMEOUT_MS,
    'timeout'
  );

  const retryOpts = options.retry ?? {};
  const maxRetries = assertNonNegativeInteger(
    retryOpts.maxRetries ?? DEFAULT_TRANSACTION_MAX_RETRIES,
    'retry.maxRetries'
  );
  if (maxRetries > MAX_ALLOWED_TRANSACTION_RETRIES) {
    throw new RangeError(
      `retry.maxRetries (${maxRetries}) exceeds MAX_ALLOWED_TRANSACTION_RETRIES (${MAX_ALLOWED_TRANSACTION_RETRIES})`
    );
  }

  const baseDelayMs = assertNonNegativeInteger(
    retryOpts.baseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS,
    'retry.baseDelayMs'
  );
  const maxDelayMs = assertNonNegativeInteger(
    retryOpts.maxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS,
    'retry.maxDelayMs'
  );
  const sleepFn = retryOpts.sleep ?? defaultSleep;
  const randomFn = retryOpts.random ?? Math.random;

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await client.$transaction((tx) => fn(tx), {
        maxWait,
        timeout,
        isolationLevel,
      });
    } catch (error) {
      if (attempt >= maxRetries || !isRetryableTransactionError(error)) {
        throw error;
      }

      const delayMs = computeRetryDelayMs(attempt, baseDelayMs, maxDelayMs, randomFn);
      if (delayMs > 0) {
        await sleepFn(delayMs);
      }
    }
  }
}
