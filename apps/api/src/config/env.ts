import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGIN: z.string().trim().min(1).default('http://localhost:3000'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  DATABASE_URL: z
    .string()
    .trim()
    .min(1)
    .refine(
      (value) => value.startsWith('postgres://') || value.startsWith('postgresql://'),
      'DATABASE_URL must be a valid PostgreSQL connection URL'
    )
    .optional(),
});

export type AppEnv = z.infer<typeof envSchema> & {
  corsOrigins: string[];
};

/**
 * Parses and validates runtime environment variables using Zod.
 * Throws a safe diagnostic error without printing raw secret values.
 */
export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const normalizedEnv = {
    ...rawEnv,
    DATABASE_URL: rawEnv.DATABASE_URL?.trim() === '' ? undefined : rawEnv.DATABASE_URL,
  };

  const result = envSchema.safeParse(normalizedEnv);
  if (!result.success) {
    const invalidFields = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${invalidFields}`);
  }

  const corsOrigins = result.data.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (corsOrigins.length === 0) {
    throw new Error(
      'Invalid environment configuration: CORS_ORIGIN: must specify at least one allowed origin'
    );
  }

  if (corsOrigins.includes('*')) {
    throw new Error(
      'Invalid environment configuration: CORS_ORIGIN: wildcard "*" is not allowed when credentials are enabled'
    );
  }

  return {
    ...result.data,
    corsOrigins,
  };
}

let cachedEnv: AppEnv | undefined;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}
