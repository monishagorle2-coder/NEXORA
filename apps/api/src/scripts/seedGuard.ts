function extractNeonEndpointId(hostname: string): string | null {
  const lower = hostname.trim().toLowerCase();
  const firstLabel = lower.split('.')[0] ?? '';
  if (!firstLabel.startsWith('ep-')) {
    return null;
  }
  return firstLabel.replace(/-pooler$/, '');
}

function normalizeTarget(rawUrl: string): {
  hostname: string;
  port: string;
  database: string;
  endpointId: string | null;
} | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
      return null;
    }
    const hostname = parsed.hostname.trim().toLowerCase();
    const database = parsed.pathname.replace(/^\/+/, '').trim();
    if (!hostname || !database) {
      return null;
    }
    return {
      hostname,
      port: parsed.port || '5432',
      database,
      endpointId: extractNeonEndpointId(hostname),
    };
  } catch {
    return null;
  }
}

/**
 * Resolves and validates `SEED_DATABASE_URL` before running demo seed writes.
 *
 * Safety guarantees:
 * - Requires explicit `SEED_DATABASE_URL` (never falls back to `DATABASE_URL` or `DIRECT_URL`).
 * - Always rejects running demo seed in `NODE_ENV=production`.
 * - Rejects matching `PRODUCTION_DATABASE_HOST` or database named `prod` / `production`.
 * - Rejects targeting the same host/database/Neon endpoint as `DATABASE_URL` or `DIRECT_URL`
 *   (unless `ALLOW_SEED_DATABASE_URL === 'true'` in a non-production environment).
 */
export function resolveExplicitSeedDatabaseUrl(
  env: Record<string, string | undefined> = process.env
): string {
  if (env.NODE_ENV?.trim().toLowerCase() === 'production') {
    throw new Error(
      'Refusing to run demo seed when NODE_ENV=production.'
    );
  }

  const seedUrl = env.SEED_DATABASE_URL?.trim();
  if (!seedUrl) {
    throw new Error(
      'Missing SEED_DATABASE_URL. Explicitly set SEED_DATABASE_URL to a development or test PostgreSQL database; seeding never falls back to DATABASE_URL.'
    );
  }

  const seedTarget = normalizeTarget(seedUrl);
  if (!seedTarget) {
    throw new Error('SEED_DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  if (/^(prod|production)$/i.test(seedTarget.database)) {
    throw new Error(
      `Refusing to run demo seed against database "${seedTarget.database}".`
    );
  }

  const productionHostMarker = env.PRODUCTION_DATABASE_HOST?.trim().toLowerCase();
  if (productionHostMarker && seedTarget.hostname.includes(productionHostMarker)) {
    throw new Error(
      'Refusing to run demo seed against configured PRODUCTION_DATABASE_HOST.'
    );
  }

  const allowAppDatabase = env.ALLOW_SEED_DATABASE_URL === 'true';
  for (const [appLabel, appRaw] of [
    ['DATABASE_URL', env.DATABASE_URL?.trim()],
    ['DIRECT_URL', env.DIRECT_URL?.trim()],
  ] as const) {
    if (!appRaw) {
      continue;
    }
    const appTarget = normalizeTarget(appRaw);
    const sameRawUrl = seedUrl === appRaw;
    const sameEndpoint =
      Boolean(seedTarget.endpointId) &&
      Boolean(appTarget?.endpointId) &&
      seedTarget.endpointId === appTarget?.endpointId;
    const sameHostAndDb =
      Boolean(appTarget) &&
      seedTarget.hostname === appTarget!.hostname &&
      seedTarget.port === appTarget!.port &&
      seedTarget.database === appTarget!.database;

    if ((sameRawUrl || sameEndpoint || sameHostAndDb) && !allowAppDatabase) {
      throw new Error(
        `Refusing to run demo seed against the same database or endpoint as ${appLabel}.`
      );
    }
  }

  return seedUrl;
}
