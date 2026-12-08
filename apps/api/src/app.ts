import cors from 'cors';
import express, { type Express } from 'express';
import type {
  DatabaseCheckResult,
  InteractiveTransactionRunner,
  PrismaClient,
} from '@nexora/db';
import { getEnv, type AppEnv } from './config/env';
import {
  createSessionAuthMiddleware,
  type AuthenticatedRequest,
} from './middleware/auth';
import { createCsrfProtectionMiddleware } from './middleware/csrf';
import { AppError, errorHandler, notFoundHandler } from './middleware/errorHandler';
import { requestLogger } from './middleware/requestLogger';
import { createAddressesRouter } from './routes/addresses';
import { createAdminRouter } from './routes/admin';
import { createAuthRouter } from './routes/auth';
import { createCartRouter } from './routes/cart';
import { createCatalogRouter } from './routes/catalog';
import { createCheckoutRouter } from './routes/checkout';
import { createHealthRouter } from './routes/health';
import { createPaymentsRouter } from './routes/payments';
import {
  createRazorpayTestGateway,
  type RazorpayGateway,
} from './services/razorpay.client';

export interface CreateAppOptions {
  env?: AppEnv;
  checkDatabase?: () => Promise<DatabaseCheckResult>;
  dbClient?: InteractiveTransactionRunner &
    Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;
  razorpayGateway?: RazorpayGateway;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const env = options.env ?? getEnv();
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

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

  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as AuthenticatedRequest).rawBody = buf;
      },
    })
  );

  app.use(
    createCsrfProtectionMiddleware({
      allowedOrigins: env.corsOrigins,
    })
  );

  const authenticate = createSessionAuthMiddleware(
    options.dbClient ? { client: options.dbClient } : undefined
  );

  const getGateway = (): RazorpayGateway => {
    if (options.razorpayGateway) {
      return options.razorpayGateway;
    }
    if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) {
      throw new AppError(500, 'RAZORPAY_NOT_CONFIGURED', 'Razorpay test credentials are not configured');
    }
    return createRazorpayTestGateway({
      keyId: env.RAZORPAY_KEY_ID,
      keySecret: env.RAZORPAY_KEY_SECRET,
    });
  };

  const getKeySecret = (): string => {
    if (!env.RAZORPAY_KEY_SECRET) {
      throw new AppError(500, 'RAZORPAY_NOT_CONFIGURED', 'Razorpay key secret is not configured');
    }
    return env.RAZORPAY_KEY_SECRET;
  };

  const getWebhookSecret = (): string => {
    if (!env.RAZORPAY_WEBHOOK_SECRET) {
      throw new AppError(500, 'RAZORPAY_NOT_CONFIGURED', 'Razorpay webhook secret is not configured');
    }
    return env.RAZORPAY_WEBHOOK_SECRET;
  };

  app.use(
    '/api/v1',
    createHealthRouter({
      environment: env.NODE_ENV,
      checkDatabase: options.checkDatabase,
    })
  );

  app.use(
    '/api/v1',
    createAuthRouter({
      authenticate,
      env,
      txClient: options.dbClient,
    })
  );

  app.use(
    '/api/v1',
    createAddressesRouter({
      authenticate,
      txClient: options.dbClient,
    })
  );

  app.use(
    '/api/v1',
    createCatalogRouter({
      txClient: options.dbClient,
    })
  );

  app.use(
    '/api/v1',
    createCartRouter({
      authenticate,
      txClient: options.dbClient,
    })
  );

  app.use(
    '/api/v1',
    createCheckoutRouter({
      authenticate,
      env,
      txClient: options.dbClient,
    })
  );

  app.use(
    '/api/v1',
    createPaymentsRouter({
      authenticate,
      getGateway,
      getKeySecret,
      getWebhookSecret,
      txClient: options.dbClient,
    })
  );

  app.use(
    '/api/v1',
    createAdminRouter({
      authenticate,
      txClient: options.dbClient,
    })
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
