import { describe, expect, it } from 'vitest';
import request from 'supertest';
import type { InteractiveTransactionOptions, InteractiveTransactionRunner, PrismaClient, TransactionClient } from '@nexora/db';
import { createApp } from '../src/app';
import { parseEnv } from '../src/config/env';
import { hashSessionToken, SESSION_COOKIE_NAME } from '../src/middleware/auth';
import { hashPassword, verifyPassword } from '../src/utils/password';

const ADMIN_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CUSTOMER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const OTHER_USER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SESSION_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ADDRESS_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const CATEGORY_ID = '11111111-1111-4111-8111-111111111111';
const PRODUCT_ID = '22222222-2222-4222-8222-222222222222';
const VARIANT_ID = '33333333-3333-4333-8333-333333333333';
const ORDER_ID = '44444444-4444-4444-8444-444444444444';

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

function makeTestEnv(nodeEnv: 'test' | 'production' = 'test') {
  return parseEnv({
    NODE_ENV: nodeEnv,
    PORT: '4000',
    CORS_ORIGIN: 'http://localhost:3000',
    LOG_LEVEL: 'error',
  });
}

describe('password hashing utility', () => {
  it('hashes with scrypt and verifies cleanly in constant time without leaking plaintext', async () => {
    const hash = await hashPassword('StrongPass!2026');
    expect(hash.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(hash).not.toContain('StrongPass!2026');

    expect(await verifyPassword('StrongPass!2026', hash)).toBe(true);
    expect(await verifyPassword('WrongPass!2026', hash)).toBe(false);
    expect(await verifyPassword('StrongPass!2026', 'malformed-hash')).toBe(false);
  });
});

describe('M4 Phase A — Auth & RBAC HTTP endpoints', () => {
  it('registers user, sets HttpOnly cookie, and omits passwordHash and raw token from body', async () => {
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
    ]);

    const app = createApp({ env: makeTestEnv('production'), dbClient });
    const res = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', 'http://localhost:3000')
      .send({
        name: 'Ada Lovelace',
        email: 'Ada@Example.com',
        password: 'CorrectHorseBattery99',
      });

    expect(res.status).toBe(201);
    expect(res.body.data.user).toMatchObject({
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      role: 'CUSTOMER',
      status: 'ACTIVE',
    });
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.sessionToken).toBeUndefined();
    expect(res.body.data.token).toBeUndefined();

    const setCookie = res.headers['set-cookie']?.[0] ?? '';
    expect(setCookie).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');

    const storedHash = calls[0]!.params[5] as string;
    const rawCookieToken = decodeURIComponent(
      setCookie.split(';')[0]!.split('=').slice(1).join('=')
    );
    expect(storedHash).toBe(hashSessionToken(rawCookieToken));
    expect(storedHash).not.toBe(rawCookieToken);
  });

  it('logs in valid user, rejects invalid credentials with 401, and revokes session on logout', async () => {
    const storedHash = await hashPassword('MySecretPass#1');
    const now = new Date();
    let revoked = false;

    const { dbClient } = makeDbMock([
      {
        match: (sql) => sql.includes('FROM "User"') && sql.includes('WHERE "email"'),
        respond: (_sql, params) =>
          params[0] === 'ada@example.com'
            ? [
                {
                  id: CUSTOMER_ID,
                  name: 'Ada',
                  email: 'ada@example.com',
                  passwordHash: storedHash,
                  role: 'CUSTOMER',
                  status: 'ACTIVE',
                  emailVerifiedAt: null,
                  createdAt: now,
                  updatedAt: now,
                },
              ]
            : [],
      },
      {
        match: (sql) => sql.includes('INSERT INTO "Session"'),
        respond: () => 1,
      },
      {
        match: (sql) => sql.includes('UPDATE "Session"') && sql.includes('"revokedAt" = NOW()'),
        respond: () => {
          revoked = true;
          return 1;
        },
      },
      {
        match: (sql) => sql.includes('FROM "Session" s') && sql.includes('JOIN "User" u'),
        respond: () => [
          {
            sessionId: SESSION_ID,
            userId: CUSTOMER_ID,
            role: 'CUSTOMER',
            userStatus: 'ACTIVE',
            revokedAt: revoked ? new Date() : null,
            expiresAt: new Date(Date.now() + 3600_000),
          },
        ],
      },
      {
        match: (sql) => sql.includes('UPDATE "Session" SET "lastUsedAt"'),
        respond: () => 1,
      },
      {
        match: (sql) => sql.includes('FROM "User"') && sql.includes('WHERE "id" = $1::uuid'),
        respond: () => [
          {
            id: CUSTOMER_ID,
            name: 'Ada',
            email: 'ada@example.com',
            role: 'CUSTOMER',
            status: 'ACTIVE',
            emailVerifiedAt: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
    ]);

    const app = createApp({ env: makeTestEnv('test'), dbClient });

    const badLogin = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:3000')
      .send({
        email: 'ada@example.com',
        password: 'WrongPassword!',
      });
    expect(badLogin.status).toBe(401);
    expect(badLogin.body.error.code).toBe('INVALID_CREDENTIALS');

    const okLogin = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:3000')
      .send({
        email: 'ada@example.com',
        password: 'MySecretPass#1',
      });
    expect(okLogin.status).toBe(200);
    const cookieHeader = okLogin.headers['set-cookie']?.[0]!.split(';')[0]!;

    const meRes = await request(app).get('/api/v1/auth/me').set('Cookie', cookieHeader);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.email).toBe('ada@example.com');
    expect(meRes.body.data.user.passwordHash).toBeUndefined();

    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', cookieHeader);
    expect(logoutRes.status).toBe(200);
    expect(revoked).toBe(true);
    expect(logoutRes.headers['set-cookie']?.[0]).toContain(`${SESSION_COOKIE_NAME}=;`);

    const afterLogoutMe = await request(app).get('/api/v1/auth/me').set('Cookie', cookieHeader);
    expect(afterLogoutMe.status).toBe(401);
    expect(afterLogoutMe.body.error.code).toBe('SESSION_INVALID');
  });

  it('enforces requireRole("ADMIN") on admin routes', async () => {
    const { dbClient } = makeDbMock([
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
    ]);

    const app = createApp({ env: makeTestEnv(), dbClient });
    const res = await request(app)
      .post('/api/v1/admin/categories')
      .set('Authorization', 'Bearer customer_valid_token_12345')
      .send({ name: 'Keyboards', slug: 'keyboards' });

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
  });
});

describe('M4 Phase B — Address CRUD HTTP endpoints', () => {
  it('enforces ownership on PATCH/DELETE and validates payloads', async () => {
    const { dbClient } = makeDbMock([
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
      {
        match: (sql) => sql.includes('FROM "Address"') && sql.includes('FOR UPDATE'),
        respond: () => [
          {
            id: ADDRESS_ID,
            userId: OTHER_USER_ID,
            recipientName: 'Other User',
            phone: '+919999999999',
            addressLine1: '12 Oak St',
            addressLine2: null,
            city: 'Bengaluru',
            state: 'KA',
            postalCode: '560001',
            country: 'IN',
            isDefault: false,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      },
    ]);

    const app = createApp({ env: makeTestEnv(), dbClient });

    const unauth = await request(app).get('/api/v1/addresses');
    expect(unauth.status).toBe(401);

    const invalidCreate = await request(app)
      .post('/api/v1/addresses')
      .set('Authorization', 'Bearer valid_customer_token_1234')
      .send({ recipientName: '' });
    expect(invalidCreate.status).toBe(400);
    expect(invalidCreate.body.error.code).toBe('INVALID_ADDRESS_INPUT');

    const crossPatch = await request(app)
      .patch(`/api/v1/addresses/${ADDRESS_ID}`)
      .set('Authorization', 'Bearer valid_customer_token_1234')
      .send({ city: 'Mumbai' });
    expect(crossPatch.status).toBe(403);

    const crossDelete = await request(app)
      .delete(`/api/v1/addresses/${ADDRESS_ID}`)
      .set('Authorization', 'Bearer valid_customer_token_1234');
    expect(crossDelete.status).toBe(403);
  });
});

describe('M4 Phase C — Public Catalog HTTP endpoints', () => {
  it('returns active categories, paginated active products, and rejects excessive limit', async () => {
    const now = new Date();
    const { dbClient } = makeDbMock([
      {
        match: (sql) => sql.includes('FROM "Category" c') && sql.includes('WHERE c."isActive" = true'),
        respond: () => [
          {
            id: CATEGORY_ID,
            parentId: null,
            name: 'Keyboards',
            slug: 'keyboards',
            description: 'Mechanical boards',
            productCount: 1,
          },
        ],
      },
      {
        match: (sql) => sql.includes('COUNT(*) OVER()::int AS "totalCount"'),
        respond: () => [
          {
            id: PRODUCT_ID,
            name: 'Nexora K1',
            slug: 'nexora-k1',
            description: 'Gasket board',
            brand: 'NEXORA',
            createdAt: now,
            categoryId: CATEGORY_ID,
            categoryName: 'Keyboards',
            categorySlug: 'keyboards',
            imageUrl: 'https://images.nexora.example/k1.jpg',
            imageAltText: 'Nexora K1',
            defaultVariantId: VARIANT_ID,
            defaultVariantSku: 'NXR-K1',
            defaultVariantName: 'Charcoal',
            defaultVariantAttributes: { layout: '75%' },
            defaultVariantPrice: '8499.00',
            defaultVariantCompareAtPrice: '9999.00',
            defaultVariantOnHand: 10,
            defaultVariantReserved: 3,
            totalCount: 1,
          },
        ],
      },
      {
        match: (sql) => sql.includes('FROM "Product" p') && sql.includes('WHERE p."slug" = $1'),
        respond: () => [],
      },
    ]);

    const app = createApp({ env: makeTestEnv(), dbClient });

    const cats = await request(app).get('/api/v1/categories');
    expect(cats.status).toBe(200);
    expect(cats.body.data).toHaveLength(1);

    const prods = await request(app).get('/api/v1/products?q=k1&sort=price_asc&page=1&limit=10');
    expect(prods.status).toBe(200);
    expect(prods.body.data.pagination).toEqual({
      page: 1,
      limit: 10,
      total: 1,
      totalPages: 1,
    });
    expect(prods.body.data.items[0].defaultVariant.availableStock).toBe(7);

    const tooMany = await request(app).get('/api/v1/products?limit=999');
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error.code).toBe('INVALID_CATALOG_QUERY');

    const missingProduct = await request(app).get('/api/v1/products/draft-hidden-slug');
    expect(missingProduct.status).toBe(404);
  });
});

describe('M4 Phase D — Minimal Admin HTTP endpoints', () => {
  it('validates stock receipts and blocks invalid order status transitions', async () => {
    const { dbClient } = makeDbMock([
      {
        match: (sql) => sql.includes('FROM "Session" s') && sql.includes('JOIN "User" u'),
        respond: () => [
          {
            sessionId: SESSION_ID,
            userId: ADMIN_ID,
            role: 'ADMIN',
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
      {
        match: (sql) => sql.includes('SELECT NOW() AS "now"'),
        respond: () => [{ now: new Date() }],
      },
      {
        match: (sql) => sql.includes('FROM "Order"') && sql.includes('FOR UPDATE'),
        respond: () => [
          {
            id: ORDER_ID,
            orderNumber: 'NXR-2026-0001',
            status: 'PENDING_PAYMENT',
            cancellationReason: null,
            confirmedAt: null,
            cancelledAt: null,
          },
        ],
      },
      {
        match: (sql) => sql.includes('FROM "Order" o') && sql.includes('JOIN "User" u'),
        respond: () => [
          {
            id: ORDER_ID,
            orderNumber: 'NXR-2026-0001',
            status: 'CONFIRMED',
            cancellationReason: null,
            expiresAt: null,
            confirmedAt: new Date(),
            cancelledAt: null,
            createdAt: new Date(),
            currency: 'INR',
            subtotal: '1000.00',
            discountTotal: '0.00',
            shippingTotal: '0.00',
            taxTotal: '180.00',
            grandTotal: '1180.00',
            customerId: CUSTOMER_ID,
            customerName: 'Ada',
            customerEmail: 'ada@example.com',
            recipientName: 'Ada',
            recipientPhone: '+919999999999',
            addressLine1: '1 Main St',
            addressLine2: null,
            city: 'Bengaluru',
            state: 'KA',
            postalCode: '560001',
            country: 'IN',
          },
        ],
      },
      {
        match: (sql) => sql.includes('FROM "OrderItem"'),
        respond: () => [],
      },
      {
        match: (sql) => sql.includes('FROM "Payment"'),
        respond: () => [
          {
            id: '55555555-5555-4555-8555-555555555555',
            provider: 'RAZORPAY',
            providerOrderId: 'order_rzp_1',
            providerPaymentId: 'pay_rzp_1',
            amount: '1180.00',
            currency: 'INR',
            status: 'SUCCEEDED',
            settlementRole: 'PRIMARY',
            createdAt: new Date(),
          },
        ],
      },
    ]);

    const app = createApp({ env: makeTestEnv(), dbClient });

    const badReceipt = await request(app)
      .post(`/api/v1/admin/inventory/${VARIANT_ID}/receipt`)
      .set('Authorization', 'Bearer admin_valid_token_12345')
      .send({ quantity: 0 });
    expect(badReceipt.status).toBe(400);

    const invalidTransition = await request(app)
      .patch(`/api/v1/admin/orders/${ORDER_ID}/status`)
      .set('Authorization', 'Bearer admin_valid_token_12345')
      .send({ status: 'SHIPPED' });
    expect(invalidTransition.status).toBe(409);
    expect(invalidTransition.body.error.code).toBe('INVALID_ORDER_STATUS_TRANSITION');

    const orderDetail = await request(app)
      .get(`/api/v1/admin/orders/${ORDER_ID}`)
      .set('Authorization', 'Bearer admin_valid_token_12345');
    expect(orderDetail.status).toBe(200);
    expect(orderDetail.body.data.customer.email).toBe('ada@example.com');
    expect(orderDetail.body.data.payments[0].status).toBe('SUCCEEDED');
  });
});
