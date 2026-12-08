import { randomUUID } from 'node:crypto';
import {
  runInTransaction,
  type RunInTransactionOptions,
  type TransactionClient,
} from '@nexora/db';
import { hashPassword } from '../utils/password';

export interface DemoSeedOptions {
  adminEmail?: string;
  adminPassword?: string;
  customerEmail?: string;
  customerPassword?: string;
}

export interface DemoSeedSummary {
  adminUserId: string;
  customerUserId: string;
  categoriesCreatedOrUpdated: number;
  productsCreated: number;
  productsAlreadyPresent: number;
}

const DEMO_CATEGORIES = [
  {
    name: 'Mechanical Keyboards',
    slug: 'mechanical-keyboards',
    description: 'Precision tactile and linear typing instruments.',
  },
  {
    name: 'Studio Audio',
    slug: 'studio-audio',
    description: 'Reference headphones, DACs, and acoustic monitors.',
  },
  {
    name: 'Desk Hardware',
    slug: 'desk-hardware',
    description: 'Machined stands, hubs, and architectural lighting.',
  },
  {
    name: 'Accessories',
    slug: 'accessories',
    description: 'Coiled cables, keycap sets, and woven desk mats.',
  },
] as const;

const DEMO_PRODUCTS = [
  {
    categorySlug: 'mechanical-keyboards',
    name: 'Nexora K1 Gasket 75% Keyboard',
    slug: 'nexora-k1-gasket-75-keyboard',
    brand: 'NEXORA Studio',
    description: 'CNC aluminum 75% mechanical keyboard with hot-swap PCB and PBT keycaps.',
    imageUrl: 'https://images.nexora.example/products/k1-keyboard.jpg',
    sku: 'NXR-K1-BLK-75',
    variantName: 'Anodized Charcoal / Linear',
    price: '8499.00',
    compareAtPrice: '9999.00',
    initialStock: 25,
    attributes: { layout: '75%', switch: 'Linear', finish: 'Charcoal' },
  },
  {
    categorySlug: 'mechanical-keyboards',
    name: 'Nexora K2 Low-Profile 65% Keyboard',
    slug: 'nexora-k2-low-profile-65',
    brand: 'NEXORA Studio',
    description: 'Ultra-slim wireless dual-mode 65% keyboard built for travel and tight desks.',
    imageUrl: 'https://images.nexora.example/products/k2-keyboard.jpg',
    sku: 'NXR-K2-IVR-65',
    variantName: 'Warm Ivory / Tactile',
    price: '6999.00',
    compareAtPrice: null,
    initialStock: 30,
    attributes: { layout: '65%', switch: 'Tactile', finish: 'Ivory' },
  },
  {
    categorySlug: 'studio-audio',
    name: 'Monolith M1 Open-Back Headphones',
    slug: 'monolith-m1-open-back-headphones',
    brand: 'Monolith Acoustics',
    description: 'Planar magnetic studio headphones tuned for transparent mastering detail.',
    imageUrl: 'https://images.nexora.example/products/monolith-m1.jpg',
    sku: 'MNL-M1-PLANAR',
    variantName: 'Matte Slate / 3.5mm + 6.35mm',
    price: '12499.00',
    compareAtPrice: '13999.00',
    initialStock: 15,
    attributes: { driver: 'Planar Magnetic', impedanceOhm: 38 },
  },
  {
    categorySlug: 'studio-audio',
    name: 'Arc Desktop DAC & Headphone Amp',
    slug: 'arc-desktop-dac-amp',
    brand: 'Monolith Acoustics',
    description: 'Balanced USB-C DAC with stepped relay volume control and zero-noise floor.',
    imageUrl: 'https://images.nexora.example/products/arc-dac.jpg',
    sku: 'MNL-ARC-DAC01',
    variantName: 'Brushed Graphite',
    price: '5499.00',
    compareAtPrice: null,
    initialStock: 20,
    attributes: { input: 'USB-C', outputs: '4.4mm Balanced + 6.35mm' },
  },
  {
    categorySlug: 'desk-hardware',
    name: 'Vektor Machined Laptop Riser',
    slug: 'vektor-machined-laptop-riser',
    brand: 'NEXORA Atelier',
    description: 'Bead-blasted aluminum stand angled at 16 degrees with integrated cable channel.',
    imageUrl: 'https://images.nexora.example/products/vektor-riser.jpg',
    sku: 'NXR-VKT-STD16',
    variantName: 'Space Charcoal',
    price: '2999.00',
    compareAtPrice: '3499.00',
    initialStock: 40,
    attributes: { material: '6061 Aluminum', angleDeg: 16 },
  },
  {
    categorySlug: 'desk-hardware',
    name: 'Lumen Asymmetric Monitor Light Bar',
    slug: 'lumen-monitor-light-bar',
    brand: 'NEXORA Atelier',
    description: 'CRI 97+ glare-free architectural task lighting with wireless brass rotary puck.',
    imageUrl: 'https://images.nexora.example/products/lumen-bar.jpg',
    sku: 'NXR-LMN-BAR01',
    variantName: 'Charcoal + Sand Brass Dial',
    price: '4299.00',
    compareAtPrice: null,
    initialStock: 22,
    attributes: { cri: '97+', colorTempK: '2700K-6500K' },
  },
  {
    categorySlug: 'accessories',
    name: 'Merino Wool Felt Desk Mat',
    slug: 'merino-wool-felt-desk-mat',
    brand: 'NEXORA Atelier',
    description: '4mm dense German merino wool mat with natural rubber anti-slip backing.',
    imageUrl: 'https://images.nexora.example/products/merino-mat.jpg',
    sku: 'NXR-MAT-900',
    variantName: 'Large 900x400mm / Charcoal',
    price: '1499.00',
    compareAtPrice: '1799.00',
    initialStock: 60,
    attributes: { dimensionsMm: '900x400x4', material: 'Merino Felt' },
  },
  {
    categorySlug: 'accessories',
    name: 'Aviator Coiled USB-C Keyboard Cable',
    slug: 'aviator-coiled-usbc-cable',
    brand: 'NEXORA Studio',
    description: 'Double-sleeved paracord coiled cable with CNC push-pull quick connector.',
    imageUrl: 'https://images.nexora.example/products/coiled-cable.jpg',
    sku: 'NXR-CBL-TEAL',
    variantName: 'Deep Teal / 1.8m',
    price: '1199.00',
    compareAtPrice: null,
    initialStock: 50,
    attributes: { connector: 'USB-C to USB-A', color: 'Deep Teal' },
  },
] as const;

async function upsertUserInTx(
  tx: TransactionClient,
  input: { name: string; email: string; passwordHash: string; role: 'ADMIN' | 'CUSTOMER' }
): Promise<string> {
  const email = input.email.trim().toLowerCase();
  const existing = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id"::text AS "id" FROM "User" WHERE "email" = $1 LIMIT 1`,
    email
  );
  if (existing[0]) {
    return existing[0].id;
  }

  const userId = randomUUID();
  await tx.$executeRawUnsafe(
    `INSERT INTO "User" (
       "id", "name", "email", "passwordHash", "role", "status", "emailVerifiedAt", "createdAt", "updatedAt"
     )
     VALUES ($1::uuid, $2, $3, $4, $5::"UserRole", 'ACTIVE'::"UserStatus", NOW(), NOW(), NOW())
     ON CONFLICT ("email") DO NOTHING`,
    userId,
    input.name,
    email,
    input.passwordHash,
    input.role
  );

  const resolved = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `SELECT "id"::text AS "id" FROM "User" WHERE "email" = $1 LIMIT 1`,
    email
  );
  return resolved[0]!.id;
}

export async function runDemoSeed(
  options: DemoSeedOptions = {},
  txOptions?: RunInTransactionOptions
): Promise<DemoSeedSummary> {
  const adminEmail = (options.adminEmail ?? process.env.SEED_ADMIN_EMAIL ?? 'admin@nexora.dev')
    .trim()
    .toLowerCase();
  const adminPassword =
    options.adminPassword ?? process.env.SEED_ADMIN_PASSWORD ?? 'NexoraAdmin#2026!';
  const customerEmail = (
    options.customerEmail ??
    process.env.SEED_CUSTOMER_EMAIL ??
    'customer@nexora.dev'
  )
    .trim()
    .toLowerCase();
  const customerPassword =
    options.customerPassword ?? process.env.SEED_CUSTOMER_PASSWORD ?? 'NexoraCustomer#2026!';

  const [adminPasswordHash, customerPasswordHash] = await Promise.all([
    hashPassword(adminPassword),
    hashPassword(customerPassword),
  ]);

  return runInTransaction(async (tx: TransactionClient) => {
    const adminUserId = await upsertUserInTx(tx, {
      name: 'NEXORA Admin',
      email: adminEmail,
      passwordHash: adminPasswordHash,
      role: 'ADMIN',
    });

    const customerUserId = await upsertUserInTx(tx, {
      name: 'NEXORA Customer',
      email: customerEmail,
      passwordHash: customerPasswordHash,
      role: 'CUSTOMER',
    });

    const existingCustomerAddress = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT "id"::text AS "id" FROM "Address" WHERE "userId" = $1::uuid LIMIT 1`,
      customerUserId
    );
    if (existingCustomerAddress.length === 0) {
      await tx.$executeRawUnsafe(
        `INSERT INTO "Address" (
           "id", "userId", "recipientName", "phone", "addressLine1", "city", "state", "postalCode", "country", "isDefault", "createdAt", "updatedAt"
         )
         VALUES (
           $1::uuid, $2::uuid, 'NEXORA Customer', '+919999900001', '42 Indiranagar 100ft Road', 'Bengaluru', 'Karnataka', '560038', 'IN', true, NOW(), NOW()
         )`,
        randomUUID(),
        customerUserId
      );
    }

    const categoryMap = new Map<string, string>();
    for (const category of DEMO_CATEGORIES) {
      const catId = randomUUID();
      const rows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO "Category" ("id", "name", "slug", "description", "isActive", "createdAt", "updatedAt")
         VALUES ($1::uuid, $2, $3, $4, true, NOW(), NOW())
         ON CONFLICT ("slug") DO UPDATE
           SET "name" = EXCLUDED."name",
               "description" = EXCLUDED."description",
               "isActive" = true,
               "updatedAt" = NOW()
         RETURNING "id"::text AS "id"`,
        catId,
        category.name,
        category.slug,
        category.description
      );
      categoryMap.set(category.slug, rows[0]!.id);
    }

    let productsCreated = 0;
    let productsAlreadyPresent = 0;

    for (const item of DEMO_PRODUCTS) {
      const existingProduct = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT "id"::text AS "id" FROM "Product" WHERE "slug" = $1 LIMIT 1`,
        item.slug
      );
      if (existingProduct.length > 0) {
        productsAlreadyPresent += 1;
        continue;
      }

      const categoryId = categoryMap.get(item.categorySlug)!;
      const productId = randomUUID();
      const variantId = randomUUID();

      await tx.$executeRawUnsafe(
        `INSERT INTO "Product" (
           "id", "categoryId", "name", "slug", "description", "brand", "status", "createdAt", "updatedAt"
         )
         VALUES (
           $1::uuid, $2::uuid, $3, $4, $5, $6, 'ACTIVE'::"ProductStatus", NOW(), NOW()
         )`,
        productId,
        categoryId,
        item.name,
        item.slug,
        item.description,
        item.brand
      );

      await tx.$executeRawUnsafe(
        `INSERT INTO "ProductVariant" (
           "id", "productId", "sku", "name", "attributes", "price", "compareAtPrice", "isDefault", "isActive", "createdAt", "updatedAt"
         )
         VALUES (
           $1::uuid, $2::uuid, $3, $4, $5::jsonb, $6::numeric(12,2), $7::numeric(12,2), true, true, NOW(), NOW()
         )`,
        variantId,
        productId,
        item.sku,
        item.variantName,
        JSON.stringify(item.attributes),
        item.price,
        item.compareAtPrice
      );

      await tx.$executeRawUnsafe(
        `INSERT INTO "Inventory" ("id", "variantId", "onHand", "reserved", "updatedAt")
         VALUES ($1::uuid, $2::uuid, $3, 0, NOW())`,
        randomUUID(),
        variantId,
        item.initialStock
      );

      await tx.$executeRawUnsafe(
        `INSERT INTO "StockMovement" (
           "id", "variantId", "type", "quantity", "referenceType", "referenceId", "note", "createdAt"
         )
         VALUES (
           $1::uuid, $2::uuid, 'RECEIPT'::"StockMovementType", $3, 'DEMO_SEED', $4, 'Initial demo catalog seed stock', NOW()
         )`,
        randomUUID(),
        variantId,
        item.initialStock,
        productId
      );

      await tx.$executeRawUnsafe(
        `INSERT INTO "ProductImage" ("id", "productId", "imageUrl", "altText", "sortOrder", "createdAt")
         VALUES ($1::uuid, $2::uuid, $3, $4, 0, NOW())`,
        randomUUID(),
        productId,
        item.imageUrl,
        item.name
      );

      productsCreated += 1;
    }

    return {
      adminUserId,
      customerUserId,
      categoriesCreatedOrUpdated: DEMO_CATEGORIES.length,
      productsCreated,
      productsAlreadyPresent,
    };
  }, { timeout: 90_000, ...txOptions });
}
