import cors from 'cors';
import express, { type Express } from 'express';
import type { DatabaseCheckResult } from '@nexora/db';
import { getEnv, type AppEnv } from './config/env';
import { AppError, errorHandler, notFoundHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { createHealthRouter } from './routes/health';

export interface CreateAppOptions {
  env?: AppEnv;
  checkDatabase?: () => Promise<DatabaseCheckResult>;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const env = options.env ?? getEnv();
  const app = express();

  app.disable('x-powered-by');

  app.use(requestLogger);

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || env.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new AppError(403, 'CORS_ORIGIN_FORBIDDEN', 'Origin not allowed by CORS'));
      },
      credentials: true,
    })
  );

  app.use(express.json({ limit: '1mb' }));

  app.use(
    '/api/v1',
    createHealthRouter({
      environment: env.NODE_ENV,
      checkDatabase: options.checkDatabase,
    })
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
