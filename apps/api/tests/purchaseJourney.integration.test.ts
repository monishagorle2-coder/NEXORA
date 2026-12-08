import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@nexora/db';
import { createApp } from '../src/app';
import { parseEnv } from '../src/config/env';
import { hashSessionToken } from '../src/middleware/auth';
import type { RazorpayGateway } from '../src/services/razorpay.client';
import { resolveIntegrationTestDatabaseConfig } from './helpers/integrationDb';

const TEST_RZP_KEY_ID = 'rzp_test_nexora_m32';
const TEST_RZP_KEY_SECRET = 'test_rzp_secret_m32_987654';
const TEST_RZP_WEBHOOK_SECRET = 'test_webhook_secret_m32_654321';

const integrationDb = resolveIntegrationTestDatabaseConfig({
  suiteName: 'purchaseJourney.integration',
});

interface TrackedM32 {
  userIds: string[];
  categoryIds: string[];
  productIds: string[];
  variantIds: string[];
  orderIds: string[];
}

function emptyTracked(): TrackedM32 {
  return {
    userIds: [],
    categoryIds: [],
    productIds: [],
    variantIds: [],
    orderIds: [],
  };
}

describe.skipIf(!integrationDb.enabled)(
  'NEXORA M3.2 customer purchase journey integration tests (Neon disposable branch)',
  () => {
  let admin: PrismaClient | undefined;
  let apiDb: PrismaClient | undefined;
  let tracked = emptyTracked();
  let gatewayCalls = 0;

  const stubGateway: RazorpayGateway = {
    keyId: TEST_RZP_KEY_ID,
    async createOrder(input) {
      gatewayCalls += 1;
      return {
        id: `order_rzp_m32_${randomUUID().slice(0, 12)}`,
        amount: input.amountPaise,
        currency: input.currency,
        receipt: input.receipt,
        status: 'created',
      };
    },
  };

  function buildTestApp() {
    const env = parseEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      CORS_ORIGIN: 'http://localhost:3000',
      LOG_LEVEL: 'error',
      RAZORPAY_KEY_ID: TEST_RZP_KEY_ID,
      RAZORPAY_KEY_SECRET: TEST_RZP_KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET: TEST_RZP_WEBHOOK_SECRET,
      TAX_RATE_BPS: '1800',
      FLAT_SHIPPING_PAISE: '9900',
      FREE_SHIPPING_THRESHOLD_PAISE: '99900',
    });

    return createApp({
      env,
      dbClient: apiDb,
      razorpayGateway: stubGateway,
    });
  }

  async function cleanupTracked(entities: TrackedM32) {
    if (!admin) return;

    if (entities.userIds.length > 0 || entities.orderIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "PaymentWebhookEvent"
         WHERE "paymentId" IN (
           SELECT "id" FROM "Payment" WHERE "orderId" = ANY($1::uuid[])
         )
         OR "payload"->'payload'->'payment'->'entity'->>'order_id' LIKE 'order_rzp_m32_%'`,
        entities.orderIds
      );
      await admin.$executeRawUnsafe(
        `DELETE FROM "IdempotencyKey" WHERE "userId" = ANY($1::uuid[])`,
        entities.userIds
      );
      await admin.$executeRawUnsafe(
        `DELETE FROM "Session" WHERE "userId" = ANY($1::uuid[])`,
        entities.userIds
      );
    }

    if (entities.variantIds.length > 0 || entities.userIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "StockMovement"
         WHERE "variantId" = ANY($1::uuid[])`,
        entities.variantIds
      );
      await admin.$executeRawUnsafe(
        `DELETE FROM "InventoryReservation"
         WHERE "variantId" = ANY($1::uuid[])
            OR "orderItemId" IN (
              SELECT oi."id" FROM "OrderItem" oi
              JOIN "Order" o ON o."id" = oi."orderId"
              WHERE o."userId" = ANY($2::uuid[])
            )`,
        entities.variantIds,
        entities.userIds
      );
    }

    if (entities.userIds.length > 0 || entities.orderIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "Payment"
         WHERE "orderId" = ANY($1::uuid[])
            OR "orderId" IN (SELECT "id" FROM "Order" WHERE "userId" = ANY($2::uuid[]))`,
        entities.orderIds,
        entities.userIds
      );
      await admin.$executeRawUnsafe(
        `DELETE FROM "OrderItem"
         WHERE "orderId" = ANY($1::uuid[])
            OR "orderId" IN (SELECT "id" FROM "Order" WHERE "userId" = ANY($2::uuid[]))`,
        entities.orderIds,
        entities.userIds
      );
      await admin.$executeRawUnsafe(
        `DELETE FROM "Order"
         WHERE "id" = ANY($1::uuid[]) OR "userId" = ANY($2::uuid[])`,
        entities.orderIds,
        entities.userIds
      );
      await admin.$executeRawUnsafe(
        `DELETE FROM "CartItem"
         WHERE "cartId" IN (SELECT "id" FROM "Cart" WHERE "userId" = ANY($1::uuid[]))`,
        entities.userIds
      );
      await admin.$executeRawUnsafe(
        `DELETE FROM "Cart" WHERE "userId" = ANY($1::uuid[])`,
        entities.userIds
      );
      await admin.$executeRawUnsafe(
        `DELETE FROM "Address" WHERE "userId" = ANY($1::uuid[])`,
        entities.userIds
      );
    }

    if (entities.variantIds.length > 0) {
      await admin.$executeRawUnsafe(
        `DELETE FROM "Inventory" WHERE "variantId" = ANY($1::uuid[])`,
        entities.variantIds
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

  async function seedUserWithSessionAndAddress(suffix: string) {
    const rawToken = `m32_session_token_${suffix}_${randomUUID().replace(/-/g, '')}`;
    const user = await admin!.user.create({
      data: {
        email: `m32-user-${suffix}@test.local`,
        passwordHash: 'test-hash-m32',
        name: `M32 User ${suffix}`,
        role: 'CUSTOMER',
        status: 'ACTIVE',
        sessions: {
          create: {
            tokenHash: hashSessionToken(rawToken),
            expiresAt: new Date(Date.now() + 3600 * 1000),
          },
        },
        addresses: {
          create: {
            recipientName: `Recipient ${suffix}`,
            phone: '+919999999999',
            addressLine1: '42 Commerce Blvd',
            city: 'Bengaluru',
            state: 'KA',
            postalCode: '560001',
            country: 'IN',
            isDefault: true,
          },
        },
      },
      include: { addresses: true },
    });
    tracked.userIds.push(user.id);

    return {
      user,
      token: rawToken,
      addressId: user.addresses[0]!.id,
    };
  }

  async function seedProduct(variantsSpec: Array<{ price: string; onHand: number }>) {
    const tag = randomUUID().slice(0, 8);
    const category = await admin!.category.create({
      data: { name: `M32 Cat ${tag}`, slug: `m32-cat-${tag}` },
    });
    tracked.categoryIds.push(category.id);

    const product = await admin!.product.create({
      data: {
        categoryId: category.id,
        name: `M32 Product ${tag}`,
        slug: `m32-prod-${tag}`,
        status: 'ACTIVE',
        variants: {
          create: variantsSpec.map((spec, i) => ({
            sku: `M32-SKU-${tag}-${i}`,
            name: `Variant ${i}`,
            price: spec.price,
            isDefault: i === 0,
            isActive: true,
            inventory: {
              create: {
                onHand: spec.onHand,
                reserved: 0,
              },
            },
          })),
        },
      },
      include: { variants: { orderBy: { sku: 'asc' } } },
    });
    tracked.productIds.push(product.id);
    for (const v of product.variants) {
      tracked.variantIds.push(v.id);
    }
    return { product, variants: product.variants, tag };
  }

  beforeAll(async () => {
    if (!integrationDb.enabled) {
      throw new Error(integrationDb.reason);
    }
    const { pooledUrl, directUrl, database } = integrationDb;
    admin = new PrismaClient({ datasources: { db: { url: directUrl } } });
    apiDb = new PrismaClient({ datasources: { db: { url: pooledUrl } } });

    try {
      await admin.$queryRawUnsafe('SELECT 1');
    } catch {
      await admin.$queryRawUnsafe('SELECT 1');
    }

    const dbMeta = await admin.$queryRawUnsafe<Array<{ db: string }>>(
      `SELECT current_database() AS "db"`
    );
    expect(dbMeta[0]?.db).toBe(database);
  }, 60_000);

  afterEach(async () => {
    gatewayCalls = 0;
    const toClean = tracked;
    tracked = emptyTracked();
    await cleanupTracked(toClean);
  }, 45_000);

  afterAll(async () => {
    if (admin) {
      await cleanupTracked(tracked);
      const [leaks] = await admin.$queryRawUnsafe<
        Array<{ users: number; products: number; webhooks: number }>
      >(
        `SELECT
           (SELECT COUNT(*)::int FROM "User" WHERE "email" LIKE 'm32-user-%') AS "users",
           (SELECT COUNT(*)::int FROM "Product" WHERE "slug" LIKE 'm32-prod-%') AS "products",
           (SELECT COUNT(*)::int FROM "PaymentWebhookEvent" WHERE "providerEventId" LIKE 'evt_m32_%') AS "webhooks"`
      );
      expect(leaks).toEqual({ users: 0, products: 0, webhooks: 0 });
    }

    await apiDb?.$disconnect();
    await admin?.$disconnect();
  }, 30_000);

  it('1. executes full authenticated customer purchase journey (cart -> checkout -> Razorpay order -> HMAC verify -> stock confirmation)', async () => {
    const tag = randomUUID().slice(0, 8);
    const { user, token, addressId } = await seedUserWithSessionAndAddress(tag);
    const { variants } = await seedProduct([
      { price: '500.00', onHand: 10 },
      { price: '250.00', onHand: 5 },
    ]);
    const app = buildTestApp();

    // Add 2 units of variant 0 (500 * 2 = 1000 >= 999 free shipping threshold -> shipping 0, 18% tax = 180, grandTotal = 1180)
    const addRes = await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ variantId: variants[0]!.id, quantity: 2 });
    expect(addRes.status).toBe(200);
    expect(addRes.body.data.subtotal).toBe('1000.00');

    // Also add 1 unit of variant 1 -> subtotal 1250, tax 225, shipping 0, grandTotal 1475
    const addRes2 = await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ variantId: variants[1]!.id, quantity: 1 });
    expect(addRes2.status).toBe(200);
    expect(addRes2.body.data.subtotal).toBe('1250.00');

    const checkoutRes = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({
        addressId,
        idempotencyKey: `chk-${tag}`,
      });
    expect(checkoutRes.status).toBe(201);
    const order = checkoutRes.body.data;
    tracked.orderIds.push(order.id);
    expect(order.status).toBe('PENDING_PAYMENT');
    expect(order.subtotal).toBe('1250.00');
    expect(order.shippingTotal).toBe('0.00');
    expect(order.taxTotal).toBe('225.00');
    expect(order.grandTotal).toBe('1475.00');

    // Cart should be cleared & inventory reserved
    const cartAfterCheckout = await request(app)
      .get('/api/v1/cart')
      .set('Authorization', `Bearer ${token}`);
    expect(cartAfterCheckout.body.data.items).toHaveLength(0);

    const inv0Reserved = await admin!.inventory.findUniqueOrThrow({ where: { variantId: variants[0]!.id } });
    expect(inv0Reserved.reserved).toBe(2);
    expect(inv0Reserved.onHand).toBe(10);

    // Idempotent checkout replay returns same order without double reservation
    const checkoutReplay = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({ addressId, idempotencyKey: `chk-${tag}` });
    expect(checkoutReplay.status).toBe(200);
    expect(checkoutReplay.body.data.id).toBe(order.id);
    expect(checkoutReplay.body.data.replayed).toBe(true);

    // Create Razorpay test-mode payment order
    const payOrderRes = await request(app)
      .post('/api/v1/payments/razorpay/order')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: order.id });
    expect(payOrderRes.status).toBe(201);
    expect(payOrderRes.body.data.amountPaise).toBe(147500);
    expect(gatewayCalls).toBe(1);

    const { paymentId, providerOrderId } = payOrderRes.body.data;
    const razorpayPaymentId = `pay_m32_${tag}`;
    const signature = createHmac('sha256', TEST_RZP_KEY_SECRET)
      .update(`${providerOrderId}|${razorpayPaymentId}`)
      .digest('hex');

    // Tampered signature must fail
    const badVerify = await request(app)
      .post('/api/v1/payments/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId: order.id,
        paymentId,
        razorpayOrderId: providerOrderId,
        razorpayPaymentId,
        razorpaySignature: '0'.repeat(64),
      });
    expect(badVerify.status).toBe(400);

    // Valid signature confirms Order, Inventory, and SALE StockMovements atomically
    const goodVerify = await request(app)
      .post('/api/v1/payments/razorpay/verify')
      .set('Authorization', `Bearer ${token}`)
      .send({
        orderId: order.id,
        paymentId,
        razorpayOrderId: providerOrderId,
        razorpayPaymentId,
        razorpaySignature: signature,
      });
    expect(goodVerify.status).toBe(200);
    expect(goodVerify.body.data.status).toBe('SUCCEEDED');
    expect(goodVerify.body.data.settlementRole).toBe('PRIMARY');
    expect(goodVerify.body.data.confirmation.confirmations).toHaveLength(2);

    const finalOrder = await admin!.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(finalOrder.status).toBe('CONFIRMED');
    expect(finalOrder.confirmedAt).not.toBeNull();

    const finalInv0 = await admin!.inventory.findUniqueOrThrow({ where: { variantId: variants[0]!.id } });
    expect(finalInv0.onHand).toBe(8);
    expect(finalInv0.reserved).toBe(0);

    const saleCount = await admin!.stockMovement.count({
      where: { type: 'SALE', variantId: { in: [variants[0]!.id, variants[1]!.id] } },
    });
    expect(saleCount).toBe(2);
    expect(user.id).toBeTruthy();
  }, 150_000);

  it('2. blocks unauthenticated callers and enforces cross-user isolation on cart, address, order, and payment', async () => {
    const tag = randomUUID().slice(0, 8);
    const alice = await seedUserWithSessionAndAddress(`${tag}-a`);
    const bob = await seedUserWithSessionAndAddress(`${tag}-b`);
    const { variants } = await seedProduct([{ price: '200.00', onHand: 5 }]);
    const app = buildTestApp();

    // Unauthenticated + spoofed x-user-id header rejected
    const unauth = await request(app)
      .get('/api/v1/cart')
      .set('x-user-id', alice.user.id);
    expect(unauth.status).toBe(401);

    const addAlice = await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ variantId: variants[0]!.id, quantity: 1 });
    expect(addAlice.status).toBe(200);
    const aliceCartItemId = addAlice.body.data.items[0].id;

    // Bob cannot update or delete Alice's cart item
    const bobPatch = await request(app)
      .patch(`/api/v1/cart/items/${aliceCartItemId}`)
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ quantity: 2 });
    expect(bobPatch.status).toBe(403);

    const bobDelete = await request(app)
      .delete(`/api/v1/cart/items/${aliceCartItemId}`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobDelete.status).toBe(403);

    // Bob cannot checkout using Alice's delivery address
    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ variantId: variants[0]!.id, quantity: 1 });

    const bobBadCheckout = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ addressId: alice.addressId });
    expect(bobBadCheckout.status).toBe(403);

    // Alice checks out cleanly; Bob cannot read/cancel/pay Alice's order
    const aliceCheckout = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ addressId: alice.addressId });
    expect(aliceCheckout.status).toBe(201);
    const aliceOrderId = aliceCheckout.body.data.id;
    tracked.orderIds.push(aliceOrderId);

    const bobGetOrder = await request(app)
      .get(`/api/v1/orders/${aliceOrderId}`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobGetOrder.status).toBe(403);

    const bobCancelOrder = await request(app)
      .post(`/api/v1/orders/${aliceOrderId}/cancel`)
      .set('Authorization', `Bearer ${bob.token}`);
    expect(bobCancelOrder.status).toBe(403);

    const bobPayOrder = await request(app)
      .post('/api/v1/payments/razorpay/order')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ orderId: aliceOrderId });
    expect(bobPayOrder.status).toBe(403);
  }, 90_000);

  it('3. verifies Razorpay webhook authenticity, deduplication, amount parity, and releases reservations on failed/cancelled orders', async () => {
    const tag = randomUUID().slice(0, 8);
    const { token, addressId } = await seedUserWithSessionAndAddress(tag);
    const { variants } = await seedProduct([{ price: '400.00', onHand: 6 }]);
    const app = buildTestApp();

    // Order 1: Checkout -> payment order -> tampered/valid webhooks
    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ variantId: variants[0]!.id, quantity: 1 });

    const chk1 = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({ addressId });
    expect(chk1.status).toBe(201);
    const order1 = chk1.body.data; // 400 + 99 shipping + 72 tax = 571.00 (57100 paise)
    tracked.orderIds.push(order1.id);
    expect(order1.grandTotal).toBe('571.00');

    const pay1 = await request(app)
      .post('/api/v1/payments/razorpay/order')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: order1.id });
    expect(pay1.status).toBe(201);
    const rzpOrderId1 = pay1.body.data.providerOrderId;

    // Invalid webhook signature -> 401
    const badWebhook = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('x-razorpay-signature', '0'.repeat(64))
      .send({ event: 'payment.captured', payload: { payment: { entity: { id: 'p', order_id: rzpOrderId1, amount: 57100, currency: 'INR', status: 'captured' } } } });
    expect(badWebhook.status).toBe(401);

    // Mismatched amount webhook -> fails validation cleanly without confirming Order 1
    const mismatchBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: `pay_bad_${tag}`,
            order_id: rzpOrderId1,
            amount: 100,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    });
    const mismatchSig = createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(mismatchBody).digest('hex');
    const mismatchRes = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', mismatchSig)
      .set('x-razorpay-event-id', `evt_m32_bad_${tag}`)
      .send(mismatchBody);
    expect(mismatchRes.status).toBe(200);
    expect(mismatchRes.body.data.outcome).toBe('FAILED_VALIDATION');

    // Valid payment.captured webhook confirms Order 1; duplicate delivery deduplicates cleanly
    const captureBody = JSON.stringify({
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: `pay_good_${tag}`,
            order_id: rzpOrderId1,
            amount: 57100,
            currency: 'INR',
            status: 'captured',
          },
        },
      },
    });
    const captureSig = createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(captureBody).digest('hex');

    const cap1 = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', captureSig)
      .set('x-razorpay-event-id', `evt_m32_cap_${tag}`)
      .send(captureBody);
    expect(cap1.status).toBe(200);
    expect(cap1.body.data.outcome).toBe('CONFIRMED');

    const cap2 = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', captureSig)
      .set('x-razorpay-event-id', `evt_m32_cap_${tag}`)
      .send(captureBody);
    expect(cap2.status).toBe(200);
    expect(cap2.body.data.deduplicated).toBe(true);

    // Order 2: payment.failed webhook cancels order and releases inventory reservation
    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ variantId: variants[0]!.id, quantity: 2 });
    const chk2 = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({ addressId });
    const order2 = chk2.body.data;
    tracked.orderIds.push(order2.id);

    const pay2 = await request(app)
      .post('/api/v1/payments/razorpay/order')
      .set('Authorization', `Bearer ${token}`)
      .send({ orderId: order2.id });
    const rzpOrderId2 = pay2.body.data.providerOrderId;

    const failBody = JSON.stringify({
      event: 'payment.failed',
      payload: {
        payment: {
          entity: {
            id: `pay_fail_${tag}`,
            order_id: rzpOrderId2,
            amount: 100,
            currency: 'INR',
            status: 'failed',
            error_code: 'BAD_REQUEST_ERROR',
            error_description: 'Card declined',
          },
        },
      },
    });
    const failSig = createHmac('sha256', TEST_RZP_WEBHOOK_SECRET).update(failBody).digest('hex');

    const failRes = await request(app)
      .post('/api/v1/webhooks/razorpay')
      .set('Content-Type', 'application/json')
      .set('x-razorpay-signature', failSig)
      .set('x-razorpay-event-id', `evt_m32_fail_${tag}`)
      .send(failBody);
    expect(failRes.status).toBe(200);
    expect(failRes.body.data.outcome).toBe('FAILED_RELEASED');

    const dbOrder2 = await admin!.order.findUniqueOrThrow({ where: { id: order2.id } });
    expect(dbOrder2.status).toBe('CANCELLED');
    expect(dbOrder2.cancellationReason).toBe('PAYMENT_FAILED');

    // Order 3: customer cancellation releases reserved stock cleanly
    await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ variantId: variants[0]!.id, quantity: 2 });
    const chk3 = await request(app)
      .post('/api/v1/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({ addressId });
    const order3 = chk3.body.data;
    tracked.orderIds.push(order3.id);

    const cancelRes = await request(app)
      .post(`/api/v1/orders/${order3.id}/cancel`)
      .set('Authorization', `Bearer ${token}`);
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe('CANCELLED');
    expect(cancelRes.body.data.cancellationReason).toBe('CUSTOMER_CANCELLED');

    // Final stock check: initial 6 - 1 confirmed (Order 1) = 5 onHand, 0 reserved!
    const finalInv = await admin!.inventory.findUniqueOrThrow({ where: { variantId: variants[0]!.id } });
    expect(finalInv.onHand).toBe(5);
    expect(finalInv.reserved).toBe(0);
  }, 150_000);
});
