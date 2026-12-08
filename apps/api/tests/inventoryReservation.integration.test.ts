import { randomUUID } from 'node:crypto';
import { PrismaClient, runInTransaction } from '@nexora/db';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  expireStaleReservationsInTx,
  releaseInventoryReservation,
  reserveInventory,
} from '../src/services/inventoryReservation.service';
import { resolveIntegrationTestDatabaseConfig } from './helpers/integrationDb';

const integrationDb = resolveIntegrationTestDatabaseConfig({
  suiteName: 'inventoryReservation.integration',
});

interface TrackedFixtures {
  users: string[];
  categories: string[];
  products: string[];
  variants: string[];
  orders: string[];
  orderItems: string[];
}

let admin: PrismaClient | undefined;
let clientA: PrismaClient | undefined;
let clientB: PrismaClient | undefined;
let tracked: TrackedFixtures = {
  users: [],
  categories: [],
  products: [],
  variants: [],
  orders: [],
  orderItems: [],
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeSignal() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, trigger: resolve };
}

async function createUser(emailPrefix = 'user'): Promise<string> {
  const id = randomUUID();
  tracked.users.push(id);
  await admin!.$executeRawUnsafe(
    `INSERT INTO "User" ("id", "name", "email", "passwordHash", "updatedAt")
     VALUES ($1::uuid, 'Integration User', $2, 'hash_placeholder', NOW())`,
    id,
    `${emailPrefix}-${id}@example.com`
  );
  return id;
}

async function createProductWithVariants(opts: {
  variants: Array<{ onHand: number; reserved?: number; isDefault?: boolean; isActive?: boolean; id?: string }>;
}): Promise<{ categoryId: string; productId: string; variantIds: string[] }> {
  const categoryId = randomUUID();
  const productId = randomUUID();
  tracked.categories.push(categoryId);
  tracked.products.push(productId);

  const variantIds = opts.variants.map((v) => v.id ?? randomUUID());
  tracked.variants.push(...variantIds);

  await admin.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO "Category" ("id", "parentId", "name", "slug", "updatedAt")
         VALUES ($1::uuid, NULL, 'Test Category', $2, NOW())`,
        categoryId,
        `cat-${categoryId}`
      );
      await tx.$executeRawUnsafe(
        `INSERT INTO "Product" ("id", "categoryId", "name", "slug", "status", "updatedAt")
         VALUES ($1::uuid, $2::uuid, 'Test Product', $3, 'ACTIVE'::"ProductStatus", NOW())`,
        productId,
        categoryId,
        `prod-${productId}`
      );
      for (let i = 0; i < opts.variants.length; i += 1) {
        const v = opts.variants[i]!;
        const vId = variantIds[i]!;
        const isDefault = v.isDefault ?? i === 0;
        const isActive = v.isActive ?? true;
        await tx.$executeRawUnsafe(
          `INSERT INTO "ProductVariant" ("id", "productId", "sku", "name", "price", "isDefault", "isActive", "updatedAt")
           VALUES ($1::uuid, $2::uuid, $3, $4, 100.00, $5, $6, NOW())`,
          vId,
          productId,
          `SKU-${vId}`,
          `Variant-${i}`,
          isDefault,
          isActive
        );
        await tx.$executeRawUnsafe(
          `INSERT INTO "Inventory" ("id", "variantId", "onHand", "reserved", "updatedAt")
           VALUES ($1::uuid, $2::uuid, $3, $4, NOW())`,
          randomUUID(),
          vId,
          v.onHand,
          v.reserved ?? 0
        );
      }
    },
    { maxWait: 15_000, timeout: 25_000 }
  );

  return { categoryId, productId, variantIds };
}

async function createPendingOrder(opts: {
  userId: string;
  items: Array<{ variantId: string; quantity: number }>;
  expiresAt?: Date;
}): Promise<{ orderId: string; orderItemIds: string[] }> {
  const orderId = randomUUID();
  tracked.orders.push(orderId);
  const orderItemIds = opts.items.map(() => randomUUID());
  tracked.orderItems.push(...orderItemIds);

  const expiresAt = opts.expiresAt ?? new Date(Date.now() + 20 * 60_000);
  const total = (opts.items.reduce((sum, i) => sum + i.quantity * 100, 0)).toFixed(2);

  await admin.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(
        `INSERT INTO "Order" (
           "id", "userId", "orderNumber", "status", "expiresAt",
           "subtotal", "grandTotal", "currency",
           "recipientName", "recipientPhone", "addressLine1", "city", "state", "postalCode", "country",
           "updatedAt"
         ) VALUES (
           $1::uuid, $2::uuid, $3, 'PENDING_PAYMENT'::"OrderStatus", $4::timestamptz,
           $5::numeric, $5::numeric, 'INR',
           'Test Buyer', '+919999999999', '1 Test Road', 'Bengaluru', 'KA', '560001', 'IN',
           NOW()
         )`,
        orderId,
        opts.userId,
        `ORD-${orderId.slice(0, 12)}`,
        expiresAt,
        total
      );

      for (let i = 0; i < opts.items.length; i += 1) {
        const item = opts.items[i]!;
        const oiId = orderItemIds[i]!;
        await tx.$executeRawUnsafe(
          `INSERT INTO "OrderItem" (
             "id", "orderId", "variantId",
             "productNameSnapshot", "variantNameSnapshot", "skuSnapshot",
             "unitPrice", "quantity", "lineTotal"
           ) VALUES (
             $1::uuid, $2::uuid, $3::uuid,
             'Test Product', 'Variant', $4,
             100.00, $5, $6::numeric
           )`,
          oiId,
          orderId,
          item.variantId,
          `SKU-${item.variantId}`,
          item.quantity,
          (item.quantity * 100).toFixed(2)
        );
      }
    },
    { maxWait: 15_000, timeout: 25_000 }
  );

  return { orderId, orderItemIds };
}

async function assertInventoryConsistent(variantIds: string[]): Promise<void> {
  if (variantIds.length === 0) return;
  const rows = await admin.$queryRawUnsafe<
    Array<{ variantId: string; onHand: number; reserved: number; activeSum: number }>
  >(
    `SELECT
       i."variantId"::text AS "variantId",
       i."onHand",
       i."reserved",
       COALESCE((
         SELECT SUM(r."quantity")::int
         FROM "InventoryReservation" r
         WHERE r."variantId" = i."variantId" AND r."status" = 'ACTIVE'::"ReservationStatus"
       ), 0) AS "activeSum"
     FROM "Inventory" i
     WHERE i."variantId" = ANY($1::uuid[])`,
    variantIds
  );

  for (const row of rows) {
    expect(row.reserved).toBeGreaterThanOrEqual(0);
    expect(row.reserved).toBeLessThanOrEqual(row.onHand);
    expect(row.reserved).toBe(row.activeSum);
  }
}

async function cleanupTrackedFixtures(): Promise<void> {
  const f = tracked;
  tracked = { users: [], categories: [], products: [], variants: [], orders: [], orderItems: [] };

  if (f.users.length > 0) {
    await admin.$executeRawUnsafe(`DELETE FROM "IdempotencyKey" WHERE "userId" = ANY($1::uuid[])`, f.users);
  }
  if (f.orderItems.length > 0) {
    await admin.$executeRawUnsafe(
      `DELETE FROM "InventoryReservation" WHERE "orderItemId" = ANY($1::uuid[])`,
      f.orderItems
    );
  }
  if (f.variants.length > 0) {
    await admin.$executeRawUnsafe(`DELETE FROM "Inventory" WHERE "variantId" = ANY($1::uuid[])`, f.variants);
  }
  if (f.orderItems.length > 0) {
    await admin.$executeRawUnsafe(`DELETE FROM "OrderItem" WHERE "id" = ANY($1::uuid[])`, f.orderItems);
  }
  if (f.orders.length > 0) {
    await admin.$executeRawUnsafe(`DELETE FROM "Order" WHERE "id" = ANY($1::uuid[])`, f.orders);
  }
  if (f.products.length > 0) {
    await admin.$executeRawUnsafe(
      `UPDATE "Product"
       SET "status" = 'ARCHIVED'::"ProductStatus",
           "archivedAt" = COALESCE("archivedAt", NOW()),
           "updatedAt" = NOW()
       WHERE "id" = ANY($1::uuid[])`,
      f.products
    );
  }
  if (f.variants.length > 0) {
    await admin.$executeRawUnsafe(`DELETE FROM "ProductVariant" WHERE "id" = ANY($1::uuid[])`, f.variants);
  }
  if (f.products.length > 0) {
    await admin.$executeRawUnsafe(`DELETE FROM "Product" WHERE "id" = ANY($1::uuid[])`, f.products);
  }
  if (f.categories.length > 0) {
    await admin.$executeRawUnsafe(`UPDATE "Category" SET "parentId" = NULL WHERE "id" = ANY($1::uuid[])`, f.categories);
    await admin.$executeRawUnsafe(`DELETE FROM "Category" WHERE "id" = ANY($1::uuid[])`, f.categories);
  }
  if (f.users.length > 0) {
    await admin.$executeRawUnsafe(`DELETE FROM "User" WHERE "id" = ANY($1::uuid[])`, f.users);
  }
}

describe.skipIf(!integrationDb.enabled)(
  'inventoryReservation integration & concurrency (Neon test branch)',
  () => {
    beforeAll(async () => {
      if (!integrationDb.enabled) {
        throw new Error(integrationDb.reason);
      }
      const { directUrl, database } = integrationDb;
      admin = new PrismaClient({ datasources: { db: { url: directUrl } } });
      clientA = new PrismaClient({ datasources: { db: { url: directUrl } } });
      clientB = new PrismaClient({ datasources: { db: { url: directUrl } } });

      const rows = await admin.$queryRawUnsafe<Array<{ db: string; schema: string }>>(
        `SELECT current_database() AS db, current_schema() AS schema`
      );
      expect(rows[0]).toEqual({ db: database, schema: 'public' });
    }, 20_000);

    afterEach(async () => {
      if (admin) {
        await cleanupTrackedFixtures();
      }
    }, 25_000);

    afterAll(async () => {
      if (admin) {
        await cleanupTrackedFixtures();
        const counts = await admin.$queryRawUnsafe<Array<Record<string, number>>>(`
          SELECT
            (SELECT COUNT(*)::int FROM "User") AS users,
            (SELECT COUNT(*)::int FROM "Category") AS categories,
            (SELECT COUNT(*)::int FROM "Product") AS products,
            (SELECT COUNT(*)::int FROM "ProductVariant") AS variants,
            (SELECT COUNT(*)::int FROM "Order") AS orders,
            (SELECT COUNT(*)::int FROM "OrderItem") AS order_items,
            (SELECT COUNT(*)::int FROM "Inventory") AS inventories,
            (SELECT COUNT(*)::int FROM "InventoryReservation") AS reservations,
            (SELECT COUNT(*)::int FROM "IdempotencyKey") AS idempotency_keys
        `);
        expect(counts[0]).toEqual({
          users: 0,
          categories: 0,
          products: 0,
          variants: 0,
          orders: 0,
          order_items: 0,
          inventories: 0,
          reservations: 0,
          idempotency_keys: 0,
        });
      }
      await Promise.all([admin?.$disconnect(), clientA?.$disconnect(), clientB?.$disconnect()]);
    }, 25_000);

  it('reserves single-item and multi-item orders atomically without StockMovements', async () => {
    const userId = await createUser('single-multi');
    const { variantIds } = await createProductWithVariants({
      variants: [{ onHand: 10, isDefault: true }, { onHand: 8, isDefault: false }],
    });
    const orderExpires = new Date(Date.now() + 5 * 60_000);
    const { orderId } = await createPendingOrder({
      userId,
      expiresAt: orderExpires,
      items: [
        { variantId: variantIds[0]!, quantity: 3 },
        { variantId: variantIds[1]!, quantity: 2 },
      ],
    });

    const result = await reserveInventory(
      { actorUserId: userId, actorRole: 'CUSTOMER', orderId, ttlSeconds: 900 },
      { client: clientA }
    );

    expect(result.replayed).toBe(false);
    expect(result.reservations).toHaveLength(2);
    // Earlier of now + 900s and orderExpires is orderExpires
    expect(result.expiresAt).toBe(orderExpires.toISOString());

    await assertInventoryConsistent(variantIds);

    const movements = await admin.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT COUNT(*)::int AS count FROM "StockMovement" WHERE "variantId" = ANY($1::uuid[])`,
      variantIds
    );
    expect(movements[0]?.count).toBe(0);
  }, 25_000);

  it('rolls back all items when one item in a multi-item order lacks stock', async () => {
    const userId = await createUser('rollback');
    const { variantIds } = await createProductWithVariants({
      variants: [{ onHand: 10, isDefault: true }, { onHand: 1, isDefault: false }],
    });
    const { orderId, orderItemIds } = await createPendingOrder({
      userId,
      items: [
        { variantId: variantIds[0]!, quantity: 4 },
        { variantId: variantIds[1]!, quantity: 5 },
      ],
    });

    await expect(
      reserveInventory(
        {
          actorUserId: userId,
          actorRole: 'CUSTOMER',
          orderId,
          idempotency: { key: 'rb-key-1' },
        },
        { client: clientA }
      )
    ).rejects.toMatchObject({ statusCode: 409, code: 'INSUFFICIENT_STOCK' });

    await assertInventoryConsistent(variantIds);

    const invRows = await admin.$queryRawUnsafe<Array<{ reserved: number }>>(
      `SELECT "reserved" FROM "Inventory" WHERE "variantId" = ANY($1::uuid[])`,
      variantIds
    );
    expect(invRows.map((r) => r.reserved)).toEqual([0, 0]);

    const resCount = await admin.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT COUNT(*)::int AS count FROM "InventoryReservation" WHERE "orderItemId" = ANY($1::uuid[])`,
      orderItemIds
    );
    expect(resCount[0]?.count).toBe(0);

    const keyCount = await admin.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT COUNT(*)::int AS count FROM "IdempotencyKey" WHERE "userId" = $1::uuid`,
      userId
    );
    expect(keyCount[0]?.count).toBe(0);
  }, 25_000);

  it('handles sequential and concurrent same-key idempotency, hash mismatches, and different keys for same OrderItem', async () => {
    const userId = await createUser('idem');
    const { variantIds } = await createProductWithVariants({
      variants: [{ onHand: 10, isDefault: true }],
    });
    const { orderId, orderItemIds } = await createPendingOrder({
      userId,
      items: [{ variantId: variantIds[0]!, quantity: 3 }],
    });

    // Concurrent same-key requests
    const [r1, r2] = await Promise.all([
      reserveInventory(
        {
          actorUserId: userId,
          actorRole: 'CUSTOMER',
          orderId,
          ttlSeconds: 900,
          idempotency: { key: 'same-key-concurrent' },
        },
        { client: clientA }
      ),
      reserveInventory(
        {
          actorUserId: userId,
          actorRole: 'CUSTOMER',
          orderId,
          ttlSeconds: 900,
          idempotency: { key: 'same-key-concurrent' },
        },
        { client: clientB }
      ),
    ]);

    expect([r1.replayed, r2.replayed].sort()).toEqual([false, true]);
    expect(r1.reservations[0]?.id).toBe(r2.reservations[0]?.id);
    await assertInventoryConsistent(variantIds);

    // Sequential replay with same key
    const r3 = await reserveInventory(
      {
        actorUserId: userId,
        actorRole: 'CUSTOMER',
        orderId,
        ttlSeconds: 900,
        idempotency: { key: 'same-key-concurrent' },
      },
      { client: clientA }
    );
    expect(r3.replayed).toBe(true);
    expect(r3.reservations[0]?.id).toBe(r1.reservations[0]?.id);

    // Unexpired same key with different payload -> 422 IDEMPOTENCY_KEY_MISMATCH
    await expect(
      reserveInventory(
        {
          actorUserId: userId,
          actorRole: 'CUSTOMER',
          orderId,
          ttlSeconds: 300,
          idempotency: { key: 'same-key-concurrent' },
        },
        { client: clientA }
      )
    ).rejects.toMatchObject({ statusCode: 422, code: 'IDEMPOTENCY_KEY_MISMATCH' });

    // Different idempotency key for the exact same OrderItem -> 409 RESERVATION_ALREADY_ACTIVE
    await expect(
      reserveInventory(
        {
          actorUserId: userId,
          actorRole: 'CUSTOMER',
          orderId,
          ttlSeconds: 900,
          idempotency: { key: 'different-key-same-item' },
        },
        { client: clientB }
      )
    ).rejects.toMatchObject({ statusCode: 409, code: 'RESERVATION_ALREADY_ACTIVE' });

    const activeRows = await admin.$queryRawUnsafe<Array<{ count: number }>>(
      `SELECT COUNT(*)::int AS count FROM "InventoryReservation" WHERE "orderItemId" = $1::uuid AND "status" = 'ACTIVE'::"ReservationStatus"`,
      orderItemIds[0]
    );
    expect(activeRows[0]?.count).toBe(1);
    await assertInventoryConsistent(variantIds);
  }, 30_000);

  it('prevents overselling across competing concurrent reservations for limited stock', async () => {
    const u1 = await createUser('compete1');
    const u2 = await createUser('compete2');
    const { variantIds } = await createProductWithVariants({
      variants: [{ onHand: 5, isDefault: true }],
    });
    const o1 = await createPendingOrder({ userId: u1, items: [{ variantId: variantIds[0]!, quantity: 4 }] });
    const o2 = await createPendingOrder({ userId: u2, items: [{ variantId: variantIds[0]!, quantity: 4 }] });

    const settled = await Promise.allSettled([
      reserveInventory({ actorUserId: u1, actorRole: 'CUSTOMER', orderId: o1.orderId }, { client: clientA }),
      reserveInventory({ actorUserId: u2, actorRole: 'CUSTOMER', orderId: o2.orderId }, { client: clientB }),
    ]);

    const fulfilled = settled.filter((s) => s.status === 'fulfilled');
    const rejected = settled.filter((s) => s.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      statusCode: 409,
      code: 'INSUFFICIENT_STOCK',
    });

    await assertInventoryConsistent(variantIds);
  }, 25_000);

  it('handles concurrent reverse-order multi-item reservations without deadlock', async () => {
    const u1 = await createUser('rev1');
    const u2 = await createUser('rev2');
    const vLow = '10000000-0000-4000-8000-000000000001';
    const vHigh = '90000000-0000-4000-8000-000000000009';

    await createProductWithVariants({
      variants: [
        { id: vLow, onHand: 20, isDefault: true },
        { id: vHigh, onHand: 20, isDefault: false },
      ],
    });

    const o1 = await createPendingOrder({
      userId: u1,
      items: [
        { variantId: vLow, quantity: 3 },
        { variantId: vHigh, quantity: 2 },
      ],
    });
    const o2 = await createPendingOrder({
      userId: u2,
      items: [
        { variantId: vHigh, quantity: 4 },
        { variantId: vLow, quantity: 5 },
      ],
    });

    const [res1, res2] = await Promise.all([
      reserveInventory({ actorUserId: u1, actorRole: 'CUSTOMER', orderId: o1.orderId }, { client: clientA }),
      reserveInventory({ actorUserId: u2, actorRole: 'CUSTOMER', orderId: o2.orderId }, { client: clientB }),
    ]);

    expect(res1.reservations).toHaveLength(2);
    expect(res2.reservations).toHaveLength(2);
    await assertInventoryConsistent([vLow, vHigh]);
  }, 25_000);

  it('prevents stale-read reservation during concurrent Product archival and Variant deactivation', async () => {
    // 1. Product archival race
    {
      const userId = await createUser('arch-race');
      const { productId, variantIds } = await createProductWithVariants({
        variants: [{ onHand: 10, isDefault: true }],
      });
      const { orderId } = await createPendingOrder({
        userId,
        items: [{ variantId: variantIds[0]!, quantity: 2 }],
      });

      const lockedProduct = makeSignal();
      const adminTask = clientA.$transaction(
        async (tx) => {
          await tx.$queryRawUnsafe(`SELECT "status" FROM "Product" WHERE "id" = $1::uuid FOR UPDATE`, productId);
          await tx.$executeRawUnsafe(
            `UPDATE "Product" SET "status" = 'ARCHIVED'::"ProductStatus", "archivedAt" = NOW(), "updatedAt" = NOW() WHERE "id" = $1::uuid`,
            productId
          );
          lockedProduct.trigger();
          await sleep(250);
        },
        { isolationLevel: 'ReadCommitted', maxWait: 15_000, timeout: 25_000 }
      );

      const reserveTask = (async () => {
        await lockedProduct.promise;
        return reserveInventory(
          { actorUserId: userId, actorRole: 'CUSTOMER', orderId },
          { client: clientB }
        );
      })();

      const [adminRes, reserveRes] = await Promise.allSettled([adminTask, reserveTask]);
      expect(adminRes.status).toBe('fulfilled');
      expect(reserveRes.status).toBe('rejected');
      expect((reserveRes as PromiseRejectedResult).reason).toMatchObject({
        statusCode: 409,
        code: 'PRODUCT_UNAVAILABLE',
      });
      await assertInventoryConsistent(variantIds);
    }

    // 2. Variant deactivation race
    {
      const userId = await createUser('deact-race');
      const { productId, variantIds } = await createProductWithVariants({
        variants: [
          { onHand: 10, isDefault: true, isActive: true },
          { onHand: 10, isDefault: false, isActive: true },
        ],
      });
      const altVariant = variantIds[1]!;
      const { orderId } = await createPendingOrder({
        userId,
        items: [{ variantId: altVariant, quantity: 2 }],
      });

      const lockedVariant = makeSignal();
      const adminTask = clientA.$transaction(
        async (tx) => {
          await tx.$queryRawUnsafe(`SELECT "status" FROM "Product" WHERE "id" = $1::uuid FOR UPDATE`, productId);
          await tx.$executeRawUnsafe(
            `UPDATE "ProductVariant" SET "isActive" = false, "updatedAt" = NOW() WHERE "id" = $1::uuid`,
            altVariant
          );
          lockedVariant.trigger();
          await sleep(250);
        },
        { isolationLevel: 'ReadCommitted', maxWait: 15_000, timeout: 25_000 }
      );

      const reserveTask = (async () => {
        await lockedVariant.promise;
        return reserveInventory(
          { actorUserId: userId, actorRole: 'CUSTOMER', orderId },
          { client: clientB }
        );
      })();

      const [adminRes, reserveRes] = await Promise.allSettled([adminTask, reserveTask]);
      expect(adminRes.status).toBe('fulfilled');
      expect(reserveRes.status).toBe('rejected');
      expect((reserveRes as PromiseRejectedResult).reason).toMatchObject({
        statusCode: 409,
        code: 'VARIANT_UNAVAILABLE',
      });
      await assertInventoryConsistent(variantIds);
    }
  }, 30_000);

  it('decrements reserved stock exactly once under concurrent double-release', async () => {
    const userId = await createUser('dbl-rel');
    const { variantIds } = await createProductWithVariants({
      variants: [{ onHand: 10, isDefault: true }],
    });
    const { orderId } = await createPendingOrder({
      userId,
      items: [{ variantId: variantIds[0]!, quantity: 3 }],
    });

    const created = await reserveInventory(
      { actorUserId: userId, actorRole: 'CUSTOMER', orderId },
      { client: clientA }
    );
    const reservationId = created.reservations[0]!.id;

    const [rel1, rel2] = await Promise.all([
      releaseInventoryReservation({ actorUserId: userId, actorRole: 'CUSTOMER', reservationId }, { client: clientA }),
      releaseInventoryReservation({ actorUserId: userId, actorRole: 'CUSTOMER', reservationId }, { client: clientB }),
    ]);

    expect([rel1.idempotent, rel2.idempotent].sort()).toEqual([false, true]);
    expect(rel1.status).toBe('RELEASED');
    expect(rel2.status).toBe('RELEASED');
    await assertInventoryConsistent(variantIds);
  }, 25_000);

  it('decrements reserved stock exactly once when expiration races with release', async () => {
    const userId = await createUser('exp-rel');
    const { variantIds } = await createProductWithVariants({
      variants: [{ onHand: 10, isDefault: true }],
    });
    const futureOrderExpiry = new Date(Date.now() + 20 * 60_000);
    const { orderId } = await createPendingOrder({
      userId,
      expiresAt: futureOrderExpiry,
      items: [{ variantId: variantIds[0]!, quantity: 4 }],
    });

    const created = await reserveInventory(
      { actorUserId: userId, actorRole: 'CUSTOMER', orderId, ttlSeconds: 60 },
      { client: clientA }
    );
    const reservationId = created.reservations[0]!.id;
    // Simulate clock advancing past reservation.expiresAt without modifying schema
    const afterExpiryClock = new Date(new Date(created.expiresAt).getTime() + 10_000);

    const [expResult, relResult] = await Promise.allSettled([
      runInTransaction(
        (tx) => expireStaleReservationsInTx(tx, { now: afterExpiryClock, limit: 100 }),
        { client: clientA }
      ),
      releaseInventoryReservation(
        { actorUserId: userId, actorRole: 'CUSTOMER', reservationId, now: afterExpiryClock },
        { client: clientB }
      ),
    ]);

    expect(expResult.status).toBe('fulfilled');
    if (expResult.status === 'fulfilled' && expResult.value.expiredCount === 1) {
      expect(relResult.status).toBe('rejected');
      expect((relResult as PromiseRejectedResult).reason).toMatchObject({
        statusCode: 409,
        code: 'RESERVATION_ALREADY_EXPIRED',
      });
    } else {
      expect(expResult.status === 'fulfilled' ? expResult.value.expiredCount : -1).toBe(0);
      expect(relResult.status).toBe('fulfilled');
    }

    await assertInventoryConsistent(variantIds);
  }, 25_000);
});
