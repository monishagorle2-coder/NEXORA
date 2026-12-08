import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TRANSACTION_ISOLATION_LEVEL,
  DEFAULT_TRANSACTION_MAX_WAIT_MS,
  DEFAULT_TRANSACTION_TIMEOUT_MS,
  MAX_ALLOWED_TRANSACTION_RETRIES,
  Prisma,
  computeRetryDelayMs,
  extractPostgresSqlState,
  extractPrismaErrorCode,
  isRetryableTransactionError,
  runInTransaction,
  type InteractiveTransactionOptions,
  type InteractiveTransactionRunner,
  type TransactionClient,
} from '../src/index';

function makePrismaKnownError(
  code: string,
  message: string,
  meta?: Record<string, unknown>,
  cause?: unknown
): Prisma.PrismaClientKnownRequestError {
  const error = new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: '6.19.3',
    meta,
  });
  if (cause !== undefined) {
    (error as Error & { cause?: unknown }).cause = cause;
  }
  return error;
}

function makeErrnoError(code: string, message: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

describe('extractPostgresSqlState & isRetryableTransactionError', () => {
  it.each([
    ['40001', true],
    ['40P01', true],
    ['23505', false],
    ['23514', false],
    ['23503', false],
    ['P0001', false],
  ])('extracts valid PostgreSQL SQLSTATE %s and classifies retryable=%s', (sqlState, retryable) => {
    const err = makePrismaKnownError('P2010', `PG error ${sqlState}`, { code: sqlState });

    expect(extractPostgresSqlState(err)).toBe(sqlState);
    expect(isRetryableTransactionError(err)).toBe(retryable);
  });

  it.each(['EPERM', 'EPIPE', 'EBUSY'])(
    'rejects operating-system errno %s and does not interpret it as a SQLSTATE',
    (errnoCode) => {
      const directOsError = makeErrnoError(errnoCode, `${errnoCode}: operation failed`);
      const wrappedOsError = new Error('Wrapped OS failure', {
        cause: makeErrnoError(errnoCode, `${errnoCode}: nested`),
      });

      expect(extractPostgresSqlState(directOsError)).toBeNull();
      expect(extractPostgresSqlState(wrappedOsError)).toBeNull();
      expect(isRetryableTransactionError(directOsError)).toBe(false);
      expect(isRetryableTransactionError(wrappedOsError)).toBe(false);
    }
  );

  it('extracts SQLSTATE from nested cause and driverAdapterError structures safely', () => {
    const nestedDriverErr = new Error('Wrapper', {
      cause: { sqlState: '40001' },
    });
    const deepNestedErr = new Error('Outer', {
      cause: new Error('Middle', {
        cause: { code: '23503' },
      }),
    });
    const adapterErr = makePrismaKnownError('P2010', 'Adapter failure', {
      driverAdapterError: {
        cause: { originalCode: '40P01' },
      },
    });
    const p2028WithStructuredCause = makePrismaKnownError(
      'P2028',
      'Transaction API error',
      undefined,
      { sqlstate: '40001' }
    );

    expect(extractPostgresSqlState(nestedDriverErr)).toBe('40001');
    expect(extractPostgresSqlState(deepNestedErr)).toBe('23503');
    expect(extractPostgresSqlState(adapterErr)).toBe('40P01');
    expect(extractPostgresSqlState(p2028WithStructuredCause)).toBe('40001');

    expect(isRetryableTransactionError(nestedDriverErr)).toBe(true);
    expect(isRetryableTransactionError(deepNestedErr)).toBe(false);
    expect(isRetryableTransactionError(adapterErr)).toBe(true);
    expect(isRetryableTransactionError(p2028WithStructuredCause)).toBe(true);
  });

  it('handles circular cause chains without throwing', () => {
    const a: Error & { cause?: unknown } = new Error('cycle');
    const b: Error & { cause?: unknown } = new Error('inner', { cause: a });
    a.cause = b;

    expect(extractPostgresSqlState(a)).toBeNull();
    expect(isRetryableTransactionError(a)).toBe(false);
  });

  it('never classifies arbitrary message text as a SQLSTATE', () => {
    const fakeMsgErr = new Error('Raw error mentioning SQLSTATE 40001 and 40P01 in text');
    const p2028TextOnly = makePrismaKnownError(
      'P2028',
      'Transaction API error mentioning 40001 or 40P01 in free text'
    );

    expect(extractPostgresSqlState(fakeMsgErr)).toBeNull();
    expect(extractPostgresSqlState(p2028TextOnly)).toBeNull();
    expect(isRetryableTransactionError(fakeMsgErr)).toBe(false);
    expect(isRetryableTransactionError(p2028TextOnly)).toBe(false);
  });

  it('distinguishes Prisma P2034 write conflicts from P2028 / P2002 / P2003 / unknown errors', () => {
    const p2034 = makePrismaKnownError('P2034', 'Transaction failed due to a write conflict or a deadlock');
    const p2028 = makePrismaKnownError('P2028', 'Transaction API error: Unable to start a transaction');
    const p2002 = makePrismaKnownError('P2002', 'Unique constraint failed');
    const p2003 = makePrismaKnownError('P2003', 'Foreign key constraint failed');
    const unknown = new Prisma.PrismaClientUnknownRequestError('Commit failed', {
      clientVersion: '6.19.3',
    });

    expect(extractPostgresSqlState(p2034)).toBeNull();
    expect(extractPrismaErrorCode(p2034)).toBe('P2034');
    expect(isRetryableTransactionError(p2034)).toBe(true);

    expect(extractPrismaErrorCode(p2028)).toBe('P2028');
    expect(extractPrismaErrorCode(p2003)).toBe('P2003');
    expect(isRetryableTransactionError(p2028)).toBe(false);
    expect(isRetryableTransactionError(p2002)).toBe(false);
    expect(isRetryableTransactionError(p2003)).toBe(false);
    expect(isRetryableTransactionError(unknown)).toBe(false);
  });
});

describe('computeRetryDelayMs', () => {
  it('bounds equal-jitter backoff by maxDelayMs and handles deterministic random inputs', () => {
    expect(computeRetryDelayMs(0, 20, 50, () => 0)).toBe(10);
    expect(computeRetryDelayMs(0, 20, 50, () => 0.5)).toBe(15);
    expect(computeRetryDelayMs(0, 20, 50, () => 0.999999)).toBe(20);

    // Attempt 3: 20 * 2^3 = 160 -> capped to maxDelayMs = 50 -> [25, 50]
    expect(computeRetryDelayMs(3, 20, 50, () => 0)).toBe(25);
    expect(computeRetryDelayMs(3, 20, 50, () => 0.5)).toBe(38);
    expect(computeRetryDelayMs(3, 20, 50, () => 0.999999)).toBe(50);

    // Zero base or max delay produces 0 ms
    expect(computeRetryDelayMs(2, 0, 50, () => 0.5)).toBe(0);
    expect(computeRetryDelayMs(2, 20, 0, () => 0.5)).toBe(0);
  });
});

describe('runInTransaction', () => {
  it('succeeds on the first attempt with default isolation, maxWait, and timeout', async () => {
    const recordedOptions: Array<InteractiveTransactionOptions | undefined> = [];
    const txToken = { id: 'tx-1' } as unknown as TransactionClient;
    const runner: InteractiveTransactionRunner = {
      $transaction: async (fn, options) => {
        recordedOptions.push(options);
        return fn(txToken);
      },
    };

    const result = await runInTransaction(
      async (tx) => {
        expect(tx).toBe(txToken);
        return { ok: true };
      },
      { client: runner }
    );

    expect(result).toEqual({ ok: true });
    expect(recordedOptions).toEqual([
      {
        isolationLevel: DEFAULT_TRANSACTION_ISOLATION_LEVEL,
        maxWait: DEFAULT_TRANSACTION_MAX_WAIT_MS,
        timeout: DEFAULT_TRANSACTION_TIMEOUT_MS,
      },
    ]);
  });

  it('propagates custom isolationLevel, maxWait, and timeout options', async () => {
    const recordedOptions: Array<InteractiveTransactionOptions | undefined> = [];
    const runner: InteractiveTransactionRunner = {
      $transaction: async (fn, options) => {
        recordedOptions.push(options);
        return fn({} as TransactionClient);
      },
    };

    await runInTransaction(async () => 'done', {
      client: runner,
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      maxWait: 2500,
      timeout: 7500,
    });

    expect(recordedOptions).toEqual([
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 2500,
        timeout: 7500,
      },
    ]);
  });

  it('propagates callback failures after rollback without retrying', async () => {
    const callbackFailure = new Error('Domain invariant failed inside callback');
    let attempts = 0;
    const sleep = vi.fn(async () => {});

    const runner: InteractiveTransactionRunner = {
      $transaction: async (fn) => {
        attempts += 1;
        return fn({} as TransactionClient);
      },
    };

    let caught: unknown;
    try {
      await runInTransaction(
        async () => {
          throw callbackFailure;
        },
        { client: runner, retry: { maxRetries: 2, sleep } }
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(callbackFailure);
    expect(attempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('retries on 40001 with fresh transaction client per attempt and jittered cap', async () => {
    const seenClients: TransactionClient[] = [];
    const sleeps: number[] = [];
    let attempt = 0;

    const runner: InteractiveTransactionRunner = {
      $transaction: async (fn) => {
        attempt += 1;
        const freshTx = { attempt } as unknown as TransactionClient;
        if (attempt < 3) {
          await fn(freshTx);
          throw makePrismaKnownError('P2010', 'could not serialize access', { code: '40001' });
        }
        return fn(freshTx);
      },
    };

    const result = await runInTransaction(
      async (tx) => {
        seenClients.push(tx);
        return 'committed';
      },
      {
        client: runner,
        retry: {
          maxRetries: 2,
          baseDelayMs: 10,
          maxDelayMs: 15,
          random: () => 0.999999,
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        },
      }
    );

    expect(result).toBe('committed');
    expect(attempt).toBe(3);
    expect(seenClients).toHaveLength(3);
    expect(new Set(seenClients).size).toBe(3);
    expect(sleeps).toEqual([10, 15]);
  });

  it('retries end-to-end on Prisma P2034 write conflict and succeeds', async () => {
    const seenClients: TransactionClient[] = [];
    const sleeps: number[] = [];
    let attempts = 0;

    const runner: InteractiveTransactionRunner = {
      $transaction: async (fn) => {
        attempts += 1;
        const freshTx = { attempt: attempts } as unknown as TransactionClient;
        if (attempts === 1) {
          await fn(freshTx);
          throw makePrismaKnownError('P2034', 'Transaction failed due to a write conflict or a deadlock');
        }
        return fn(freshTx);
      },
    };

    const result = await runInTransaction(
      async (tx) => {
        seenClients.push(tx);
        return 'recovered';
      },
      {
        client: runner,
        retry: {
          maxRetries: 2,
          baseDelayMs: 12,
          maxDelayMs: 50,
          random: () => 0,
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        },
      }
    );

    expect(result).toBe('recovered');
    expect(attempts).toBe(2);
    expect(new Set(seenClients).size).toBe(2);
    expect(sleeps).toEqual([6]);
  });

  it('retries on 40P01 deadlock and succeeds on retry', async () => {
    let attempts = 0;
    const sleeps: number[] = [];
    const runner: InteractiveTransactionRunner = {
      $transaction: async (fn) => {
        attempts += 1;
        if (attempts === 1) {
          throw makePrismaKnownError('P2010', 'deadlock detected', { code: '40P01' });
        }
        return fn({} as TransactionClient);
      },
    };

    const value = await runInTransaction(async () => 42, {
      client: runner,
      retry: {
        maxRetries: 1,
        baseDelayMs: 10,
        maxDelayMs: 50,
        random: () => 0.5,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      },
    });

    expect(value).toBe(42);
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([8]);
  });

  it('supports baseDelayMs: 0 without sleeping between retries', async () => {
    let attempts = 0;
    const sleep = vi.fn(async () => {});
    const runner: InteractiveTransactionRunner = {
      $transaction: async (fn) => {
        attempts += 1;
        if (attempts === 1) {
          throw makePrismaKnownError('P2010', 'deadlock', { code: '40P01' });
        }
        return fn({} as TransactionClient);
      },
    };

    const value = await runInTransaction(async () => 'ok', {
      client: runner,
      retry: { maxRetries: 1, baseDelayMs: 0, sleep },
    });

    expect(value).toBe('ok');
    expect(attempts).toBe(2);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('does not retry on 40001 when maxRetries is 0', async () => {
    const err40001 = makePrismaKnownError('P2010', 'serialization failure', { code: '40001' });
    let attempts = 0;
    const sleep = vi.fn(async () => {});
    const runner: InteractiveTransactionRunner = {
      $transaction: async () => {
        attempts += 1;
        throw err40001;
      },
    };

    let caught: unknown;
    try {
      await runInTransaction(async () => 'never', {
        client: runner,
        retry: { maxRetries: 0, sleep },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(err40001);
    expect(attempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('stops after maxRetries and preserves the exact final original error instance', async () => {
    const finalError = makePrismaKnownError('P2010', 'serialization failure #3', { code: '40001' });
    let attempts = 0;
    const sleeps: number[] = [];

    const runner: InteractiveTransactionRunner = {
      $transaction: async () => {
        attempts += 1;
        if (attempts < 3) {
          throw makePrismaKnownError('P2010', `serialization failure #${attempts}`, { code: '40001' });
        }
        throw finalError;
      },
    };

    let caught: unknown;
    try {
      await runInTransaction(async () => 'never', {
        client: runner,
        retry: {
          maxRetries: 2,
          baseDelayMs: 16,
          maxDelayMs: 20,
          random: () => 0.999999,
          sleep: async (ms) => {
            sleeps.push(ms);
          },
        },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(finalError);
    expect(attempts).toBe(3);
    expect(sleeps).toEqual([16, 20]);
  });

  it.each([
    ['23505 unique violation', makePrismaKnownError('P2010', 'duplicate key', { code: '23505' })],
    ['23514 check constraint', makePrismaKnownError('P2010', 'check failed', { code: '23514' })],
    ['23503 foreign key violation', makePrismaKnownError('P2010', 'fk failed', { code: '23503' })],
    ['P2003 Prisma foreign key constraint', makePrismaKnownError('P2003', 'Foreign key constraint failed')],
    ['generic P2028 transaction error', makePrismaKnownError('P2028', 'Transaction API error: 40001 timeout')],
    [
      'PrismaClientUnknownRequestError deferred commit failure',
      new Prisma.PrismaClientUnknownRequestError(
        'Error querying the database: ERROR: Product must have exactly 1 active default variant at commit',
        { clientVersion: '6.19.3' }
      ),
    ],
    ['OS EPERM error', makeErrnoError('EPERM', 'EPERM: operation not permitted')],
    ['unknown error', new Error('Unexpected connection reset')],
  ])('does not retry on %s and preserves exact error reference', async (_label, failure) => {
    let attempts = 0;
    const sleep = vi.fn(async () => {});
    const runner: InteractiveTransactionRunner = {
      $transaction: async () => {
        attempts += 1;
        throw failure;
      },
    };

    let caught: unknown;
    try {
      await runInTransaction(async () => 'never', {
        client: runner,
        retry: { maxRetries: 3, sleep },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(failure);
    expect(attempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  it('rejects unbounded retry configuration or invalid timeouts upfront', async () => {
    const runner: InteractiveTransactionRunner = {
      $transaction: async (fn) => fn({} as TransactionClient),
    };

    await expect(
      runInTransaction(async () => 'ok', {
        client: runner,
        retry: { maxRetries: MAX_ALLOWED_TRANSACTION_RETRIES + 1 },
      })
    ).rejects.toThrow(RangeError);

    await expect(
      runInTransaction(async () => 'ok', {
        client: runner,
        timeout: 0,
      })
    ).rejects.toThrow(RangeError);

    await expect(
      runInTransaction(async () => 'ok', {
        client: runner,
        maxWait: -10,
      })
    ).rejects.toThrow(RangeError);
  });
});
