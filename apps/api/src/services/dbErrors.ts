import { extractPostgresSqlState, extractPrismaErrorCode } from '@nexora/db';
import { AppError } from '../middleware/errorHandler';

/**
 * Translates structured PostgreSQL SQLSTATEs and Prisma client error codes into HTTP-safe AppErrors.
 * Always invoke OUTSIDE `runInTransaction()` retries so transient conflicts (`40001`, `40P01`, `P2034`)
 * can retry before being mapped on exhaustion.
 */
export function mapDbErrorToAppError(error: unknown): AppError | null {
  if (error instanceof AppError) {
    return error;
  }

  const sqlState = extractPostgresSqlState(error);
  const prismaCode = extractPrismaErrorCode(error);

  if (sqlState === '40001' || sqlState === '40P01' || prismaCode === 'P2034') {
    return new AppError(
      503,
      'TRANSIENT_CONFLICT_EXHAUSTED',
      'Database concurrency conflict persisted after retries'
    );
  }

  if (sqlState === '23505' || prismaCode === 'P2002') {
    return new AppError(409, 'RESOURCE_CONFLICT', 'Operation conflicts with an existing record');
  }

  if (sqlState === '23503' || prismaCode === 'P2003') {
    return new AppError(
      409,
      'FOREIGN_KEY_CONFLICT',
      'Referenced record is missing or cannot be modified'
    );
  }

  if (sqlState === '23514' || sqlState === '22P02' || sqlState === '22001') {
    return new AppError(
      422,
      'CONSTRAINT_VIOLATION',
      'Submitted values violate database integrity rules'
    );
  }

  if (sqlState === 'P0001') {
    return new AppError(
      409,
      'DATABASE_RULE_VIOLATION',
      'Operation rejected by database integrity trigger'
    );
  }

  if (prismaCode === 'P2028') {
    return new AppError(
      503,
      'TRANSACTION_UNAVAILABLE',
      'Database transaction could not be completed'
    );
  }

  return null;
}

/**
 * Maps known database/Prisma errors to `AppError`, or rethrows unrecognized errors unchanged.
 */
export function rethrowMappedDbError(error: unknown): never {
  const mapped = mapDbErrorToAppError(error);
  if (mapped) {
    throw mapped;
  }
  throw error;
}
