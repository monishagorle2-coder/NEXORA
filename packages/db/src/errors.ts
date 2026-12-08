/**
 * Matches standard PostgreSQL SQLSTATE classes (2-char class + 3-char subclass) while
 * excluding POSIX errno codes (`EPERM`, `EPIPE`, `EBUSY`, ...) and Prisma `P1xxx`-`P9xxx` codes.
 */
const POSTGRES_SQLSTATE_PATTERN =
  /^(?:0[0-9A-Z]|2[0-9A-Z]|3[489BDF]|4[024]|5[34578]|72|F0|HV|P0|XX)[0-9A-Z]{3}$/;
const PRISMA_ERROR_CODE_PATTERN = /^P[1-9]\d{3}$/;
const MAX_CAUSE_DEPTH = 10;

export const RETRYABLE_POSTGRES_SQLSTATES = ['40001', '40P01'] as const;
export type RetryablePostgresSqlState = (typeof RETRYABLE_POSTGRES_SQLSTATES)[number];

export const PRISMA_WRITE_CONFLICT_CODE = 'P2034';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asValidPostgresSqlState(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  if (!POSTGRES_SQLSTATE_PATTERN.test(value)) {
    return null;
  }
  return value;
}

function isPrismaErrorLike(node: Record<string, unknown>): boolean {
  if (typeof node.clientVersion === 'string') {
    return true;
  }
  if (typeof node.code === 'string' && PRISMA_ERROR_CODE_PATTERN.test(node.code)) {
    return true;
  }
  return isRecord(node.meta);
}

function extractSqlStateFromNode(node: Record<string, unknown>): string | null {
  if (isRecord(node.meta)) {
    const metaCandidates = [node.meta.code, node.meta.sqlState, node.meta.sqlstate];
    for (const candidate of metaCandidates) {
      const state = asValidPostgresSqlState(candidate);
      if (state) {
        return state;
      }
    }
  }

  const directCandidates = [node.sqlState, node.sqlstate, node.originalCode];
  for (const candidate of directCandidates) {
    const state = asValidPostgresSqlState(candidate);
    if (state) {
      return state;
    }
  }

  if (!isPrismaErrorLike(node)) {
    const driverCode = asValidPostgresSqlState(node.code);
    if (driverCode) {
      return driverCode;
    }
  }

  return null;
}

function extractSqlStateRecursive(error: unknown, visited: Set<unknown>, depth: number): string | null {
  let current: unknown = error;
  let currentDepth = depth;

  while (isRecord(current) && currentDepth < MAX_CAUSE_DEPTH && !visited.has(current)) {
    visited.add(current);

    const extracted = extractSqlStateFromNode(current);
    if (extracted) {
      return extracted;
    }

    if (isRecord(current.meta) && isRecord(current.meta.driverAdapterError)) {
      const adapterState = extractSqlStateRecursive(
        current.meta.driverAdapterError,
        visited,
        currentDepth + 1
      );
      if (adapterState) {
        return adapterState;
      }
    }

    current = current.cause;
    currentDepth += 1;
  }

  return null;
}

/**
 * Extracts a 5-character PostgreSQL SQLSTATE from structured error fields or nested causes.
 * Rejects OS errno codes (e.g. `EPERM`, `EPIPE`, `EBUSY`) and Prisma client codes (`P1xxx`-`P9xxx`),
 * and never parses free-form error message text.
 */
export function extractPostgresSqlState(error: unknown): string | null {
  return extractSqlStateRecursive(error, new Set<unknown>(), 0);
}

/**
 * Extracts a Prisma client error code (e.g. `P2034`, `P2028`, `P2002`) from structured fields.
 */
export function extractPrismaErrorCode(error: unknown): string | null {
  const visited = new Set<unknown>();
  let current: unknown = error;
  let depth = 0;

  while (isRecord(current) && depth < MAX_CAUSE_DEPTH && !visited.has(current)) {
    visited.add(current);
    if (typeof current.code === 'string' && PRISMA_ERROR_CODE_PATTERN.test(current.code)) {
      return current.code;
    }
    current = current.cause;
    depth += 1;
  }

  return null;
}

/**
 * Returns true only for transient concurrency failures (`40001`, `40P01`, or Prisma `P2034`).
 * Generic `P2028` transaction errors are NOT retried unless a nested retryable SQLSTATE is present.
 */
export function isRetryableTransactionError(error: unknown): boolean {
  const sqlState = extractPostgresSqlState(error);
  if (sqlState !== null) {
    return (RETRYABLE_POSTGRES_SQLSTATES as readonly string[]).includes(sqlState);
  }

  const prismaCode = extractPrismaErrorCode(error);
  return prismaCode === PRISMA_WRITE_CONFLICT_CODE;
}
