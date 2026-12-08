import { createHmac } from 'node:crypto';
import type {
  InteractiveTransactionOptions,
  InteractiveTransactionRunner,
  PrismaClient,
  TransactionClient,
} from '@nexora/db';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { parseEnv } from '../src/config/env';
import { SESSION_COOKIE_NAME } from '../src/middleware/auth';
import { hashPassword } from '../src/utils/password';

const CUSTOMER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const VARIANT_ID = '33333333-3333-4333-8333-333333333333';
const CART_ITEM_ID = '66666666-6666-4666-8666-666666666666';
const CART_ID = '77777777-7777-4777-8777-777777777777';
const WEBHOOK_SECRET = 'test_webhook_secret_csrf_12345';

interface SqlRule {
  match: (sql: string, params: unknown[]) => boolean;
  respond: (sql: string, params: unknown[]) => unknown;
}

function makeDbMock(rules: SqlRule[]): {
  dbClient: InteractiveTransactionRunner & Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;
  calls: Array<{ sql: string; params: unknown[] }>;
} {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const dispatch = async (sql: string, params: unknown[]) => {
    calls.push({ sql, params });
    const found = rules.find((r) => r.match(sql, params));
    if (!found) {
      throw new Error(`Unexpected SQL in mock db: ${sql}`);
    }
    return found.respond(sql, params);
  };

  const tx = {
    $queryRawUnsafe: (sql: string, ...params: unknown[]) => dispatch(sql, params),
    $executeRawUnsafe: (sql: string, ...params: unknown[]) => dispatch(sql, params),
  } as unknown as TransactionClient;

  const dbClient = {
    $queryRawUnsafe: (sql: string, ...params: unknown[]) => dispatch(sql, params),
    $executeRawUnsafe: (sql: string, ...params: unknown[]) => dispatch(sql, params),
    async $transaction<T>(
      fn: (txClient: TransactionClient) => Promise<T>,
      _options?: InteractiveTransactionOptions
    ): Promise<T> {
      return fn(tx);
    },
  } as unknown as InteractiveTransactionRunner &
    Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;

  return { dbClient, calls };
}

function makeEnv(overrides: Record<string, string | undefined> = {}) {
  return parseEnv({
    NODE_ENV: 'production',
    PORT: '4000',
    CORS_ORIGIN: 'https://nexora.vercel.app, http://localhost:3000',
    LOG_LEVEL: 'error',
    RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
    ...overrides,
  });
}

function activeSessionRules(): SqlRule[] {
  return [
    {
      match: (sql) => sql.includes('FROM "Session" s') && sql.includes('JOIN "User" u'),
      respond: () => [
        {
          sessionId: SESSION_ID,
          userId: CUSTOMER_ID,
          role: 'CUSTOMER',
          userStatus: 'ACTIVE',
          revokedAt: null,
          expiresAt: new Date(Date.now() + 3600_000),
        },
      ],
    },
    {
      match: (sql) => sql.includes('UPDATE "Session" SET "lastUsedAt"'),
      respond: () => 1,
    },
  ];
}

function clearCartRules(): SqlRule[] {
  return [
    ...activeSessionRules(),
    {
      match: (sql) => sql.includes('FROM "Cart"') && sql.includes('WHERE "userId"'),
      respond: () => [{ id: CART_ID }],
    },
    {
      match: (sql) => sql.includes('DELETE FROM "CartItem"'),
      respond: () => 0,
    },
    {
      match: (sql) => sql.includes('FROM "CartItem" ci'),
      respond: () => [],
    },
  ];
}

describe('COOKIE_SAME_SITE defaults and overrides', () => {
  it('defaults COOKIE_SAME_SITE to lax in production while keeping Secure and HttpOnly', () => {
    const prodEnv = parseEnv({
      NODE_ENV: 'production',
      CORS_ORIGIN: 'https://nexora.vercel.app',
    });
    expect(prodEnv.cookieSameSite).toBe('lax');
    expect(prodEnv.cookieSecure).toBe(true);

    const explicitNone = parseEnv({
      NODE_ENV: 'production',
      CORS_ORIGIN: 'https://nexora.vercel.app',
      COOKIE_SAME_SITE: 'none',
    });
    expect(explicitNone.cookieSameSite).toBe('none');
    expect(explicitNone.cookieSecure).toBe(true);

    const explicitStrict = parseEnv({
      NODE_ENV: 'development',
      CORS_ORIGIN: 'http://localhost:3000',
      COOKIE_SAME_SITE: 'strict',
    });
    expect(explicitStrict.cookieSameSite).toBe('strict');
    expect(explicitStrict.cookieSecure).toBe(false);
  });
});

describe('Origin-based CSRF protection', () => {
  it('allows cookie-authenticated state-changing requests with an allowed Origin and rejects missing/null/untrusted/malformed Origins', async () => {
    const { dbClient, calls } = makeDbMock([
      ...clearCartRules(),
      {
        match: (sql) => sql.includes('UPDATE "CartItem"'),
        respond: () => [{ id: CART_ITEM_ID }],
      },
      {
        match: (sql) => sql.includes('FROM "CartItem"') && sql.includes('JOIN "Cart"'),
        respond: () => [{ id: CART_ITEM_ID, cartId: CART_ID }],
      },
    ]);

    const app = createApp({ env: makeEnv(), dbClient });
    const cookie = `${SESSION_COOKIE_NAME}=valid_cookie_token_123456`;

    // Untrusted Origin -> 403 before DB
    const untrusted = await request(app)
      .delete('/api/v1/cart')
      .set('Origin', 'https://attacker.example')
      .set('Cookie', cookie);
    expect(untrusted.status).toBe(403);

    // Null Origin -> 403 before DB (even if Referer looks valid)
    const nullOrigin = await request(app)
      .delete('/api/v1/cart')
      .set('Origin', 'null')
      .set('Referer', 'https://nexora.vercel.app/cart')
      .set('Cookie', cookie);
    expect(nullOrigin.status).toBe(403);

    // Empty Origin -> 403 before DB
    const emptyOrigin = await request(app)
      .delete('/api/v1/cart')
      .set('Origin', '')
      .set('Referer', 'https://nexora.vercel.app/cart')
      .set('Cookie', cookie);
    expect(emptyOrigin.status).toBe(403);

    // Malformed Origin (contains path) -> 403 before DB
    const pathOrigin = await request(app)
      .delete('/api/v1/cart')
      .set('Origin', 'https://nexora.vercel.app/cart')
      .set('Cookie', cookie);
    expect(pathOrigin.status).toBe(403);

    // Missing Origin and Referer -> 403 CSRF_ORIGIN_REQUIRED before DB
    const missingOrigin = await request(app)
      .delete('/api/v1/cart')
      .set('Cookie', cookie);
    expect(missingOrigin.status).toBe(403);
    expect(missingOrigin.body.error.code).toBe('CSRF_ORIGIN_REQUIRED');

    // Sec-Fetch-Site: cross-site -> 403 before DB
    const crossSiteMeta = await request(app)
      .delete('/api/v1/cart')
      .set('Sec-Fetch-Site', 'cross-site')
      .set('Referer', 'https://nexora.vercel.app/cart')
      .set('Cookie', cookie);
    expect(crossSiteMeta.status).toBe(403);

    // Untrusted Referer fallback -> 403 before DB
    const badReferer = await request(app)
      .delete('/api/v1/cart')
      .set('Referer', 'https://evil.example/form')
      .set('Cookie', cookie);
    expect(badReferer.status).toBe(403);
    expect(badReferer.body.error.code).toBe('CSRF_ORIGIN_FORBIDDEN');

    expect(calls).toHaveLength(0);

    // Allowed browser Origin passes cookie mutation
    const allowedOrigin = await request(app)
      .delete('/api/v1/cart')
      .set('Origin', 'https://nexora.vercel.app')
      .set('Cookie', cookie);
    expect(allowedOrigin.status).toBe(200);

    // Allowed Referer fallback passes when Origin is absent
    const allowedReferer = await request(app)
      .delete('/api/v1/cart')
      .set('Referer', 'https://nexora.vercel.app/cart')
      .set('Cookie', cookie);
    expect(allowedReferer.status).toBe(200);
  });

  it('protects login, register, and logout against missing/null/untrusted origins and dummy Bearer headers', async () => {
    const passwordHash = await hashPassword('CorrectHorseBattery99');
    const now = new Date();
    const { dbClient, calls } = makeDbMock([
      {
        match: (sql) => sql.includes('WITH inserted_user AS'),
        respond: (_sql, params) => [
          {
            id: params[0],
            name: params[1],
            email: params[2],
            role: 'CUSTOMER',
            status: 'ACTIVE',
            emailVerifiedAt: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      {
        match: (sql) => sql.includes('FROM "User"') && sql.includes('WHERE "email"'),
        respond: () => [
          {
            id: CUSTOMER_ID,
            name: 'Ada',
            email: 'ada@example.com',
            passwordHash,
            role: 'CUSTOMER',
            status: 'ACTIVE',
            emailVerifiedAt: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      {
        match: (sql) => sql.includes('INSERT INTO "Session"'),
        respond: () => 1,
      },
      {
        match: (sql) => sql.includes('UPDATE "Session"') && sql.includes('"revokedAt" = NOW()'),
        respond: () => 1,
      },
    ]);

    const app = createApp({ env: makeEnv(), dbClient });
    const cookie = `${SESSION_COOKIE_NAME}=valid_cookie_token_123456`;

    // Missing Origin on register, login, logout
    expect(
      (
        await request(app).post('/api/v1/auth/register').send({
          name: 'Ada',
          email: 'ada@example.com',
          password: 'CorrectHorseBattery99',
        })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app).post('/api/v1/auth/login').send({
          email: 'ada@example.com',
          password: 'CorrectHorseBattery99',
        })
      ).status
    ).toBe(403);
    expect(
      (await request(app).post('/api/v1/auth/logout').set('Cookie', cookie)).status
    ).toBe(403);

    // Null and untrusted origins on auth routes
    expect(
      (
        await request(app)
          .post('/api/v1/auth/login')
          .set('Origin', 'null')
          .send({ email: 'ada@example.com', password: 'CorrectHorseBattery99' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/register')
          .set('Origin', 'https://attacker.example')
          .send({ name: 'Ada', email: 'ada@example.com', password: 'CorrectHorseBattery99' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/logout')
          .set('Origin', 'https://attacker.example')
          .set('Cookie', cookie)
      ).status
    ).toBe(403);

    // Dummy Authorization: Bearer header must NOT exempt login, register, or cookie logout
    expect(
      (
        await request(app)
          .post('/api/v1/auth/login')
          .set('Authorization', 'Bearer dummy_server_token_123456')
          .send({ email: 'ada@example.com', password: 'CorrectHorseBattery99' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/register')
          .set('Authorization', 'Bearer dummy_server_token_123456')
          .send({ name: 'Ada', email: 'ada@example.com', password: 'CorrectHorseBattery99' })
      ).status
    ).toBe(403);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/logout')
          .set('Authorization', 'Bearer dummy_server_token_123456')
          .set('Cookie', cookie)
      ).status
    ).toBe(403);

    expect(calls).toHaveLength(0);

    // Allowed Origin succeeds for register, login, and logout
    const regOk = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', 'https://nexora.vercel.app')
      .send({
        name: 'Ada',
        email: 'ada@example.com',
        password: 'CorrectHorseBattery99',
      });
    expect(regOk.status).toBe(201);
    expect(regOk.headers['set-cookie']?.[0]).toContain('SameSite=Lax');

    const loginOk = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://nexora.vercel.app')
      .send({
        email: 'ada@example.com',
        password: 'CorrectHorseBattery99',
      });
    expect(loginOk.status).toBe(200);

    const logoutOk = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'https://nexora.vercel.app')
      .set('Cookie', cookie);
    expect(logoutOk.status).toBe(200);
  });

  it('never exempts cookie-carrying requests even when an Authorization Bearer header is present', async () => {
    const { dbClient, calls } = makeDbMock(clearCartRules());
    const app = createApp({ env: makeEnv(), dbClient });

    const mixedRes = await request(app)
      .post('/api/v1/cart/items')
      .set('Cookie', `${SESSION_COOKIE_NAME}=cookie_token_12345678`)
      .set('Authorization', 'Bearer bearer_token_12345678')
      .send({ variantId: VARIANT_ID, quantity: 1 });

    expect(mixedRes.status).toBe(403);
    expect(mixedRes.body.error.code).toBe('CSRF_ORIGIN_REQUIRED');
    expect(calls).toHaveLength(0);
  });

  it('preserves cookie-free server-to-server Bearer integrations while still rejecting untrusted Origins', async () => {
    const { dbClient } = makeDbMock(clearCartRules());
    const app = createApp({ env: makeEnv(), dbClient });

    const bearerWithoutOrigin = await request(app)
      .delete('/api/v1/cart')
      .set('Authorization', 'Bearer server_to_server_token_12345');
    expect(bearerWithoutOrigin.status).toBe(200);

    const bearerWithUntrustedOrigin = await request(app)
      .delete('/api/v1/cart')
      .set('Authorization', 'Bearer server_to_server_token_12345')
      .set('Origin', 'https://attacker.example');
    expect(bearerWithUntrustedOrigin.status).toBe(403);
  });

  it('exempts POST /api/v1/webhooks/razorpay from browser CSRF and still enforces mandatory HMAC signature validation', async () => {
    const { dbClient, calls } = makeDbMock([
      {
        match: (sql) => sql.includes('SELECT NOW()'),
        respond: () => [{ now: new Date() }],
      },
      {
        match: (sql) => sql.includes('INSERT INTO "PaymentWebhookEvent"'),
        respond: () => [{ id: '88888888-8888-4888-8888-888888888888' }],
      },
      {
        match: (sql) => sql.includes('FROM "Payment"') && sql.includes('"providerOrderId"'),
        respond: () => [],
      },
      {
        match: (sql) => sql.includes('UPDATE "PaymentWebhookEvent"'),
        respond: () => 1,
      },
    ]);
    const app = createApp({ env: makeEnv(), dbClient });

    const payload = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_1',
            order_id: 'order_1',
            amount: 11800,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    });

    // Missing/invalid signature -> 401 from Razorpay HMAC verification, NOT 403 CSRF
    const invalidSigRes = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', '0'.repeat(64))
      .send(payload);
    expect(invalidSigRes.status).toBe(401);
    expect(invalidSigRes.body.error.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    expect(calls).toHaveLength(0);

    // Valid raw-body signature without Origin/Referer/Cookie succeeds
    const validSig = createHmac('sha256', WEBHOOK_SECRET).update(payload).digest('hex');
    const validSigRes = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', validSig)
      .set('x-razorpay-event-id', 'evt_csrf_test_1')
      .send(payload);
    expect(validSigRes.status).toBe(200);
    expect(validSigRes.body.data.received).toBe(true);
    expect(validSigRes.body.data.outcome).toBe('FAILED_VALIDATION');
  });
});
