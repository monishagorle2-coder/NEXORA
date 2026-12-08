import { describe, expect, it } from 'vitest';
import { resolveExplicitSeedDatabaseUrl } from '../src/scripts/seedGuard';
import { resolveIntegrationTestDatabaseConfig } from './helpers/integrationDb';

const TEST_POOLED =
  'postgresql://user:pass@ep-test-branch-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require';
const TEST_DIRECT =
  'postgresql://user:pass@ep-test-branch.us-east-2.aws.neon.tech/neondb?sslmode=require';
const APP_POOLED =
  'postgresql://user:pass@ep-app-main-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require';
const APP_DIRECT =
  'postgresql://user:pass@ep-app-main.us-east-2.aws.neon.tech/neondb?sslmode=require';

describe('integration test DB configuration guard', () => {
  it('skips cleanly with an explicit reason when MIGRATION_TEST_* variables are absent', () => {
    const res = resolveIntegrationTestDatabaseConfig({
      env: {
        DATABASE_URL: APP_POOLED,
        DIRECT_URL: APP_DIRECT,
      },
      envFileCandidates: [],
      suiteName: 'dbGuards.test',
    });

    expect(res.enabled).toBe(false);
    if (!res.enabled) {
      expect(res.reason).toContain('MIGRATION_TEST_DATABASE_URL');
      expect(res.reason).toContain('skipping');
    }
  });

  it('rejects partial configuration and never falls back to DATABASE_URL or DIRECT_URL', () => {
    expect(() =>
      resolveIntegrationTestDatabaseConfig({
        env: {
          MIGRATION_TEST_DATABASE_URL: TEST_POOLED,
          DATABASE_URL: APP_POOLED,
          DIRECT_URL: APP_DIRECT,
        },
        envFileCandidates: [],
      })
    ).toThrow(/Incomplete integration test configuration/);
  });

  it('rejects test URLs matching DATABASE_URL, DIRECT_URL, same Neon endpoint, or production database names', () => {
    expect(() =>
      resolveIntegrationTestDatabaseConfig({
        env: {
          MIGRATION_TEST_DATABASE_URL: APP_POOLED,
          MIGRATION_TEST_DIRECT_URL: APP_DIRECT,
          DATABASE_URL: APP_POOLED,
          DIRECT_URL: APP_DIRECT,
        },
        envFileCandidates: [],
      })
    ).toThrow(/must not match DATABASE_URL|same Neon endpoint/i);

    // Same Neon endpoint as DIRECT_URL even with different query params/credentials
    expect(() =>
      resolveIntegrationTestDatabaseConfig({
        env: {
          MIGRATION_TEST_DATABASE_URL:
            'postgresql://other:pwd@ep-app-main-pooler.us-east-2.aws.neon.tech/neondb',
          MIGRATION_TEST_DIRECT_URL:
            'postgresql://other:pwd@ep-app-main.us-east-2.aws.neon.tech/neondb',
          DIRECT_URL: APP_DIRECT,
        },
        envFileCandidates: [],
      })
    ).toThrow(/same Neon endpoint as DIRECT_URL/i);

    // Explicit PRODUCTION_DATABASE_HOST block
    expect(() =>
      resolveIntegrationTestDatabaseConfig({
        env: {
          MIGRATION_TEST_DATABASE_URL: TEST_POOLED,
          MIGRATION_TEST_DIRECT_URL: TEST_DIRECT,
          PRODUCTION_DATABASE_HOST: 'ep-test-branch',
        },
        envFileCandidates: [],
      })
    ).toThrow(/PRODUCTION_DATABASE_HOST/);

    // Database literally named production
    expect(() =>
      resolveIntegrationTestDatabaseConfig({
        env: {
          MIGRATION_TEST_DATABASE_URL:
            'postgresql://user:pass@ep-test-branch-pooler.us-east-2.aws.neon.tech/production',
          MIGRATION_TEST_DIRECT_URL:
            'postgresql://user:pass@ep-test-branch.us-east-2.aws.neon.tech/production',
        },
        envFileCandidates: [],
      })
    ).toThrow(/production/);
  });

  it('rejects mismatched endpoints or missing -pooler/direct separation and accepts valid isolated pairs', () => {
    expect(() =>
      resolveIntegrationTestDatabaseConfig({
        env: {
          MIGRATION_TEST_DATABASE_URL: TEST_DIRECT,
          MIGRATION_TEST_DIRECT_URL: TEST_DIRECT,
        },
        envFileCandidates: [],
      })
    ).toThrow(/-pooler/);

    expect(() =>
      resolveIntegrationTestDatabaseConfig({
        env: {
          MIGRATION_TEST_DATABASE_URL: TEST_POOLED,
          MIGRATION_TEST_DIRECT_URL:
            'postgresql://user:pass@ep-other-branch.us-east-2.aws.neon.tech/neondb',
        },
        envFileCandidates: [],
      })
    ).toThrow(/same disposable Neon endpoint/);

    const ok = resolveIntegrationTestDatabaseConfig({
      env: {
        MIGRATION_TEST_DATABASE_URL: TEST_POOLED,
        MIGRATION_TEST_DIRECT_URL: TEST_DIRECT,
        DATABASE_URL: APP_POOLED,
        DIRECT_URL: APP_DIRECT,
      },
      envFileCandidates: [],
    });

    expect(ok).toEqual({
      enabled: true,
      pooledUrl: TEST_POOLED,
      directUrl: TEST_DIRECT,
      endpointId: 'ep-test-branch',
      database: 'neondb',
    });
  });
});

describe('seed safety guard', () => {
  it('requires explicit SEED_DATABASE_URL and rejects production and app-DB targets', () => {
    expect(() =>
      resolveExplicitSeedDatabaseUrl({
        NODE_ENV: 'development',
        DATABASE_URL: APP_POOLED,
      })
    ).toThrow(/Missing SEED_DATABASE_URL/);

    expect(() =>
      resolveExplicitSeedDatabaseUrl({
        NODE_ENV: 'production',
        SEED_DATABASE_URL: TEST_POOLED,
      })
    ).toThrow(/NODE_ENV=production/);

    expect(() =>
      resolveExplicitSeedDatabaseUrl({
        NODE_ENV: 'development',
        SEED_DATABASE_URL: APP_POOLED,
        DATABASE_URL: APP_POOLED,
      })
    ).toThrow(/same database or endpoint as DATABASE_URL/);

    // Direct/pooled endpoint parity catches seeding same DB via direct URL
    expect(() =>
      resolveExplicitSeedDatabaseUrl({
        NODE_ENV: 'development',
        SEED_DATABASE_URL: APP_DIRECT,
        DATABASE_URL: APP_POOLED,
      })
    ).toThrow(/same database or endpoint as DATABASE_URL/);

    expect(() =>
      resolveExplicitSeedDatabaseUrl({
        NODE_ENV: 'development',
        SEED_DATABASE_URL: TEST_POOLED,
        PRODUCTION_DATABASE_HOST: 'ep-test-branch',
      })
    ).toThrow(/PRODUCTION_DATABASE_HOST/);

    expect(
      resolveExplicitSeedDatabaseUrl({
        NODE_ENV: 'development',
        SEED_DATABASE_URL: TEST_POOLED,
        DATABASE_URL: APP_POOLED,
        DIRECT_URL: APP_DIRECT,
      })
    ).toBe(TEST_POOLED);
  });
});
