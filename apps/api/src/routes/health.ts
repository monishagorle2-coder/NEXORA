import { Router } from 'express';
import { checkDatabaseConnection, type DatabaseCheckResult } from '@nexora/db';

export interface HealthRouterOptions {
  environment: string;
  checkDatabase?: () => Promise<DatabaseCheckResult>;
}

export function createHealthRouter(options: HealthRouterOptions): Router {
  const router = Router();
  const verifyDatabase = options.checkDatabase ?? checkDatabaseConnection;

  router.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'nexora-api',
      environment: options.environment,
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
    });
  });

  router.get('/health/database', async (_req, res) => {
    try {
      const result = await verifyDatabase();
      res.status(200).json({
        status: 'ok',
        database: 'connected',
        latencyMs: result.latencyMs,
        timestamp: new Date().toISOString(),
      });
    } catch {
      res.status(503).json({
        status: 'unavailable',
        database: 'disconnected',
        message: 'Database connection unavailable',
        timestamp: new Date().toISOString(),
      });
    }
  });

  return router;
}
