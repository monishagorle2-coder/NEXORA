import fs from 'node:fs';
import path from 'node:path';

export type IntegrationTestDbConfig =
  | {
      enabled: true;
      pooledUrl: string;
      directUrl: string;
      endpointId: string | null;
      database: string;
    }
  | {
      enabled: false;
      reason: string;
    };

export interface ResolveIntegrationTestDbOptions {
  env?: Record<string, string | undefined>;
  suiteName?: string;
  envFileCandidates?: string[];
}

function parseDotEnvFile(filePath: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  if (!fs.existsSync(filePath)) {
    return parsed;
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

export function extractNeonEndpointId(hostname: string): string | null {
  const lower = hostname.trim().toLowerCase();
  const firstLabel = lower.split('.')[0] ?? '';
  if (!firstLabel.startsWith('ep-')) {
    return null;
  }
  return firstLabel.replace(/-pooler$/, '');
}

function parsePostgresUrl(label: string, rawUrl: string): {
  url: URL;
  hostname: string;
  port: string;
  database: string;
  endpointId: string | null;
  isNeon: boolean;
  isPooler: boolean;
} {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${label} must be a valid PostgreSQL connection URL.`);
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`${label} must use the postgres:// or postgresql:// protocol.`);
  }

  const hostname = parsed.hostname.trim().toLowerCase();
  if (!hostname) {
    throw new Error(`${label} must include a valid database hostname.`);
  }

  const database = parsed.pathname.replace(/^\/+/, '').trim();
  if (!database) {
    throw new Error(`${label} must specify a target database name.`);
  }

  const port = parsed.port || '5432';
  const endpointId = extractNeonEndpointId(hostname);
  const isNeon = hostname.endsWith('.neon.tech');
  const firstLabel = hostname.split('.')[0] ?? '';
  const isPooler = firstLabel.endsWith('-pooler');

  return {
    url: parsed,
    hostname,
    port,
    database,
    endpointId,
    isNeon,
    isPooler,
  };
}

function readEnvWithDotEnvFallback(
  processEnv: Record<string, string | undefined>,
  candidates: string[]
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = { ...processEnv };
  const keysNeeded = [
    'MIGRATION_TEST_DATABASE_URL',
    'MIGRATION_TEST_DIRECT_URL',
    'DATABASE_URL',
    'DIRECT_URL',
    'PRODUCTION_DATABASE_HOST',
  ];

  const missingAny = keysNeeded.some((k) => merged[k] === undefined);
  if (!missingAny) {
    return merged;
  }

  for (const candidate of candidates) {
    const fileVars = parseDotEnvFile(candidate);
    if (Object.keys(fileVars).length === 0) {
      continue;
    }
    for (const key of keysNeeded) {
      if (merged[key] === undefined && fileVars[key] !== undefined) {
        merged[key] = fileVars[key];
      }
    }
    break;
  }

  return merged;
}

const loggedSkipReasons = new Set<string>();

/**
 * Resolves and strictly validates isolated integration-test database configuration from
 * `MIGRATION_TEST_DATABASE_URL` and `MIGRATION_TEST_DIRECT_URL`.
 *
 * - Never falls back to `DATABASE_URL` or `DIRECT_URL`.
 * - Returns `{ enabled: false, reason }` when both test variables are absent so suites skip cleanly.
 * - Throws immediately if configuration is partial, malformed, or targets `DATABASE_URL` / `DIRECT_URL` / production.
 */
export function resolveIntegrationTestDatabaseConfig(
  options: ResolveIntegrationTestDbOptions = {}
): IntegrationTestDbConfig {
  const defaultCandidates = [
    path.resolve(__dirname, '../../../../.env'),
    path.resolve(process.cwd(), '../../.env'),
    path.resolve(process.cwd(), '.env'),
  ];

  const env = readEnvWithDotEnvFallback(
    options.env ?? process.env,
    options.envFileCandidates ?? defaultCandidates
  );

  const pooledRaw = env.MIGRATION_TEST_DATABASE_URL?.trim();
  const directRaw = env.MIGRATION_TEST_DIRECT_URL?.trim();

  if (!pooledRaw && !directRaw) {
    const reason =
      'MIGRATION_TEST_DATABASE_URL and MIGRATION_TEST_DIRECT_URL are not set; skipping isolated PostgreSQL integration tests rather than connecting to a default or production database.';
    const label = options.suiteName ? `[${options.suiteName}] ` : '';
    const logMsg = `${label}SKIPPED: ${reason}`;
    if (!loggedSkipReasons.has(logMsg)) {
      loggedSkipReasons.add(logMsg);
      console.info(logMsg);
    }
    return { enabled: false, reason };
  }

  if (!pooledRaw || !directRaw) {
    throw new Error(
      'Incomplete integration test configuration: both MIGRATION_TEST_DATABASE_URL and MIGRATION_TEST_DIRECT_URL must be set together. Never falls back to DATABASE_URL or DIRECT_URL.'
    );
  }

  const pooled = parsePostgresUrl('MIGRATION_TEST_DATABASE_URL', pooledRaw);
  const direct = parsePostgresUrl('MIGRATION_TEST_DIRECT_URL', directRaw);

  if (pooled.isNeon && !pooled.isPooler) {
    throw new Error('MIGRATION_TEST_DATABASE_URL must use a Neon -pooler hostname.');
  }
  if (direct.isNeon && direct.isPooler) {
    throw new Error('MIGRATION_TEST_DIRECT_URL must use a direct non-pooler Neon hostname.');
  }
  if (pooled.endpointId && direct.endpointId && pooled.endpointId !== direct.endpointId) {
    throw new Error(
      'MIGRATION_TEST_DATABASE_URL and MIGRATION_TEST_DIRECT_URL must target the same disposable Neon endpoint.'
    );
  }
  if (pooled.database !== direct.database) {
    throw new Error(
      'MIGRATION_TEST_DATABASE_URL and MIGRATION_TEST_DIRECT_URL must target the same database name.'
    );
  }

  for (const [label, target] of [
    ['MIGRATION_TEST_DATABASE_URL', pooled],
    ['MIGRATION_TEST_DIRECT_URL', direct],
  ] as const) {
    if (/^(prod|production)$/i.test(target.database)) {
      throw new Error(`${label} refuses to target a database named "${target.database}".`);
    }
  }

  const forbiddenMarker = env.PRODUCTION_DATABASE_HOST?.trim().toLowerCase();
  if (forbiddenMarker) {
    for (const [label, target] of [
      ['MIGRATION_TEST_DATABASE_URL', pooled],
      ['MIGRATION_TEST_DIRECT_URL', direct],
    ] as const) {
      if (target.hostname.includes(forbiddenMarker)) {
        throw new Error(`${label} matches forbidden PRODUCTION_DATABASE_HOST.`);
      }
    }
  }

  for (const [prodLabel, prodRaw] of [
    ['DATABASE_URL', env.DATABASE_URL?.trim()],
    ['DIRECT_URL', env.DIRECT_URL?.trim()],
  ] as const) {
    if (!prodRaw) {
      continue;
    }

    if (pooledRaw === prodRaw) {
      throw new Error(`MIGRATION_TEST_DATABASE_URL must not match ${prodLabel}.`);
    }
    if (directRaw === prodRaw) {
      throw new Error(`MIGRATION_TEST_DIRECT_URL must not match ${prodLabel}.`);
    }

    let prodParsed: ReturnType<typeof parsePostgresUrl> | null = null;
    try {
      prodParsed = parsePostgresUrl(prodLabel, prodRaw);
    } catch {
      prodParsed = null;
    }
    if (!prodParsed) {
      continue;
    }

    for (const [testLabel, testTarget] of [
      ['MIGRATION_TEST_DATABASE_URL', pooled],
      ['MIGRATION_TEST_DIRECT_URL', direct],
    ] as const) {
      if (
        testTarget.endpointId &&
        prodParsed.endpointId &&
        testTarget.endpointId === prodParsed.endpointId
      ) {
        throw new Error(
          `${testLabel} targets the same Neon endpoint as ${prodLabel}; refusing to run integration tests against it.`
        );
      }
      if (
        testTarget.hostname === prodParsed.hostname &&
        testTarget.port === prodParsed.port &&
        testTarget.database === prodParsed.database
      ) {
        throw new Error(
          `${testLabel} targets the same database host/database as ${prodLabel}; refusing to run integration tests against it.`
        );
      }
    }
  }

  return {
    enabled: true,
    pooledUrl: pooledRaw,
    directUrl: directRaw,
    endpointId: direct.endpointId ?? pooled.endpointId,
    database: direct.database,
  };
}
