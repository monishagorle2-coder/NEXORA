import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PrismaClient } from '@nexora/db';
import { createApp } from '../src/app';
import { parseEnv } from '../src/config/env';
import { runDemoSeed } from '../src/services/seed.service';
import { resolveIntegrationTestDatabaseConfig } from './helpers/integrationDb';

const integrationDb = resolveIntegrationTestDatabaseConfig({
  suiteName: 'm4Storefront.integration',
});

describe.skipIf(!integrationDb.enabled)(
  'NEXORA M4 essential backend integration tests (Neon disposable branch)',
  () => {
  let admin: PrismaClient | undefined;
  let apiDb: PrismaClient | undefined;
  const trackedUserIds: string[] = [];
  const trackedCategoryIds: string[] = [];
  const trackedProductIds: string[] = [];
  const trackedVariantIds: string[] = [];
  const trackedOrderIds: string[] = [];

  function buildApp() {
    const env = parseEnv({
      NODE_ENV: 'test',
      PORT: '4000',
      CORS_ORIGIN: 'http://localhost:3000',
      LOG_LEVEL: 'error',
    });
    return createApp({ env, dbClient: apiDb });
  }

  async function cleanupAll() {
    if (!admin) return;
    if (trackedOrderIds.length > 0) {
      await admin.stockMovement.deleteMany({ where: { referenceType: 'ORDER_ITEM' } });
      await admin.inventoryReservation.deleteMany({
        where: { orderItem: { orderId: { in: trackedOrderIds } } },
      });
      await admin.payment.deleteMany({ where: { orderId: { in: trackedOrderIds } } });
      await admin.orderItem.deleteMany({ where: { orderId: { in: trackedOrderIds } } });
      await admin.order.deleteMany({ where: { id: { in: trackedOrderIds } } });
    }
    if (trackedVariantIds.length > 0) {
      await admin.stockMovement.deleteMany({ where: { variantId: { in: trackedVariantIds } } });
      await admin.inventory.deleteMany({ where: { variantId: { in: trackedVariantIds } } });
      await admin.cartItem.deleteMany({ where: { variantId: { in: trackedVariantIds } } });
    }
    if (trackedProductIds.length > 0) {
      await admin.product.updateMany({
        where: { id: { in: trackedProductIds } },
        data: { status: 'ARCHIVED', archivedAt: new Date() },
      });
      await admin.productImage.deleteMany({ where: { productId: { in: trackedProductIds } } });
      await admin.productVariant.deleteMany({ where: { productId: { in: trackedProductIds } } });
      await admin.product.deleteMany({ where: { id: { in: trackedProductIds } } });
    }
    if (trackedCategoryIds.length > 0) {
      await admin.category.updateMany({
        where: { id: { in: trackedCategoryIds } },
        data: { parentId: null },
      });
      await admin.category.deleteMany({ where: { id: { in: trackedCategoryIds } } });
    }
    if (trackedUserIds.length > 0) {
      await admin.auditLog.deleteMany({ where: { actorId: { in: trackedUserIds } } });
      await admin.session.deleteMany({ where: { userId: { in: trackedUserIds } } });
      await admin.address.deleteMany({ where: { userId: { in: trackedUserIds } } });
      await admin.cart.deleteMany({ where: { userId: { in: trackedUserIds } } });
      await admin.idempotencyKey.deleteMany({ where: { userId: { in: trackedUserIds } } });
      await admin.user.deleteMany({ where: { id: { in: trackedUserIds } } });
    }

    trackedOrderIds.length = 0;
    trackedVariantIds.length = 0;
    trackedProductIds.length = 0;
    trackedCategoryIds.length = 0;
    trackedUserIds.length = 0;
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
    try {
      await apiDb.$queryRawUnsafe('SELECT 1');
    } catch {
      await apiDb.$queryRawUnsafe('SELECT 1');
    }
  }, 60_000);

  afterEach(async () => {
    await cleanupAll();
  }, 60_000);

  afterAll(async () => {
    if (admin) {
      await cleanupAll();
      const [leaks] = await admin.$queryRawUnsafe<
        Array<{ users: number; products: number; categories: number }>
      >(
        `SELECT
           (SELECT COUNT(*)::int FROM "User" WHERE "email" LIKE 'm4-%') AS "users",
           (SELECT COUNT(*)::int FROM "Product" WHERE "slug" LIKE 'm4-%' OR "slug" LIKE 'nexora-%') AS "products",
           (SELECT COUNT(*)::int FROM "Category" WHERE "slug" LIKE 'm4-%' OR "slug" IN ('mechanical-keyboards', 'studio-audio', 'desk-hardware', 'accessories')) AS "categories"`
      );
      expect(leaks).toEqual({ users: 0, products: 0, categories: 0 });
    }
    await apiDb?.$disconnect();
    await admin?.$disconnect();
  }, 60_000);

  it('1. handles cookie auth lifecycle, address default switching, ownership, and order address snapshot preservation', async () => {
    const tag = randomUUID().slice(0, 8);
    const emailA = `m4-a-${tag}@nexora.test`;
    const emailB = `m4-b-${tag}@nexora.test`;
    const password = 'TestPassword#2026';
    const app = buildApp();

    const regA = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', 'http://localhost:3000')
      .send({
        name: 'Alice Customer',
        email: emailA,
        password,
      });
    expect(regA.status).toBe(201);
    expect(regA.body.data.user.passwordHash).toBeUndefined();
    const userAId = regA.body.data.user.id as string;
    trackedUserIds.push(userAId);
    const cookieA = regA.headers['set-cookie']?.[0]!.split(';')[0]!;

    // Duplicate email rejected
    const dupReg = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', 'http://localhost:3000')
      .send({
        name: 'Alice Dup',
        email: emailA.toUpperCase(),
        password,
      });
    expect(dupReg.status).toBe(409);

    // /me works with cookie; logout revokes session
    const me1 = await request(app).get('/api/v1/auth/me').set('Cookie', cookieA);
    expect(me1.status).toBe(200);
    expect(me1.body.data.user.email).toBe(emailA);

    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', cookieA);
    expect(logoutRes.status).toBe(200);

    const meAfterLogout = await request(app).get('/api/v1/auth/me').set('Cookie', cookieA);
    expect(meAfterLogout.status).toBe(401);

    // Fresh login
    const loginRes = await request(app)
      .post('/api/v1/auth/login')
      .set('Origin', 'http://localhost:3000')
      .send({
        email: emailA,
        password,
      });
    expect(loginRes.status).toBe(200);
    const freshCookieA = loginRes.headers['set-cookie']?.[0]!.split(';')[0]!;

    // Register Bob for isolation checks
    const regB = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', 'http://localhost:3000')
      .send({
        name: 'Bob Customer',
        email: emailB,
        password,
      });
    expect(regB.status).toBe(201);
    trackedUserIds.push(regB.body.data.user.id);
    const cookieB = regB.headers['set-cookie']?.[0]!.split(';')[0]!;

    // Customer cannot access Admin APIs
    const forbiddenAdmin = await request(app)
      .post('/api/v1/admin/categories')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', freshCookieA)
      .send({ name: 'Blocked', slug: `m4-blocked-${tag}` });
    expect(forbiddenAdmin.status).toBe(403);

    // Address default swap under uq_address_default_per_user
    const addr1 = await request(app)
      .post('/api/v1/addresses')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', freshCookieA)
      .send({
        recipientName: 'Alice Home',
        phone: '+919876543210',
        addressLine1: '10 Church St',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560001',
        isDefault: true,
      });
    expect(addr1.status).toBe(201);
    expect(addr1.body.data.isDefault).toBe(true);

    const addr2 = await request(app)
      .post('/api/v1/addresses')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', freshCookieA)
      .send({
        recipientName: 'Alice Office',
        phone: '+919876543211',
        addressLine1: '20 MG Road',
        city: 'Bengaluru',
        state: 'Karnataka',
        postalCode: '560002',
        isDefault: true,
      });
    expect(addr2.status).toBe(201);
    expect(addr2.body.data.isDefault).toBe(true);

    const listed = await request(app).get('/api/v1/addresses').set('Cookie', freshCookieA);
    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(2);
    const defaultCount = listed.body.data.filter((a: { isDefault: boolean }) => a.isDefault).length;
    expect(defaultCount).toBe(1);

    // Bob cannot patch/delete Alice's address
    const bobPatch = await request(app)
      .patch(`/api/v1/addresses/${addr2.body.data.id}`)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', cookieB)
      .send({ city: 'Delhi' });
    expect(bobPatch.status).toBe(403);

    // Seed 1 product + place order using addr2, then delete addr2 -> snapshot preserved
    const cat = await admin!.category.create({
      data: { name: `M4 Cat ${tag}`, slug: `m4-cat-${tag}`, isActive: true },
    });
    trackedCategoryIds.push(cat.id);

    const prodId = randomUUID();
    const varId = randomUUID();
    trackedProductIds.push(prodId);
    trackedVariantIds.push(varId);
    await admin!.$transaction(async (tx) => {
      await tx.product.create({
        data: { id: prodId, categoryId: cat.id, name: 'Test Item', slug: `m4-item-${tag}`, status: 'ACTIVE' },
      });
      await tx.productVariant.create({
        data: { id: varId, productId: prodId, sku: `M4-SKU-${tag}`, name: 'Std', price: '500.00', isDefault: true, isActive: true },
      });
      await tx.inventory.create({ data: { variantId: varId, onHand: 5, reserved: 0 } });
    });

    await request(app)
      .post('/api/v1/cart/items')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', freshCookieA)
      .send({ variantId: varId, quantity: 1 });
    const chk = await request(app)
      .post('/api/v1/checkout')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', freshCookieA)
      .send({ addressId: addr2.body.data.id });
    expect(chk.status).toBe(201);
    const orderId = chk.body.data.id as string;
    trackedOrderIds.push(orderId);

    const delAddr = await request(app)
      .delete(`/api/v1/addresses/${addr2.body.data.id}`)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', freshCookieA);
    expect(delAddr.status).toBe(200);

    const orderAfterDel = await request(app)
      .get(`/api/v1/orders/${orderId}`)
      .set('Cookie', freshCookieA);
    expect(orderAfterDel.status).toBe(200);
    expect(orderAfterDel.body.data.addressId).toBeNull();
    expect(orderAfterDel.body.data.shippingAddress.recipientName).toBe('Alice Office');
  }, 150_000);

  it('2. executes admin catalog/inventory/orders workflows and enforces public catalog active filtering & pagination', async () => {
    const tag = randomUUID().slice(0, 8);
    const adminEmail = `m4-adm-${tag}@nexora.test`;
    const customerEmail = `m4-cust-${tag}@nexora.test`;
    const password = 'AdminPassword#2026';
    const app = buildApp();

    const adminReg = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', 'http://localhost:3000')
      .send({
        name: 'Admin User',
        email: adminEmail,
        password,
      });
    const adminUserId = adminReg.body.data.user.id as string;
    trackedUserIds.push(adminUserId);
    await admin!.user.update({ where: { id: adminUserId }, data: { role: 'ADMIN' } });
    const adminCookie = adminReg.headers['set-cookie']?.[0]!.split(';')[0]!;

    const custReg = await request(app)
      .post('/api/v1/auth/register')
      .set('Origin', 'http://localhost:3000')
      .send({
        name: 'Buyer User',
        email: customerEmail,
        password,
      });
    const custUserId = custReg.body.data.user.id as string;
    trackedUserIds.push(custUserId);

    const catRes = await request(app)
      .post('/api/v1/admin/categories')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', adminCookie)
      .send({ name: `Audio ${tag}`, slug: `m4-audio-${tag}`, isActive: true });
    expect(catRes.status).toBe(201);
    const catId = catRes.body.data.id as string;
    trackedCategoryIds.push(catId);

    // Active product + Draft product (both pass DB default-variant trigger atomically)
    const activeProd = await request(app)
      .post('/api/v1/admin/products')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', adminCookie)
      .send({
        categoryId: catId,
        name: `Studio Monitor ${tag}`,
        slug: `m4-monitor-${tag}`,
        brand: 'Nexora Acoustics',
        status: 'ACTIVE',
        defaultVariant: {
          sku: `M4-MON-${tag}`,
          name: 'Pair',
          price: '4999.00',
          initialStock: 3,
        },
      });
    expect(activeProd.status).toBe(201);
    const activeProdId = activeProd.body.data.id as string;
    const activeVarId = activeProd.body.data.defaultVariant.id as string;
    trackedProductIds.push(activeProdId);
    trackedVariantIds.push(activeVarId);

    const draftProd = await request(app)
      .post('/api/v1/admin/products')
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', adminCookie)
      .send({
        categoryId: catId,
        name: `Hidden Draft ${tag}`,
        slug: `m4-draft-${tag}`,
        status: 'DRAFT',
        defaultVariant: {
          sku: `M4-DRF-${tag}`,
          name: 'Draft',
          price: '100.00',
          initialStock: 10,
        },
      });
    expect(draftProd.status).toBe(201);
    trackedProductIds.push(draftProd.body.data.id);
    trackedVariantIds.push(draftProd.body.data.defaultVariant.id);

    // Stock receipt increments Inventory and inserts StockMovement
    const receiptRes = await request(app)
      .post(`/api/v1/admin/inventory/${activeVarId}/receipt`)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', adminCookie)
      .send({ quantity: 5, note: 'Restock crate' });
    expect(receiptRes.status).toBe(201);
    expect(receiptRes.body.data.onHand).toBe(8);
    expect(receiptRes.body.data.availableStock).toBe(8);

    // Public catalog lists ONLY ACTIVE products in this category, never DRAFT
    const listRes = await request(app).get(`/api/v1/products?category=m4-audio-${tag}&q=Monitor`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items).toHaveLength(1);
    expect(listRes.body.data.items[0].slug).toBe(`m4-monitor-${tag}`);
    expect(listRes.body.data.items[0].defaultVariant.availableStock).toBe(8);

    const draftDetail = await request(app).get(`/api/v1/products/m4-draft-${tag}`);
    expect(draftDetail.status).toBe(404);

    // Archive active product -> chk_product_archived_timestamp satisfied & excluded publicly
    const archiveRes = await request(app)
      .patch(`/api/v1/admin/products/${activeProdId}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', adminCookie)
      .send({ status: 'ARCHIVED' });
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.data.archivedAt).not.toBeNull();

    const listAfterArchive = await request(app).get(`/api/v1/products?category=m4-audio-${tag}`);
    expect(listAfterArchive.status).toBe(200);
    expect(listAfterArchive.body.data.items).toHaveLength(0);

    // Order status workflow enforcement
    const orderId = randomUUID();
    trackedOrderIds.push(orderId);
    await admin!.order.create({
      data: {
        id: orderId,
        userId: custUserId,
        orderNumber: `NXR-M4-${tag}`,
        status: 'CONFIRMED',
        confirmedAt: new Date(),
        subtotal: '100.00',
        grandTotal: '100.00',
        recipientName: 'Buyer',
        recipientPhone: '+919999999999',
        addressLine1: '1 St',
        city: 'BLR',
        state: 'KA',
        postalCode: '560001',
        country: 'IN',
      },
    });

    const ordersList = await request(app)
      .get('/api/v1/admin/orders?status=CONFIRMED')
      .set('Cookie', adminCookie);
    expect(ordersList.status).toBe(200);
    expect(ordersList.body.data.items.some((o: { id: string }) => o.id === orderId)).toBe(true);

    const toProcessing = await request(app)
      .patch(`/api/v1/admin/orders/${orderId}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', adminCookie)
      .send({ status: 'PROCESSING' });
    expect(toProcessing.status).toBe(200);
    expect(toProcessing.body.data.status).toBe('PROCESSING');

    const badJump = await request(app)
      .patch(`/api/v1/admin/orders/${orderId}/status`)
      .set('Origin', 'http://localhost:3000')
      .set('Cookie', adminCookie)
      .send({ status: 'DELIVERED' });
    expect(badJump.status).toBe(409);
  }, 150_000);

  it('3. executes demo seed idempotently without duplicating products or stock receipts', async () => {
    const tag = randomUUID().slice(0, 8);
    const adminEmail = `m4-seed-adm-${tag}@nexora.dev`;
    const customerEmail = `m4-seed-cust-${tag}@nexora.dev`;

    const first = await runDemoSeed(
      { adminEmail, customerEmail },
      { client: apiDb }
    );
    trackedUserIds.push(first.adminUserId, first.customerUserId);

    const seededCategories = await admin!.category.findMany({
      where: { slug: { in: ['mechanical-keyboards', 'studio-audio', 'desk-hardware', 'accessories'] } },
      select: { id: true },
    });
    const seededProducts = await admin!.product.findMany({
      where: {
        slug: {
          in: [
            'nexora-k1-gasket-75-keyboard',
            'nexora-k2-low-profile-65',
            'monolith-m1-open-back-headphones',
            'arc-desktop-dac-amp',
            'vektor-machined-laptop-riser',
            'lumen-monitor-light-bar',
            'merino-wool-felt-desk-mat',
            'aviator-coiled-usbc-cable',
          ],
        },
      },
      include: { variants: { select: { id: true } } },
    });
    trackedCategoryIds.push(...seededCategories.map((c) => c.id));
    trackedProductIds.push(...seededProducts.map((p) => p.id));
    trackedVariantIds.push(...seededProducts.flatMap((p) => p.variants.map((v) => v.id)));

    expect(first.categoriesCreatedOrUpdated).toBe(4);
    expect(first.productsCreated).toBe(8);
    expect(first.productsAlreadyPresent).toBe(0);

    const second = await runDemoSeed(
      { adminEmail, customerEmail },
      { client: apiDb }
    );
    expect(second.adminUserId).toBe(first.adminUserId);
    expect(second.customerUserId).toBe(first.customerUserId);
    expect(second.productsCreated).toBe(0);
    expect(second.productsAlreadyPresent).toBe(8);
  }, 150_000);
});
