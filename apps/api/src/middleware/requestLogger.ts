import type { NextFunction, Request, Response } from 'express';

/**
 * Lightweight structured HTTP request logger.
 * Avoids logging headers, query tokens, or request bodies that could contain secrets.
 */
export function requestLogger(req: Request, res: Response, next: NextFunction): void {
  const startedAt = performance.now();

  res.on('finish', () => {
    const durationMs = Math.round(performance.now() - startedAt);
    const entry = {
      timestamp: new Date().toISOString(),
      level: res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      method: req.method,
      path: req.originalUrl.split('?')[0],
      statusCode: res.statusCode,
      durationMs,
    };

    console.info(JSON.stringify(entry));
  });

  next();
}
