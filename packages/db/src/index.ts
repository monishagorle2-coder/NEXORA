import { Prisma, PrismaClient } from '@prisma/client';

const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 5_000;

const globalForPrisma = globalThis as unknown as {
  nexoraPrisma?: PrismaClient;
};

/**
 * Returns a singleton PrismaClient instance using the pooled DATABASE_URL.
 * Reuses a single instance across hot reloads in development.
 */
export function getPrismaClient(): PrismaClient {
  if (!globalForPrisma.nexoraPrisma) {
    globalForPrisma.nexoraPrisma = new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    });
  }

  return globalForPrisma.nexoraPrisma;
}

export interface DatabaseCheckResult {
  connected: true;
  latencyMs: number;
}

/**
 * Executes a minimal PostgreSQL query (`SELECT 1`) with a bounded timeout
 * to verify live database reachability without exposing connection details.
 */
export async function checkDatabaseConnection(
  timeoutMs: number = DEFAULT_HEALTH_CHECK_TIMEOUT_MS,
  queryProbe?: () => Promise<unknown>
): Promise<DatabaseCheckResult> {
  if (!queryProbe && !process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not configured');
  }

  const runQuery =
    queryProbe ?? (() => getPrismaClient().$queryRaw(Prisma.sql`SELECT 1`));
  const startedAt = performance.now();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const queryPromise = Promise.resolve().then(runQuery);
  // Prevent unhandledRejection if the underlying probe settles after timeout.
  queryPromise.catch(() => {});

  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Database health check timed out'));
      }, timeoutMs);
      timer.unref?.();
    });

    await Promise.race([queryPromise, timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }

  const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));

  return {
    connected: true,
    latencyMs,
  };
}

/**
 * Gracefully closes the active PrismaClient connection pool if initialized.
 */
export async function disconnectDatabase(): Promise<void> {
  if (globalForPrisma.nexoraPrisma) {
    await globalForPrisma.nexoraPrisma.$disconnect();
    globalForPrisma.nexoraPrisma = undefined;
  }
}

export { Prisma, PrismaClient };
