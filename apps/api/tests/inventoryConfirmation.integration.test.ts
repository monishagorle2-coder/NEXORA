import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient, runInTransaction } from '@nexora/db';
import { AppError } from '../src/middleware/errorHandler';
import { confirmOrderReservations } from '../src/services/inventoryConfirmation.service';
import {
  expireStaleReservationsInTx,
  reserveInventory,
} from '../src/services/inventoryReservation.service';
import { resolveIntegrationTestDatabaseConfig } from './helpers/integrationDb';

const integrationDb = resolveIntegrationTestDatabaseConfig({
  suiteName: 'inventoryConfirmation.integration',
});

function makePrismaClient(url: string): PrismaClient {
  return new PrismaClient({
    datasources: {
      db: { url },
    },
  });
}

async function expectAppError(
  promise: Promise<unknown>,
  statusCode: number,
  code: string
): Promise<AppError> {
  try {
    await promise;
    expect.unreachable(`Expected AppError(${statusCode}, ${code}), but promise resolved`);
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const appError = error as AppError;
    expect(appError.statusCode).toBe(statusCode);
    expect(appError.code).toBe(code);
    return appError;
  }
}

interface TrackedEntities {
  userIds: string[];
  categoryIds: string[];
  productIds: string[];
  variantIds: string[];
  orderIds: string[];
  orderItemIds: string[];
  paymentIds: string[];
}

function createEmptyTracked(): TrackedEntities {
  return {
    userIds: [],
    categoryIds: [],
    productIds: [],
    variantIds: [],
    orderIds: [],
    orderItemIds: [],
    paymentIds: [],
  };
}

describe.skipIf(!integrationDb.enabled)(
  'inventoryConfirmation integration tests (Neon disposable branch)',
  () => {
  let admin: PrismaClient | undefined;
  let clientA: PrismaClient | undefined;
  let clientB: PrismaClient | undefined;
  let tracked = createEmptyTracked();

  async function cleanupTracked(entities: TrackedEntities): Promise<void> {
    if (!admin) {
      return;
    }

    if (entities.variantIds.length > 0 || entities.orderItemIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "StockMovement"
         WHERE "variantId" = ANY($1::uuid[])
            OR ("referenceType" = 'ORDER_ITEM' AND "referenceId" = ANY($2::text[]))`,
        entities.variantIds,
        entities.orderItemIds
      );
    }

    if (entities.userIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "IdempotencyKey" WHERE "userId" = ANY($1::uuid[])`,
        entities.userIds
      );
    }

    if (entities.orderItemIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "InventoryReservation" WHERE "orderItemId" = ANY($1::uuid[])`,
        entities.orderItemIds
      );
    }

    if (entities.paymentIds.length > 0 || entities.orderIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "Payment"
         WHERE "id" = ANY($1::uuid[]) OR "orderId" = ANY($2::uuid[])`,
        entities.paymentIds,
        entities.orderIds
      );
    }

    if (entities.variantIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "Inventory" WHERE "variantId" = ANY($1::uuid[])`,
        entities.variantIds
      );
    }

    if (entities.orderItemIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "OrderItem" WHERE "id" = ANY($1::uuid[])`,
        entities.orderItemIds
      );
    }

    if (entities.orderIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "Order" WHERE "id" = ANY($1::uuid[])`,
        entities.orderIds
      );
    }

    if (entities.productIds.length > 0) {
      await admin.$executeRawUnsafe(
        `UPDATE "Product"
         SET "status" = 'ARCHIVED'::"ProductStatus",
             "archivedAt" = COALESCE("archivedAt", NOW())
         WHERE "id" = ANY($1::uuid[])`,
        entities.productIds
      );
    }

    if (entities.variantIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "ProductVariant" WHERE "id" = ANY($1::uuid[])`,
        entities.variantIds
      );
    }

    if (entities.productIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "Product" WHERE "id" = ANY($1::uuid[])`,
        entities.productIds
      );
    }

    if (entities.categoryIds.length > 0) {
      await admin.$executeRawUnsafe(
        `UPDATE "Category" SET "parentId" = NULL WHERE "id" = ANY($1::uuid[])`,
        entities.categoryIds
      );
      await admin.$executeRawUnsafe(
        `DELETE FROM "Category" WHERE "id" = ANY($1::uuid[])`,
        entities.categoryIds
      );
    }

    if (entities.userIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "User" WHERE "id" = ANY($1::uuid[])`,
        entities.userIds
      );
    }
  }

  async function seedCatalogAndUser(variantsSpec: Array<{ onHand: number; reserved?: number }>) {
    if (!admin) {
      throw new Error('admin PrismaClient not initialized');
    }

    const tag = randomUUID().slice(0, 8);
    const user = await admin.user.create({
      data: {
        email: `m31b-user-${tag}@test.local`,
        passwordHash: 'test-hash-m31b',
        name: `M31B User ${tag}`,
        role: 'CUSTOMER',
        status: 'ACTIVE',
      },
    });
    tracked.userIds.push(user.id);

    const category = await admin.category.create({
      data: {
        name: `M31B Category ${tag}`,
        slug: `m31b-cat-${tag}`,
      },
    });
    tracked.categoryIds.push(category.id);

    const product = await admin.product.create({
      data: {
        categoryId: category.id,
        name: `M31B Product ${tag}`,
        slug: `m31b-prod-${tag}`,
        status: 'ACTIVE',
        variants: {
          create: variantsSpec.map((spec, i) => ({
            sku: `M31B-SKU-${tag}-${i}`,
            name: `Variant ${i}`,
            price: '49.99',
            isDefault: i === 0,
            isActive: true,
            inventory: {
              create: {
                onHand: spec.onHand,
                reserved: spec.reserved ?? 0,
              },
            },
          })),
        },
      },
      include: {
        variants: {
          orderBy: { sku: 'asc' },
        },
      },
    });
    tracked.productIds.push(product.id);

    const variants: Array<{ id: string; sku: string }> = product.variants.map((v) => {
      tracked.variantIds.push(v.id);
      return { id: v.id, sku: v.sku };
    });

    return { user, category, product, variants, tag };
  }

  async function seedPendingOrder(options: {
    userId: string;
    tag: string;
    items: Array<{ variantId: string; sku: string; quantity: number }>;
    orderExpiresAt?: Date;
  }) {
    if (!admin) {
      throw new Error('admin PrismaClient not initialized');
    }

    const orderExpiresAt =
      options.orderExpiresAt ?? new Date(Date.now() + 30 * 60 * 1000);

    const order = await admin.order.create({
      data: {
        orderNumber: `ORD-M31B-${options.tag}-${randomUUID().slice(0, 6)}`,
        userId: options.userId,
        status: 'PENDING_PAYMENT',
        subtotal: '99.98',
        discountTotal: '0.00',
        shippingTotal: '0.00',
        taxTotal: '0.00',
        grandTotal: '99.98',
        recipientName: 'M31B Test Recipient',
        recipientPhone: '+919999999999',
        addressLine1: '123 Test Street',
        city: 'Bengaluru',
        state: 'KA',
        postalCode: '560001',
        country: 'IN',
        expiresAt: orderExpiresAt,
      },
    });
    tracked.orderIds.push(order.id);

    const createdItems: Array<{ id: string; variantId: string; quantity: number }> = [];
    for (let i = 0; i < options.items.length; i += 1) {
      const item = options.items[i];
      const created = await admin.orderItem.create({
        data: {
          orderId: order.id,
          variantId: item.variantId,
          productNameSnapshot: `M31B Product ${options.tag}`,
          variantNameSnapshot: `Variant ${i}`,
          skuSnapshot: item.sku,
          quantity: item.quantity,
          unitPrice: '49.99',
          lineTotal: (49.99 * item.quantity).toFixed(2),
        },
      });
      tracked.orderItemIds.push(created.id);
      createdItems.push({
        id: created.id,
        variantId: item.variantId,
        quantity: item.quantity,
      });
    }

    return { order, items: createdItems };
  }

  async function seedPayment(options: {
    orderId: string;
    status?: 'CREATED' | 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'REFUNDED' | 'PARTIALLY_REFUNDED' | 'OVER_REFUNDED';
    settlementRole?: 'UNASSIGNED' | 'PRIMARY' | 'DUPLICATE_CAPTURE' | 'CANCELLED_ORDER_CAPTURE';
    amount?: string;
    refundedAmount?: string;
  }) {
    if (!admin) {
      throw new Error('admin PrismaClient not initialized');
    }

    const payment = await admin.payment.create({
      data: {
        orderId: options.orderId,
        provider: 'RAZORPAY',
        providerOrderId: `rzp_ord_${randomUUID().slice(0, 12)}`,
        providerPaymentId: `rzp_pay_${randomUUID().slice(0, 12)}`,
        amount: options.amount ?? '99.98',
        refundedAmount: options.refundedAmount ?? '0.00',
        status: options.status ?? 'SUCCEEDED',
        settlementRole: options.settlementRole ?? 'PRIMARY',
      },
    });
    tracked.paymentIds.push(payment.id);
    return payment;
  }

  async function assertInventoryInvariants(variantIds: string[]) {
    if (!admin) {
      throw new Error('admin PrismaClient not initialized');
    }
    const rows = await admin.$queryRawUnsafe<
      Array<{
        variantId: string;
        onHand: number;
        reserved: number;
        activeSum: number;
      }>
    >(
      `SELECT
         i."variantId"::text AS "variantId",
         i."onHand",
         i."reserved",
         COALESCE(SUM(CASE WHEN r."status" = 'ACTIVE' THEN r."quantity" ELSE 0 END), 0)::int AS "activeSum"
       FROM "Inventory" i
       LEFT JOIN "InventoryReservation" r ON r."variantId" = i."variantId"
       WHERE i."variantId" = ANY($1::uuid[])
       GROUP BY i."variantId", i."onHand", i."reserved"`,
      variantIds
    );

    for (const row of rows) {
      expect(row.onHand).toBeGreaterThanOrEqual(0);
      expect(row.reserved).toBeGreaterThanOrEqual(0);
      expect(row.reserved).toBeLessThanOrEqual(row.onHand);
      expect(row.reserved).toBe(row.activeSum);
    }
  }

  beforeAll(async () => {
    if (!integrationDb.enabled) {
      throw new Error(integrationDb.reason);
    }
    const { pooledUrl, directUrl, database } = integrationDb;
    admin = makePrismaClient(directUrl);
    clientA = makePrismaClient(pooledUrl);
    clientB = makePrismaClient(pooledUrl);

    // Neon auto-suspended computes can take a few seconds on first cold start; retry P1001 once.
    try {
      await admin.$queryRawUnsafe('SELECT 1');
    } catch {
      await admin.$queryRawUnsafe('SELECT 1');
    }

    const dbMeta = await admin.$queryRawUnsafe<Array<{ db: string }>>(
      `SELECT current_database() AS "db"`
    );
    expect(dbMeta[0]?.db).toBe(database);

    // Clear any leftover m31b-* fixtures from an interrupted previous test run
    await admin.$executeRawUnsafe(
      `DELETE FROM "StockMovement"
       WHERE "variantId" IN (
         SELECT pv."id" FROM "ProductVariant" pv
         JOIN "Product" p ON p."id" = pv."productId"
         WHERE p."slug" LIKE 'm31b-prod-%'
       )
       OR (
         "referenceType" = 'ORDER_ITEM'
         AND "referenceId" IN (
           SELECT oi."id"::text FROM "OrderItem" oi
           JOIN "Order" o ON o."id" = oi."orderId"
           WHERE o."orderNumber" LIKE 'ORD-M31B-%'
         )
       )`
    );
    await admin.$executeRawUnsafe(
      `DELETE FROM "IdempotencyKey"
       WHERE "userId" IN (SELECT "id" FROM "User" WHERE "email" LIKE 'm31b-user-%')`
    );
    await admin.$executeRawUnsafe(
      `DELETE FROM "InventoryReservation"
       WHERE "orderItemId" IN (
         SELECT oi."id" FROM "OrderItem" oi
         JOIN "Order" o ON o."id" = oi."orderId"
         WHERE o."orderNumber" LIKE 'ORD-M31B-%'
       )
       OR "variantId" IN (
         SELECT pv."id" FROM "ProductVariant" pv
         JOIN "Product" p ON p."id" = pv."productId"
         WHERE p."slug" LIKE 'm31b-prod-%'
       )`
    );
    await admin.$executeRawUnsafe(
      `DELETE FROM "Payment"
       WHERE "orderId" IN (SELECT "id" FROM "Order" WHERE "orderNumber" LIKE 'ORD-M31B-%')`
    );
    await admin.$executeRawUnsafe(
      `DELETE FROM "OrderItem"
       WHERE "orderId" IN (SELECT "id" FROM "Order" WHERE "orderNumber" LIKE 'ORD-M31B-%')`
    );
    await admin.$executeRawUnsafe(`DELETE FROM "Order" WHERE "orderNumber" LIKE 'ORD-M31B-%'`);
    await admin.$executeRawUnsafe(
      `UPDATE "Product"
       SET "status" = 'ARCHIVED'::"ProductStatus",
           "archivedAt" = COALESCE("archivedAt", NOW())
       WHERE "slug" LIKE 'm31b-prod-%'`
    );
    await admin.$executeRawUnsafe(
      `DELETE FROM "Inventory" WHERE "variantId" IN (
         SELECT pv."id" FROM "ProductVariant" pv
         JOIN "Product" p ON p."id" = pv."productId"
         WHERE p."slug" LIKE 'm31b-prod-%'
       )`
    );
    await admin.$executeRawUnsafe(
      `DELETE FROM "ProductVariant" WHERE "productId" IN (
         SELECT "id" FROM "Product" WHERE "slug" LIKE 'm31b-prod-%'
       )`
    );
    await admin.$executeRawUnsafe(`DELETE FROM "Product" WHERE "slug" LIKE 'm31b-prod-%'`);
    await admin.$executeRawUnsafe(`DELETE FROM "Category" WHERE "slug" LIKE 'm31b-cat-%'`);
    await admin.$executeRawUnsafe(`DELETE FROM "User" WHERE "email" LIKE 'm31b-user-%'`);
  }, 60_000);

  afterEach(async () => {
    const toClean = tracked;
    tracked = createEmptyTracked();
    await cleanupTracked(toClean);
  }, 30_000);

  afterAll(async () => {
    if (admin) {
      await cleanupTracked(tracked);

      // Verify zero leaked rows for any m31b-* test entities
      const [leakCounts] = await admin.$queryRawUnsafe<
        Array<{ users: number; orders: number; products: number }>
      >(
        `SELECT
           (SELECT COUNT(*)::int FROM "User" WHERE "email" LIKE 'm31b-user-%') AS "users",
           (SELECT COUNT(*)::int FROM "Order" WHERE "orderNumber" LIKE 'ORD-M31B-%') AS "orders",
           (SELECT COUNT(*)::int FROM "Product" WHERE "slug" LIKE 'm31b-prod-%') AS "products"`
      );
      expect(leakCounts).toEqual({ users: 0, orders: 0, products: 0 });
    }

    await clientA?.$disconnect();
    await clientB?.$disconnect();
    await admin?.$disconnect();
  }, 30_000);

  it('1. confirms multi-item reservations atomically, decrements onHand & reserved, and writes SALE StockMovements', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([
      { onHand: 10 },
      { onHand: 8 },
    ]);
    const { order, items } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [
        { variantId: variants[0].id, sku: variants[0].sku, quantity: 3 },
        { variantId: variants[1].id, sku: variants[1].sku, quantity: 2 },
      ],
    });

    await reserveInventory(
      {
        orderId: order.id,
        actorUserId: user.id,
        actorRole: 'CUSTOMER',
        ttlSeconds: 600,
        idempotency: { key: `reserve-${tag}` },
      },
      { client: clientA }
    );

    const payment = await seedPayment({
      orderId: order.id,
      status: 'SUCCEEDED',
      settlementRole: 'PRIMARY',
    });

    const result = await confirmOrderReservations(
      {
        orderId: order.id,
        paymentId: payment.id,
        actorUserId: user.id,
        note: 'M31B integration confirm',
        idempotency: { key: `confirm-${tag}` },
      },
      { client: clientA }
    );

    expect(result.orderId).toBe(order.id);
    expect(result.paymentId).toBe(payment.id);
    expect(result.replayed).toBe(false);
    expect(result.idempotent).toBe(false);
    expect(result.confirmations).toHaveLength(2);

    const dbOrder = await admin!.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(dbOrder.status).toBe('CONFIRMED');
    expect(dbOrder.confirmedAt).not.toBeNull();

    const dbReservations = await admin!.inventoryReservation.findMany({
      where: { orderItemId: { in: items.map((i) => i.id) } },
    });
    expect(dbReservations).toHaveLength(2);
    expect(dbReservations.every((r) => r.status === 'CONFIRMED')).toBe(true);

    const inv0 = await admin!.inventory.findUniqueOrThrow({
      where: { variantId: variants[0].id },
    });
    const inv1 = await admin!.inventory.findUniqueOrThrow({
      where: { variantId: variants[1].id },
    });
    expect(inv0.onHand).toBe(7);
    expect(inv0.reserved).toBe(0);
    expect(inv1.onHand).toBe(6);
    expect(inv1.reserved).toBe(0);

    const movements = await admin!.stockMovement.findMany({
      where: { referenceType: 'ORDER_ITEM', referenceId: { in: items.map((i) => i.id) } },
      orderBy: { createdAt: 'asc' },
    });
    expect(movements).toHaveLength(2);
    const byItemId = new Map(movements.map((m) => [m.referenceId, m]));
    for (const item of items) {
      const m = byItemId.get(item.id);
      expect(m).toBeDefined();
      expect(m?.type).toBe('SALE');
      expect(m?.variantId).toBe(item.variantId);
      expect(m?.quantity).toBe(-item.quantity);
    }

    await assertInventoryInvariants(variants.map((v) => v.id));
  }, 90_000);

  it('2. enforces payment trust rules (order mismatch, non-PRIMARY role, non-SUCCEEDED status)', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([{ onHand: 5 }]);
    const { order } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 2 }],
    });
    const otherOrder = await seedPendingOrder({
      userId: user.id,
      tag: `${tag}-other`,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 1 }],
    });

    await reserveInventory(
      { orderId: order.id, actorUserId: user.id, actorRole: 'CUSTOMER', ttlSeconds: 600 },
      { client: clientA }
    );

    const wrongOrderPayment = await seedPayment({
      orderId: otherOrder.order.id,
      status: 'SUCCEEDED',
      settlementRole: 'PRIMARY',
    });
    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: wrongOrderPayment.id, actorUserId: user.id },
        { client: clientA }
      ),
      409,
      'PAYMENT_ORDER_MISMATCH'
    );

    const duplicateCapturePayment = await seedPayment({
      orderId: order.id,
      status: 'SUCCEEDED',
      settlementRole: 'DUPLICATE_CAPTURE',
    });
    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: duplicateCapturePayment.id, actorUserId: user.id },
        { client: clientA }
      ),
      409,
      'PAYMENT_NOT_PRIMARY'
    );

    const pendingPayment = await seedPayment({
      orderId: order.id,
      status: 'PENDING',
      settlementRole: 'UNASSIGNED',
    });
    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: pendingPayment.id, actorUserId: user.id },
        { client: clientA }
      ),
      409,
      'PAYMENT_NOT_PRIMARY'
    );

    const primaryFailed = await seedPayment({
      orderId: order.id,
      status: 'REFUNDED',
      refundedAmount: '99.98',
      settlementRole: 'PRIMARY',
    });
    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: primaryFailed.id, actorUserId: user.id },
        { client: clientA }
      ),
      409,
      'PAYMENT_NOT_SUCCEEDED'
    );

    const dbOrder = await admin!.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(dbOrder.status).toBe('PENDING_PAYMENT');
    await assertInventoryInvariants([variants[0].id]);
  }, 90_000);

  it('3. enforces order ownership with 403 FORBIDDEN without mutating state', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([{ onHand: 5 }]);
    const attacker = await admin!.user.create({
      data: {
        email: `m31b-user-attacker-${tag}@test.local`,
        passwordHash: 'hash',
        name: 'Other User',
        role: 'CUSTOMER',
        status: 'ACTIVE',
      },
    });
    tracked.userIds.push(attacker.id);

    const { order } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 2 }],
    });
    await reserveInventory(
      { orderId: order.id, actorUserId: user.id, actorRole: 'CUSTOMER', ttlSeconds: 600 },
      { client: clientA }
    );
    const payment = await seedPayment({ orderId: order.id });

    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: payment.id, actorUserId: attacker.id },
        { client: clientA }
      ),
      403,
      'FORBIDDEN'
    );

    const inv = await admin!.inventory.findUniqueOrThrow({
      where: { variantId: variants[0].id },
    });
    expect(inv.onHand).toBe(5);
    expect(inv.reserved).toBe(2);
  }, 90_000);

  it('4. rejects ACTIVE reservations that are already expired at confirmation timestamp (409 RESERVATION_EXPIRED)', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([{ onHand: 6 }]);
    const { order, items } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 2 }],
      orderExpiresAt: new Date(Date.now() + 60_000),
    });

    await reserveInventory(
      { orderId: order.id, actorUserId: user.id, actorRole: 'CUSTOMER', ttlSeconds: 60 },
      { client: clientA }
    );
    const payment = await seedPayment({ orderId: order.id });

    // Confirm with explicit timestamp past reservation expiry to test expiry check cleanly
    const afterExpiry = new Date(Date.now() + 120_000);
    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: payment.id, actorUserId: user.id, now: afterExpiry },
        { client: clientA }
      ),
      409,
      'RESERVATION_EXPIRED'
    );

    const dbRes = await admin!.inventoryReservation.findFirstOrThrow({
      where: { orderItemId: items[0].id },
    });
    expect(dbRes.status).toBe('ACTIVE');
    const movements = await admin!.stockMovement.findMany({
      where: { referenceId: items[0].id },
    });
    expect(movements).toHaveLength(0);
    await assertInventoryInvariants([variants[0].id]);
  }, 90_000);

  it('5. rejects already RELEASED or EXPIRED reservations (409) with zero mutations', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([{ onHand: 6 }]);
    const { order, items } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 2 }],
    });
    const res = await admin!.inventoryReservation.create({
      data: {
        variantId: variants[0].id,
        orderItemId: items[0].id,
        quantity: 2,
        status: 'RELEASED',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    expect(res.status).toBe('RELEASED');

    const payment = await seedPayment({ orderId: order.id });
    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: payment.id, actorUserId: user.id },
        { client: clientA }
      ),
      409,
      'RESERVATION_ALREADY_RELEASED'
    );

    await admin!.inventoryReservation.update({
      where: { id: res.id },
      data: { status: 'EXPIRED' },
    });
    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: payment.id, actorUserId: user.id },
        { client: clientA }
      ),
      409,
      'RESERVATION_ALREADY_EXPIRED'
    );
  }, 90_000);

  it('6. enforces all-items confirmation (rejects if any OrderItem has no reservation)', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([
      { onHand: 5, reserved: 2 },
      { onHand: 5, reserved: 0 },
    ]);
    const { order, items } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [
        { variantId: variants[0].id, sku: variants[0].sku, quantity: 2 },
        { variantId: variants[1].id, sku: variants[1].sku, quantity: 1 },
      ],
    });

    await admin!.inventoryReservation.create({
      data: {
        variantId: variants[0].id,
        orderItemId: items[0].id,
        quantity: 2,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 300_000),
      },
    });

    const payment = await seedPayment({ orderId: order.id });
    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: payment.id, actorUserId: user.id },
        { client: clientA }
      ),
      404,
      'RESERVATION_NOT_FOUND'
    );

    const dbOrder = await admin!.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(dbOrder.status).toBe('PENDING_PAYMENT');
    await assertInventoryInvariants(variants.map((v) => v.id));
  }, 90_000);

  it('7. rolls back confirmation when Inventory reserved quantity is lower than OrderItem quantity', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([{ onHand: 10, reserved: 1 }]);
    const { order, items } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 3 }],
    });

    await admin!.inventoryReservation.create({
      data: {
        variantId: variants[0].id,
        orderItemId: items[0].id,
        quantity: 3,
        status: 'ACTIVE',
        expiresAt: new Date(Date.now() + 300_000),
      },
    });
    const payment = await seedPayment({ orderId: order.id });

    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: payment.id, actorUserId: user.id },
        { client: clientA }
      ),
      409,
      'INSUFFICIENT_OR_INCONSISTENT_INVENTORY'
    );

    const dbOrder = await admin!.order.findUniqueOrThrow({ where: { id: order.id } });
    const dbRes = await admin!.inventoryReservation.findFirstOrThrow({
      where: { orderItemId: items[0].id },
    });
    const inv = await admin!.inventory.findUniqueOrThrow({
      where: { variantId: variants[0].id },
    });
    expect(dbOrder.status).toBe('PENDING_PAYMENT');
    expect(dbRes.status).toBe('ACTIVE');
    expect(inv.onHand).toBe(10);
    expect(inv.reserved).toBe(1);
  }, 90_000);

  it('8. rolls back Order, InventoryReservation, and Inventory when SALE StockMovement insert fails', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([{ onHand: 10 }]);
    const { order, items } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 2 }],
    });
    await reserveInventory(
      { orderId: order.id, actorUserId: user.id, actorRole: 'CUSTOMER', ttlSeconds: 600 },
      { client: clientA }
    );
    const payment = await seedPayment({ orderId: order.id });

    // Pre-seed a conflicting SALE StockMovement so uq_stock_movement_sale_per_order_item raises 23505
    await admin!.stockMovement.create({
      data: {
        variantId: variants[0].id,
        type: 'SALE',
        quantity: -2,
        referenceType: 'ORDER_ITEM',
        referenceId: items[0].id,
        note: 'Pre-existing conflict to trigger 23505 rollback',
      },
    });

    await expectAppError(
      confirmOrderReservations(
        { orderId: order.id, paymentId: payment.id, actorUserId: user.id },
        { client: clientA }
      ),
      409,
      'RESOURCE_CONFLICT'
    );

    const dbOrder = await admin!.order.findUniqueOrThrow({ where: { id: order.id } });
    const dbRes = await admin!.inventoryReservation.findFirstOrThrow({
      where: { orderItemId: items[0].id },
    });
    const inv = await admin!.inventory.findUniqueOrThrow({
      where: { variantId: variants[0].id },
    });
    expect(dbOrder.status).toBe('PENDING_PAYMENT');
    expect(dbOrder.confirmedAt).toBeNull();
    expect(dbRes.status).toBe('ACTIVE');
    expect(inv.onHand).toBe(10);
    expect(inv.reserved).toBe(2);
    await assertInventoryInvariants([variants[0].id]);
  }, 90_000);

  it('9. database unique index uq_stock_movement_sale_per_order_item rejects duplicate SALE movement for same OrderItem', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([{ onHand: 10 }]);
    const { order, items } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 2 }],
    });
    await reserveInventory(
      { orderId: order.id, actorUserId: user.id, actorRole: 'CUSTOMER', ttlSeconds: 600 },
      { client: clientA }
    );
    const payment = await seedPayment({ orderId: order.id });

    await confirmOrderReservations(
      { orderId: order.id, paymentId: payment.id, actorUserId: user.id },
      { client: clientA }
    );

    await expect(
      admin!.stockMovement.create({
        data: {
          variantId: variants[0].id,
          type: 'SALE',
          quantity: -2,
          referenceType: 'ORDER_ITEM',
          referenceId: items[0].id,
        },
      })
    ).rejects.toMatchObject({ code: 'P2002' });

    const count = await admin!.stockMovement.count({
      where: { type: 'SALE', referenceType: 'ORDER_ITEM', referenceId: items[0].id },
    });
    expect(count).toBe(1);
  }, 90_000);

  it('10. enforces idempotency replay (replayed=true) and rejects payload mismatch on same key (422 IDEMPOTENCY_KEY_MISMATCH)', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([{ onHand: 9 }]);
    const { order, items } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 3 }],
    });
    const otherOrder = await seedPendingOrder({
      userId: user.id,
      tag: `${tag}-other`,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 1 }],
    });
    await reserveInventory(
      { orderId: order.id, actorUserId: user.id, actorRole: 'CUSTOMER', ttlSeconds: 600 },
      { client: clientA }
    );
    const payment = await seedPayment({ orderId: order.id });
    const idempKey = `confirm-idem-${tag}`;

    const first = await confirmOrderReservations(
      {
        orderId: order.id,
        paymentId: payment.id,
        actorUserId: user.id,
        idempotency: { key: idempKey },
      },
      { client: clientA }
    );
    const replay = await confirmOrderReservations(
      {
        orderId: order.id,
        paymentId: payment.id,
        actorUserId: user.id,
        idempotency: { key: idempKey },
      },
      { client: clientB }
    );

    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.confirmations).toEqual(first.confirmations);

    await expectAppError(
      confirmOrderReservations(
        {
          orderId: otherOrder.order.id,
          paymentId: payment.id,
          actorUserId: user.id,
          idempotency: { key: idempKey },
        },
        { client: clientA }
      ),
      422,
      'IDEMPOTENCY_KEY_MISMATCH'
    );

    const inv = await admin!.inventory.findUniqueOrThrow({
      where: { variantId: variants[0].id },
    });
    expect(inv.onHand).toBe(6);
    expect(inv.reserved).toBe(0);
    const moveCount = await admin!.stockMovement.count({
      where: { referenceId: items[0].id, type: 'SALE' },
    });
    expect(moveCount).toBe(1);
  }, 90_000);

  it('11. verifies already-confirmed Order idempotently without an IdempotencyKey even after Payment REFUNDED', async () => {
    const { user, variants, tag } = await seedCatalogAndUser([{ onHand: 7 }]);
    const { order, items } = await seedPendingOrder({
      userId: user.id,
      tag,
      items: [{ variantId: variants[0].id, sku: variants[0].sku, quantity: 2 }],
    });
    await reserveInventory(
      { orderId: order.id, actorUserId: user.id, actorRole: 'CUSTOMER', ttlSeconds: 600 },
      { client: clientA }
    );
    const payment = await seedPayment({ orderId: order.id });

    const first = await confirmOrderReservations(
      { orderId: order.id, paymentId: payment.id, actorUserId: user.id },
      { client: clientA }
    );

    await admin!.payment.update({
      where: { id: payment.id },
      data: { status: 'REFUNDED', refundedAmount: '99.98' },
    });

    const second = await confirmOrderReservations(
      { orderId: order.id, paymentId: payment.id, actorUserId: user.id },
      { client: clientB }
    );

    expect(second.idempotent).toBe(true);
    expect(second.replayed).toBe(false);
    expect(second.confirmations).toEqual(first.confirmations);

    const inv = await admin!.inventory.findUniqueOrThrow({
      where: { variantId: variants[0].id },
    });
    expect(inv.onHand).toBe(5);
    expect(inv.reserved).toBe(0);
    const moveCount = await admin!.stockMovement.count({
      where: { referenceId: items[0].id, type: 'SALE' },
    });
    expect(moveCount).toBe(1);
  }, 90_000);

  it('12. handles concurrent confirm race and confirm-vs-expiration race cleanly without double deduction or negative stock', async () => {
    // Part A: Concurrent same-key confirms on clientA and clientB
    const setupA = await seedCatalogAndUser([{ onHand: 10 }]);
    const orderA = await seedPendingOrder({
      userId: setupA.user.id,
      tag: `${setupA.tag}-a`,
      items: [
        { variantId: setupA.variants[0].id, sku: setupA.variants[0].sku, quantity: 4 },
      ],
    });
    await reserveInventory(
      { orderId: orderA.order.id, actorUserId: setupA.user.id, actorRole: 'CUSTOMER', ttlSeconds: 600 },
      { client: clientA }
    );
    const paymentA = await seedPayment({ orderId: orderA.order.id });
    const sharedKey = `race-confirm-${setupA.tag}`;

    const [resA1, resA2] = await Promise.all([
      confirmOrderReservations(
        {
          orderId: orderA.order.id,
          paymentId: paymentA.id,
          actorUserId: setupA.user.id,
          idempotency: { key: sharedKey },
        },
        { client: clientA }
      ),
      confirmOrderReservations(
        {
          orderId: orderA.order.id,
          paymentId: paymentA.id,
          actorUserId: setupA.user.id,
          idempotency: { key: sharedKey },
        },
        { client: clientB }
      ),
    ]);

    expect([resA1.replayed, resA2.replayed].sort()).toEqual([false, true]);
    const invA = await admin!.inventory.findUniqueOrThrow({
      where: { variantId: setupA.variants[0].id },
    });
    expect(invA.onHand).toBe(6);
    expect(invA.reserved).toBe(0);
    await assertInventoryInvariants([setupA.variants[0].id]);

    // Part B: Concurrent confirm vs stale-reservation expiration
    const setupB = await seedCatalogAndUser([{ onHand: 10 }]);
    const orderB = await seedPendingOrder({
      userId: setupB.user.id,
      tag: `${setupB.tag}-b`,
      items: [
        { variantId: setupB.variants[0].id, sku: setupB.variants[0].sku, quantity: 3 },
      ],
      orderExpiresAt: new Date(Date.now() + 60_000),
    });
    await reserveInventory(
      { orderId: orderB.order.id, actorUserId: setupB.user.id, actorRole: 'CUSTOMER', ttlSeconds: 60 },
      { client: clientA }
    );
    const paymentB = await seedPayment({ orderId: orderB.order.id });

    // Move reservation expiry slightly into the past so expiration sweep contends
    // cleanly at DB row-lock level without touching future reservations in other tests.
    await admin!.$executeRawUnsafe(
      `UPDATE "InventoryReservation"
       SET "expiresAt" = NOW() - INTERVAL '5 seconds'
       WHERE "orderItemId" = $1::uuid`,
      orderB.items[0].id
    );

    const confirmTimestampBeforeExpiry = new Date(Date.now() - 30_000);
    const [confirmAttempt, expireAttempt] = await Promise.allSettled([
      confirmOrderReservations(
        {
          orderId: orderB.order.id,
          paymentId: paymentB.id,
          actorUserId: setupB.user.id,
          now: confirmTimestampBeforeExpiry,
        },
        { client: clientA }
      ),
      runInTransaction((tx) => expireStaleReservationsInTx(tx, { limit: 50 }), {
        client: clientB,
      }),
    ]);

    expect(expireAttempt.status).toBe('fulfilled');
    const finalOrderB = await admin!.order.findUniqueOrThrow({
      where: { id: orderB.order.id },
    });
    const finalInvB = await admin!.inventory.findUniqueOrThrow({
      where: { variantId: setupB.variants[0].id },
    });
    const finalMovesB = await admin!.stockMovement.count({
      where: { referenceId: orderB.items[0].id, type: 'SALE' },
    });

    if (confirmAttempt.status === 'fulfilled') {
      expect(finalOrderB.status).toBe('CONFIRMED');
      expect(finalInvB.onHand).toBe(7);
      expect(finalInvB.reserved).toBe(0);
      expect(finalMovesB).toBe(1);
    } else {
      expect(confirmAttempt.reason).toBeInstanceOf(AppError);
      expect(['RESERVATION_ALREADY_EXPIRED', 'RESERVATION_EXPIRED']).toContain(
        (confirmAttempt.reason as AppError).code
      );
      expect(finalOrderB.status).toBe('PENDING_PAYMENT');
      expect(finalInvB.onHand).toBe(10);
      expect(finalInvB.reserved).toBe(0);
      expect(finalMovesB).toBe(0);
    }

    await assertInventoryInvariants([setupB.variants[0].id]);
  }, 90_000);
});
