import type { NextFunction, Request, Response } from 'express';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new AppError(404, 'NOT_FOUND', `Route ${req.method} ${req.path} not found`));
}

function getHttpErrorStatus(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null || !('status' in err)) {
    return undefined;
  }
  const status = (err as { status?: unknown }).status;
  return typeof status === 'number' ? status : undefined;
}

function isJsonSyntaxError(err: unknown): boolean {
  return err instanceof SyntaxError && getHttpErrorStatus(err) === 400;
}

function isPayloadTooLargeError(err: unknown): boolean {
  if (getHttpErrorStatus(err) === 413) {
    return true;
  }
  return (
    typeof err === 'object' &&
    err !== null &&
    'type' in err &&
    (err as { type?: unknown }).type === 'entity.too.large'
  );
}

/**
 * Centralized Express error middleware.
 * Never exposes stack traces, connection strings, or internal secrets in public responses.
 */
export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const isSyntaxError = isJsonSyntaxError(err);
  const isTooLarge = isPayloadTooLargeError(err);

  const statusCode =
    err instanceof AppError
      ? err.statusCode
      : isTooLarge
        ? 413
        : isSyntaxError
          ? 400
          : 500;

  const code =
    err instanceof AppError
      ? err.code
      : isTooLarge
        ? 'PAYLOAD_TOO_LARGE'
        : isSyntaxError
          ? 'INVALID_JSON'
          : 'INTERNAL_SERVER_ERROR';

  const publicMessage =
    err instanceof AppError
      ? err.message
      : isTooLarge
        ? 'Request payload exceeds maximum allowed size'
        : isSyntaxError
          ? 'Malformed JSON request payload'
          : 'An unexpected error occurred';

  if (statusCode >= 500) {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        level: 'error',
        method: req.method,
        path: req.originalUrl.split('?')[0],
        code,
        errorName: err instanceof Error ? err.name : 'UnknownError',
      })
    );
  }

  res.status(statusCode).json({
    error: {
      code,
      message: publicMessage,
    },
  });
}
