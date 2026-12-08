import { randomUUID } from 'node:crypto';
import { Prisma, type InteractiveTransactionRunner, type TransactionClient } from '@nexora/db';
import { describe, expect, it, vi } from 'vitest';
import { AppError } from '../src/middleware/errorHandler';
import { mapDbErrorToAppError, rethrowMappedDbError } from '../src/services/dbErrors';
import {
  acquireIdempotencyKeyInTx,
  completeIdempotencyKeyInTx,
  computeRequestHash,
} from '../src/services/idempotency.service';
import {
  MAX_EXPIRATION_BATCH_LIMIT,
  expireStaleReservationsInTx,
  releaseInventoryReservation,
  releaseReservationInTx,
  reserveInventory,
  reserveInventoryInTx,
} from '../src/services/inventoryReservation.service';

interface MockSqlRule {
  match: RegExp;
  handle: (sql: string, params: unknown[]) => unknown;
}

function makeMockTx(rules: MockSqlRule[]) {
  const executedSql: Array<{ sql: string; params: unknown[] }> = [];

  const dispatch = async (sql: string, params: unknown[]) => {
    executedSql.push({ sql, params });
    for (const rule of rules) {
      if (rule.match.test(sql)) {
        return rule.handle(sql, params);
      }
    }
    throw new Error(`Unexpected SQL in mock tx: ${sql}`);
  };

  const tx = {
    $queryRawUnsafe: vi.fn(dispatch),
    $executeRawUnsafe: vi.fn(dispatch),
  } as unknown as TransactionClient & {
    $queryRawUnsafe: ReturnType<typeof vi.fn>;
    $executeRawUnsafe: ReturnType<typeof vi.fn>;
  };

  return { tx, executedSql };
}

function makePrismaKnownError(code: string, message: string, meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: '6.19.3',
    meta,
  });
}

describe('dbErrors mapper', () => {
  it.each([
    ['40001 via P2010', makePrismaKnownError('P2010', 'serialization', { code: '40001' }), 503, 'TRANSIENT_CONFLICT_EXHAUSTED'],
    ['40P01 via P2010', makePrismaKnownError('P2010', 'deadlock', { code: '40P01' }), 503, 'TRANSIENT_CONFLICT_EXHAUSTED'],
    ['P2034 write conflict', makePrismaKnownError('P2034', 'write conflict'), 503, 'TRANSIENT_CONFLICT_EXHAUSTED'],
    ['23505 unique', makePrismaKnownError('P2010', 'dup', { code: '23505' }), 409, 'RESOURCE_CONFLICT'],
    ['P2002 unique', makePrismaKnownError('P2002', 'dup'), 409, 'RESOURCE_CONFLICT'],
    ['23503 fk', makePrismaKnownError('P2010', 'fk', { code: '23503' }), 409, 'FOREIGN_KEY_CONFLICT'],
    ['P2003 fk', makePrismaKnownError('P2003', 'fk'), 409, 'FOREIGN_KEY_CONFLICT'],
    ['23514 check', makePrismaKnownError('P2010', 'chk', { code: '23514' }), 422, 'CONSTRAINT_VIOLATION'],
    ['P0001 trigger', makePrismaKnownError('P2010', 'trigger', { code: 'P0001' }), 409, 'DATABASE_RULE_VIOLATION'],
    ['P2028 generic', makePrismaKnownError('P2028', 'timeout'), 503, 'TRANSACTION_UNAVAILABLE'],
  ])('maps %s to expected AppError', (_label, rawError, expectedStatus, expectedCode) => {
    const mapped = mapDbErrorToAppError(rawError);
    expect(mapped).toBeInstanceOf(AppError);
    expect(mapped?.statusCode).toBe(expectedStatus);
    expect(mapped?.code).toBe(expectedCode);
  });

  it('preserves AppError and rethrows unrecognized errors untouched', () => {
    const appErr = new AppError(409, 'INSUFFICIENT_STOCK', 'Short');
    const unknown = new Error('Socket hangup');

    expect(mapDbErrorToAppError(appErr)).toBe(appErr);
    expect(mapDbErrorToAppError(unknown)).toBeNull();
    expect(() => rethrowMappedDbError(unknown)).toThrow(unknown);
  });
});

describe('idempotency.service', () => {
  it('produces identical SHA-256 hashes regardless of object property order', () => {
    const h1 = computeRequestHash({ orderId: 'o1', ttlSeconds: 900, orderItemIds: ['a', 'b'] });
    const h2 = computeRequestHash({ ttlSeconds: 900, orderItemIds: ['a', 'b'], orderId: 'o1' });
    expect(h1).toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('replays unexpired COMPLETED key without resetting it', async () => {
    const now = new Date('2026-12-04T10:00:00.000Z');
    const hash = computeRequestHash({ orderId: 'o1' });
    const { tx, executedSql } = makeMockTx([
      { match: /^INSERT INTO "IdempotencyKey"/, handle: () => [] },
      {
        match: /^SELECT[\s\S]*FROM "IdempotencyKey"/,
        handle: () => [
          {
            id: randomUUID(),
            requestHash: hash,
            status: 'COMPLETED',
            statusCode: 201,
            response: { ok: true },
            expiresAt: new Date('2026-12-04T11:00:00.000Z'),
          },
        ],
      },
    ]);

    const res = await acquireIdempotencyKeyInTx(tx, {
      userId: randomUUID(),
      scope: 'inventory:reserve',
      key: 'k1',
      requestHash: hash,
      now,
    });

    expect(res).toEqual({ kind: 'replay', statusCode: 201, response: { ok: true } });
    expect(executedSql.some((q) => q.sql.startsWith('UPDATE "IdempotencyKey"'))).toBe(false);
  });

  it('rejects unexpired and expired keys when requestHash mismatches without resetting', async () => {
    const now = new Date('2026-12-04T10:00:00.000Z');
    const storedHash = computeRequestHash({ orderId: 'o1' });
    const differentHash = computeRequestHash({ orderId: 'o2' });

    for (const expiresAt of [
      new Date('2026-12-04T11:00:00.000Z'),
      new Date('2026-12-04T09:00:00.000Z'),
    ]) {
      const { tx, executedSql } = makeMockTx([
        { match: /^INSERT INTO "IdempotencyKey"/, handle: () => [] },
        {
          match: /^SELECT[\s\S]*FROM "IdempotencyKey"/,
          handle: () => [
            {
              id: randomUUID(),
              requestHash: storedHash,
              status: 'COMPLETED',
              statusCode: 201,
              response: { ok: true },
              expiresAt,
            },
          ],
        },
      ]);

      await expect(
        acquireIdempotencyKeyInTx(tx, {
          userId: randomUUID(),
          scope: 'inventory:reserve',
          key: 'k1',
          requestHash: differentHash,
          now,
        })
      ).rejects.toMatchObject({ statusCode: 422, code: 'IDEMPOTENCY_KEY_MISMATCH' });

      expect(executedSql.some((q) => q.sql.includes('UPDATE "IdempotencyKey"'))).toBe(false);
    }
  });

  it('resets and reuses expired key when requestHash matches', async () => {
    const now = new Date('2026-12-04T10:00:00.000Z');
    const hash = computeRequestHash({ orderId: 'o1' });
    const recordId = randomUUID();
    const { tx, executedSql } = makeMockTx([
      { match: /^INSERT INTO "IdempotencyKey"/, handle: () => [] },
      {
        match: /^SELECT[\s\S]*FROM "IdempotencyKey"/,
        handle: () => [
          {
            id: recordId,
            requestHash: hash,
            status: 'COMPLETED',
            statusCode: 201,
            response: { stale: true },
            expiresAt: new Date('2026-12-04T10:00:00.000Z'),
          },
        ],
      },
      { match: /^UPDATE "IdempotencyKey"/, handle: () => 1 },
    ]);

    const res = await acquireIdempotencyKeyInTx(tx, {
      userId: randomUUID(),
      scope: 'inventory:reserve',
      key: 'k1',
      requestHash: hash,
      now,
    });

    expect(res).toEqual({ kind: 'acquired', recordId });
    expect(executedSql.some((q) => q.sql.includes(`"status" = 'IN_PROGRESS'`))).toBe(true);
  });

  it('rejects unexpired IN_PROGRESS or FAILED idempotency records', async () => {
    const now = new Date('2026-12-04T10:00:00.000Z');
    const hash = computeRequestHash({ orderId: 'o1' });

    for (const [status, code] of [
      ['IN_PROGRESS', 'IDEMPOTENCY_IN_PROGRESS'],
      ['FAILED', 'IDEMPOTENCY_KEY_FAILED'],
    ] as const) {
      const { tx } = makeMockTx([
        { match: /^INSERT INTO "IdempotencyKey"/, handle: () => [] },
        {
          match: /^SELECT[\s\S]*FROM "IdempotencyKey"/,
          handle: () => [
            {
              id: randomUUID(),
              requestHash: hash,
              status,
              statusCode: null,
              response: null,
              expiresAt: new Date('2026-12-04T10:05:00.000Z'),
            },
          ],
        },
      ]);

      await expect(
        acquireIdempotencyKeyInTx(tx, {
          userId: randomUUID(),
          scope: 'inventory:reserve',
          key: 'k1',
          requestHash: hash,
          now,
        })
      ).rejects.toMatchObject({ statusCode: 409, code });
    }
  });

  it('rejects invalid statusCode in completeIdempotencyKeyInTx', async () => {
    const { tx } = makeMockTx([]);
    await expect(
      completeIdempotencyKeyInTx(tx, {
        recordId: randomUUID(),
        statusCode: 99,
        response: {},
        now: new Date(),
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_STATUS_CODE' });
  });
});

describe('inventoryReservation.service unit behavior', () => {
  it('validates input UUIDs, duplicate orderItemIds, TTL bounds, and expiration limits', async () => {
    const { tx } = makeMockTx([]);

    await expect(
      reserveInventoryInTx(tx, {
        actorUserId: 'not-a-uuid',
        actorRole: 'CUSTOMER',
        orderId: randomUUID(),
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_RESERVATION_INPUT' });

    const dupItemId = randomUUID();
    await expect(
      reserveInventoryInTx(tx, {
        actorUserId: randomUUID(),
        actorRole: 'CUSTOMER',
        orderId: randomUUID(),
        orderItemIds: [dupItemId, dupItemId],
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_RESERVATION_INPUT' });

    await expect(
      reserveInventoryInTx(tx, {
        actorUserId: randomUUID(),
        actorRole: 'CUSTOMER',
        orderId: randomUUID(),
        ttlSeconds: 10,
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_RESERVATION_INPUT' });

    await expect(
      expireStaleReservationsInTx(tx, { limit: MAX_EXPIRATION_BATCH_LIMIT + 1 })
    ).rejects.toMatchObject({ statusCode: 400, code: 'INVALID_EXPIRATION_LIMIT' });
  });

  it('enforces order ownership, PENDING_PAYMENT status, and non-null expiresAt', async () => {
    const orderId = randomUUID();
    const ownerId = randomUUID();
    const otherUserId = randomUUID();
    const now = new Date('2026-12-04T10:00:00.000Z');

    // Unauthorized customer
    {
      const { tx } = makeMockTx([
        {
          match: /FROM unnest[\s\S]*FROM "Order"/,
          handle: () => [
            { id: orderId, userId: ownerId, status: 'PENDING_PAYMENT', expiresAt: new Date('2026-12-04T10:30:00.000Z') },
          ],
        },
      ]);
      await expect(
        reserveInventoryInTx(tx, { actorUserId: otherUserId, actorRole: 'CUSTOMER', orderId, now })
      ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    }

    // Null expiresAt on PENDING_PAYMENT order must be rejected
    {
      const { tx } = makeMockTx([
        {
          match: /FROM unnest[\s\S]*FROM "Order"/,
          handle: () => [{ id: orderId, userId: ownerId, status: 'PENDING_PAYMENT', expiresAt: null }],
        },
      ]);
      await expect(
        reserveInventoryInTx(tx, { actorUserId: ownerId, actorRole: 'CUSTOMER', orderId, now })
      ).rejects.toMatchObject({ statusCode: 409, code: 'ORDER_MISSING_EXPIRY' });
    }

    // Non-PENDING_PAYMENT order rejected
    {
      const { tx } = makeMockTx([
        {
          match: /FROM unnest[\s\S]*FROM "Order"/,
          handle: () => [
            { id: orderId, userId: ownerId, status: 'CONFIRMED', expiresAt: new Date('2026-12-04T10:30:00.000Z') },
          ],
        },
      ]);
      await expect(
        reserveInventoryInTx(tx, { actorUserId: ownerId, actorRole: 'CUSTOMER', orderId, now })
      ).rejects.toMatchObject({ statusCode: 409, code: 'INVALID_ORDER_STATUS' });
    }
  });

  it('caps reservation expiresAt to Order.expiresAt and resolves quantity/variant from OrderItem', async () => {
    const ownerId = randomUUID();
    const orderId = randomUUID();
    const itemId1 = randomUUID();
    const itemId2 = randomUUID();
    const productId = randomUUID();
    const variantId1 = '11111111-1111-4111-8111-111111111111';
    const variantId2 = '22222222-2222-4222-8222-222222222222';
    const now = new Date('2026-12-04T10:00:00.000Z');
    const orderExpiry = new Date('2026-12-04T10:04:00.000Z'); // earlier than now + 900s (10:15)

    const { tx } = makeMockTx([
      {
        match: /FROM unnest[\s\S]*FROM "Order"/,
        handle: () => [{ id: orderId, userId: ownerId, status: 'PENDING_PAYMENT', expiresAt: orderExpiry }],
      },
      {
        match: /FROM "OrderItem"/,
        handle: () => [
          { id: itemId1, variantId: variantId2, quantity: 2 },
          { id: itemId2, variantId: variantId1, quantity: 3 },
        ],
      },
      {
        match: /SELECT DISTINCT pv\."productId"/,
        handle: () => [{ productId }],
      },
      {
        match: /FROM unnest[\s\S]*FROM "Product"/,
        handle: () => [{ id: productId, status: 'ACTIVE' }],
      },
      {
        match: /FROM unnest[\s\S]*FROM "ProductVariant"/,
        handle: () => [
          { id: variantId1, productId, isActive: true },
          { id: variantId2, productId, isActive: true },
        ],
      },
      {
        match: /FROM unnest[\s\S]*FROM "Inventory"/,
        handle: () => [
          { id: randomUUID(), variantId: variantId1, onHand: 10, reserved: 2 },
          { id: randomUUID(), variantId: variantId2, onHand: 5, reserved: 1 },
        ],
      },
      {
        match: /FROM "InventoryReservation"/,
        handle: () => [],
      },
      {
        match: /^UPDATE "Inventory"/,
        handle: () => [{ reserved: 5 }],
      },
      {
        match: /^INSERT INTO "InventoryReservation"/,
        handle: () => 1,
      },
    ]);

    const res = await reserveInventoryInTx(tx, {
      actorUserId: ownerId,
      actorRole: 'CUSTOMER',
      orderId,
      ttlSeconds: 900,
      now,
    });

    expect(res.expiresAt).toBe(orderExpiry.toISOString());
    expect(res.reservations).toHaveLength(2);
    expect(res.reservations[0]?.expiresAt).toBe(orderExpiry.toISOString());
    expect(res.reservations[1]?.expiresAt).toBe(orderExpiry.toISOString());
    expect(res.reservations.map((r) => r.variantId)).toEqual([variantId1, variantId2]);
  });

  it('rejects null OrderItem.variantId and missing OrderItem IDs', async () => {
    const ownerId = randomUUID();
    const orderId = randomUUID();
    const now = new Date('2026-12-04T10:00:00.000Z');
    const orderExpiry = new Date('2026-12-04T10:20:00.000Z');

    const { tx } = makeMockTx([
      {
        match: /FROM unnest[\s\S]*FROM "Order"/,
        handle: () => [{ id: orderId, userId: ownerId, status: 'PENDING_PAYMENT', expiresAt: orderExpiry }],
      },
      {
        match: /FROM "OrderItem"/,
        handle: () => [{ id: randomUUID(), variantId: null, quantity: 1 }],
      },
    ]);

    await expect(
      reserveInventoryInTx(tx, { actorUserId: ownerId, actorRole: 'CUSTOMER', orderId, now })
    ).rejects.toMatchObject({ statusCode: 409, code: 'ORDER_ITEM_VARIANT_UNAVAILABLE' });
  });

  it('returns idempotent success for already RELEASED and rejects CONFIRMED on release', async () => {
    const ownerId = randomUUID();
    const orderId = randomUUID();
    const reservationId = randomUUID();
    const variantId = randomUUID();
    const orderItemId = randomUUID();
    const now = new Date('2026-12-04T10:00:00.000Z');

    // Already RELEASED -> idempotent=true, no Inventory UPDATE
    {
      const { tx, executedSql } = makeMockTx([
        {
          match: /FROM "InventoryReservation" r[\s\S]*JOIN "OrderItem"/,
          handle: () => [{ id: reservationId, variantId, orderId }],
        },
        {
          match: /FROM unnest[\s\S]*FROM "Order"/,
          handle: () => [{ id: orderId, userId: ownerId, status: 'PENDING_PAYMENT', expiresAt: now }],
        },
        {
          match: /FROM unnest[\s\S]*FROM "Inventory"/,
          handle: () => [{ id: randomUUID(), variantId, onHand: 5, reserved: 0 }],
        },
        {
          match: /FROM unnest[\s\S]*FROM "InventoryReservation"/,
          handle: () => [{ id: reservationId, variantId, orderItemId, quantity: 2, status: 'RELEASED', expiresAt: now }],
        },
      ]);

      const rel = await releaseReservationInTx(tx, {
        actorUserId: ownerId,
        actorRole: 'CUSTOMER',
        reservationId,
        now,
      });

      expect(rel).toEqual({
        id: reservationId,
        orderItemId,
        variantId,
        quantity: 2,
        status: 'RELEASED',
        idempotent: true,
      });
      expect(executedSql.some((q) => q.sql.startsWith('UPDATE "Inventory"'))).toBe(false);
    }

    // CONFIRMED -> 409 RESERVATION_ALREADY_CONFIRMED
    {
      const { tx } = makeMockTx([
        {
          match: /FROM "InventoryReservation" r[\s\S]*JOIN "OrderItem"/,
          handle: () => [{ id: reservationId, variantId, orderId }],
        },
        {
          match: /FROM unnest[\s\S]*FROM "Order"/,
          handle: () => [{ id: orderId, userId: ownerId, status: 'CONFIRMED', expiresAt: now }],
        },
        {
          match: /FROM unnest[\s\S]*FROM "Inventory"/,
          handle: () => [{ id: randomUUID(), variantId, onHand: 5, reserved: 0 }],
        },
        {
          match: /FROM unnest[\s\S]*FROM "InventoryReservation"/,
          handle: () => [{ id: reservationId, variantId, orderItemId, quantity: 2, status: 'CONFIRMED', expiresAt: now }],
        },
      ]);

      await expect(
        releaseReservationInTx(tx, {
          actorUserId: ownerId,
          actorRole: 'CUSTOMER',
          reservationId,
          now,
        })
      ).rejects.toMatchObject({ statusCode: 409, code: 'RESERVATION_ALREADY_CONFIRMED' });
    }
  });

  it('expireStaleReservationsInTx skips concurrently non-ACTIVE rows and obeys lock hierarchy', async () => {
    const now = new Date('2026-12-04T10:00:00.000Z');
    const r1 = '11111111-1111-4111-8111-111111111111';
    const r2 = '22222222-2222-4222-8222-222222222222';
    const v1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const o1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

    const { tx, executedSql } = makeMockTx([
      {
        match: /SELECT r\."id"::text AS "id", r\."variantId"::text AS "variantId", oi\."orderId"/,
        handle: () => [
          { id: r2, variantId: v1, orderId: o1 },
          { id: r1, variantId: v1, orderId: o1 },
        ],
      },
      {
        match: /FROM unnest[\s\S]*FROM "Order"/,
        handle: () => [{ id: o1, userId: randomUUID(), status: 'PENDING_PAYMENT', expiresAt: now }],
      },
      {
        match: /FROM unnest[\s\S]*FROM "Inventory"/,
        handle: () => [{ id: randomUUID(), variantId: v1, onHand: 10, reserved: 2 }],
      },
      {
        match: /FROM unnest[\s\S]*FROM "InventoryReservation"/,
        // r1 was concurrently released while waiting for locks; only r2 remains ACTIVE and expired
        handle: () => [
          { id: r1, variantId: v1, orderItemId: randomUUID(), quantity: 3, status: 'RELEASED', expiresAt: new Date('2026-12-04T09:50:00.000Z') },
          { id: r2, variantId: v1, orderItemId: randomUUID(), quantity: 2, status: 'ACTIVE', expiresAt: new Date('2026-12-04T09:55:00.000Z') },
        ],
      },
      {
        match: /^UPDATE "InventoryReservation"/,
        handle: () => 1,
      },
      {
        match: /^UPDATE "Inventory"/,
        handle: () => [{ reserved: 0 }],
      },
    ]);

    const res = await expireStaleReservationsInTx(tx, { now, limit: 100 });
    expect(res).toEqual({
      expiredCount: 1,
      expiredReservationIds: [r2],
      releasedByVariant: [{ variantId: v1, quantityReleased: 2 }],
    });

    // Verify lock order: candidate read -> Order -> Inventory -> InventoryReservation -> updates
    const lockOrderIndices = [
      executedSql.findIndex((q) => q.sql.includes('FROM "InventoryReservation" r')),
      executedSql.findIndex((q) => q.sql.includes('FROM "Order"')),
      executedSql.findIndex((q) => q.sql.includes('FROM "Inventory"')),
      executedSql.findIndex((q) => q.sql.includes('FROM "InventoryReservation"\n')),
      executedSql.findIndex((q) => q.sql.startsWith('UPDATE "InventoryReservation"')),
      executedSql.findIndex((q) => q.sql.startsWith('UPDATE "Inventory"')),
    ];
    for (let i = 1; i < lockOrderIndices.length; i += 1) {
      expect(lockOrderIndices[i]).toBeGreaterThan(lockOrderIndices[i - 1]!);
    }
  });

  it('runInTransaction wrapper retries 40001 and maps exhausted conflicts to 503', async () => {
    let attempts = 0;
    const runner: InteractiveTransactionRunner = {
      $transaction: async () => {
        attempts += 1;
        throw makePrismaKnownError('P2010', 'could not serialize access', { code: '40001' });
      },
    };

    await expect(
      reserveInventory(
        { actorUserId: randomUUID(), actorRole: 'CUSTOMER', orderId: randomUUID() },
        {
          client: runner,
          retry: { maxRetries: 1, baseDelayMs: 0 },
        }
      )
    ).rejects.toMatchObject({ statusCode: 503, code: 'TRANSIENT_CONFLICT_EXHAUSTED' });

    expect(attempts).toBe(2);

    await expect(
      releaseInventoryReservation(
        { actorUserId: randomUUID(), actorRole: 'CUSTOMER', reservationId: randomUUID() },
        {
          client: runner,
          retry: { maxRetries: 0 },
        }
      )
    ).rejects.toMatchObject({ statusCode: 503, code: 'TRANSIENT_CONFLICT_EXHAUSTED' });
  });
});
