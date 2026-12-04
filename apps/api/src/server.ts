import { disconnectDatabase } from '@nexora/db';
import { createApp } from './app';
import { getEnv } from './config/env';

const SHUTDOWN_TIMEOUT_MS = 10_000;

function startServer(): void {
  const env = getEnv();
  const app = createApp({ env });

  const server = app.listen(env.PORT, () => {
    console.info(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'info',
        message: 'NEXORA API listening',
        port: env.PORT,
        environment: env.NODE_ENV,
      })
    );
  });

  server.on('error', (error: NodeJS.ErrnoException) => {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        message: 'HTTP server failed to start',
        port: env.PORT,
        code: error.code ?? 'SERVER_LISTEN_ERROR',
      })
    );
    process.exit(1);
  });

  let isShuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    console.info(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'info',
        message: 'Graceful shutdown initiated',
        signal,
      })
    );

    const forceTimer = setTimeout(() => {
      console.error(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          level: 'error',
          message: 'Forced shutdown after timeout',
        })
      );
      server.closeAllConnections?.();
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    server.close(async (closeError) => {
      try {
        await disconnectDatabase();
        clearTimeout(forceTimer);
        if (closeError) {
          console.error(
            JSON.stringify({
              timestamp: new Date().toISOString(),
              level: 'error',
              message: 'Error closing HTTP server',
            })
          );
          process.exit(1);
        }
        process.exit(0);
      } catch {
        clearTimeout(forceTimer);
        process.exit(1);
      }
    });

    server.closeIdleConnections?.();
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

startServer();
