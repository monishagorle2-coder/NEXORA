import { z } from 'zod';

const optionalTrimmedSecret = z
  .string()
  .trim()
  .min(1)
  .optional();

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
  RAZORPAY_KEY_ID: optionalTrimmedSecret,
  RAZORPAY_KEY_SECRET: optionalTrimmedSecret,
  RAZORPAY_WEBHOOK_SECRET: optionalTrimmedSecret,
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(24 * 30).default(168),
  COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).optional(),
  TAX_RATE_BPS: z.coerce.number().int().min(0).max(5000).default(1800),
  FLAT_SHIPPING_PAISE: z.coerce.number().int().min(0).max(1_000_000).default(9900),
  FREE_SHIPPING_THRESHOLD_PAISE: z.coerce.number().int().min(0).max(100_000_000).default(99900),
});

export type AppEnv = z.infer<typeof envSchema> & {
  corsOrigins: string[];
  cookieSameSite: 'lax' | 'strict' | 'none';
  cookieSecure: boolean;
};

/**
 * Parses and validates runtime environment variables using Zod.
 * Throws a safe diagnostic error without printing raw secret values.
 */
export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const emptyToUndefined = (val: string | undefined): string | undefined =>
    val?.trim() === '' ? undefined : val;

  const normalizedEnv = {
    ...rawEnv,
    DATABASE_URL: emptyToUndefined(rawEnv.DATABASE_URL),
    RAZORPAY_KEY_ID: emptyToUndefined(rawEnv.RAZORPAY_KEY_ID),
    RAZORPAY_KEY_SECRET: emptyToUndefined(rawEnv.RAZORPAY_KEY_SECRET),
    RAZORPAY_WEBHOOK_SECRET: emptyToUndefined(rawEnv.RAZORPAY_WEBHOOK_SECRET),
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

  const cookieSameSite: 'lax' | 'strict' | 'none' = result.data.COOKIE_SAME_SITE ?? 'lax';
  const cookieSecure = result.data.NODE_ENV === 'production' || cookieSameSite === 'none';

  return {
    ...result.data,
    corsOrigins,
    cookieSameSite,
    cookieSecure,
  };
}

let cachedEnv: AppEnv | undefined;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env);
  }
  return cachedEnv;
}
