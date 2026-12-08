import { randomUUID } from 'node:crypto';
import {
  runInTransaction,
  type RunInTransactionOptions,
  type TransactionClient,
} from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../utils/money';
import { productImageUrlSchema } from '../utils/imageUrl';
import { rethrowMappedDbError } from './dbErrors';
import { releaseReservationInTx } from './inventoryReservation.service';

const slugRegex = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const createCategorySchema = z.object({
  actorUserId: z.string().uuid(),
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().min(2).max(160).toLowerCase().regex(slugRegex),
  description: z.string().trim().max(2000).nullable().optional(),
  parentId: z.string().uuid().nullable().optional(),
  isActive: z.boolean().default(true),
});

const productImageInputSchema = z.object({
  imageUrl: productImageUrlSchema,
  altText: z.string().trim().max(255).nullable().optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
});

const createProductSchema = z.object({
  actorUserId: z.string().uuid(),
  categoryId: z.string().uuid(),
  name: z.string().trim().min(2).max(200),
  slug: z.string().trim().min(2).max(220).toLowerCase().regex(slugRegex),
  description: z.string().trim().max(5000).nullable().optional(),
  brand: z.string().trim().max(120).nullable().optional(),
  status: z.enum(['DRAFT', 'ACTIVE']).default('ACTIVE'),
  images: z.array(productImageInputSchema).max(10).default([]),
  defaultVariant: z.object({
    sku: z.string().trim().min(2).max(100),
    name: z.string().trim().min(1).max(160),
    price: z.union([z.string().trim().min(1), z.number().nonnegative()]),
    compareAtPrice: z
      .union([z.string().trim().min(1), z.number().nonnegative(), z.null()])
      .optional(),
    attributes: z.record(z.string(), z.unknown()).default({}),
    initialStock: z.number().int().min(0).max(1_000_000).default(0),
  }),
});

const updateProductStatusSchema = z.object({
  actorUserId: z.string().uuid(),
  productId: z.string().uuid(),
  status: z.enum(['DRAFT', 'ACTIVE', 'ARCHIVED']),
});

const stockReceiptSchema = z.object({
  actorUserId: z.string().uuid(),
  variantId: z.string().uuid(),
  quantity: z.number().int().min(1).max(1_000_000),
  note: z.string().trim().max(500).optional(),
});

const listAdminOrdersQuerySchema = z.object({
  status: z
    .enum([
      'PENDING_PAYMENT',
      'CONFIRMED',
      'PROCESSING',
      'SHIPPED',
      'DELIVERED',
      'CANCELLED',
      'REFUNDED',
    ])
    .optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const updateAdminOrderStatusSchema = z.object({
  actorUserId: z.string().uuid(),
  orderId: z.string().uuid(),
  status: z.enum(['PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED']),
  note: z.string().trim().max(500).optional(),
});

const ALLOWED_ORDER_TRANSITIONS: Record<string, ReadonlyArray<string>> = {
  PENDING_PAYMENT: ['CANCELLED'],
  CONFIRMED: ['PROCESSING'],
  PROCESSING: ['SHIPPED'],
  SHIPPED: ['DELIVERED'],
  DELIVERED: [],
  CANCELLED: [],
  REFUNDED: [],
};

export interface AdminCategoryView {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  description: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AdminProductCreatedView {
  id: string;
  categoryId: string;
  name: string;
  slug: string;
  description: string | null;
  brand: string | null;
  status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
  defaultVariant: {
    id: string;
    sku: string;
    name: string;
    price: string;
    compareAtPrice: string | null;
    onHand: number;
    reserved: number;
    availableStock: number;
  };
  images: Array<{
    id: string;
    imageUrl: string;
    altText: string | null;
    sortOrder: number;
  }>;
  createdAt: string;
}

export interface AdminOrderSummaryView {
  id: string;
  orderNumber: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  status: string;
  cancellationReason: string | null;
  currency: string;
  grandTotal: string;
  itemCount: number;
  createdAt: string;
  confirmedAt: string | null;
  cancelledAt: string | null;
}

export interface AdminOrderListResult {
  items: AdminOrderSummaryView[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface AdminOrderDetailView {
  id: string;
  orderNumber: string;
  status: string;
  cancellationReason: string | null;
  expiresAt: string | null;
  confirmedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  currency: string;
  subtotal: string;
  discountTotal: string;
  shippingTotal: string;
  taxTotal: string;
  grandTotal: string;
  customer: {
    id: string;
    name: string;
    email: string;
  };
  shippingAddress: {
    recipientName: string;
    recipientPhone: string;
    addressLine1: string;
    addressLine2: string | null;
    city: string;
    state: string;
    postalCode: string;
    country: string;
  };
  items: Array<{
    id: string;
    variantId: string | null;
    productName: string;
    variantName: string;
    sku: string;
    unitPrice: string;
    quantity: number;
    lineTotal: string;
  }>;
  payments: Array<{
    id: string;
    provider: string;
    providerOrderId: string | null;
    providerPaymentId: string | null;
    amount: string;
    currency: string;
    status: string;
    settlementRole: string;
    createdAt: string;
  }>;
}

function toIso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

function toNullableIso(value: Date | string | null): string | null {
  return value ? toIso(value) : null;
}

function normalizePrice(value: string | number): string {
  const minor = decimalToMinorUnits(value);
  return minorUnitsToDecimalString(minor);
}

async function writeAuditLogInTx(
  tx: TransactionClient,
  input: {
    actorId: string;
    action: string;
    entityType: string;
    entityId: string;
    metadata?: Record<string, unknown>;
  }
): Promise<void> {
  await tx.$executeRawUnsafe(
    `INSERT INTO "AuditLog" ("id", "actorId", "action", "entityType", "entityId", "metadata", "createdAt")
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::jsonb, NOW())`,
    randomUUID(),
    input.actorId,
    input.action,
    input.entityType,
    input.entityId,
    JSON.stringify(input.metadata ?? {})
  );
}

export async function createAdminCategory(
  input: {
    actorUserId: string;
    name: string;
    slug: string;
    description?: string | null;
    parentId?: string | null;
    isActive?: boolean;
  },
  txOptions?: RunInTransactionOptions
): Promise<AdminCategoryView> {
  const parsed = createCategorySchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADMIN_INPUT', 'Valid category name and lowercase slug are required');
  }

  const data = parsed.data;
  const categoryId = randomUUID();

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      if (data.parentId) {
        const parentRows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT "id"::text AS "id" FROM "Category" WHERE "id" = $1::uuid FOR SHARE`,
          data.parentId
        );
        if (parentRows.length === 0) {
          throw new AppError(404, 'PARENT_CATEGORY_NOT_FOUND', 'Parent category was not found');
        }
      }

      const rows = await tx.$queryRawUnsafe<
        Array<{
          id: string;
          parentId: string | null;
          name: string;
          slug: string;
          description: string | null;
          isActive: boolean;
          createdAt: Date | string;
          updatedAt: Date | string;
        }>
      >(
        `INSERT INTO "Category" (
           "id", "parentId", "name", "slug", "description", "isActive", "createdAt", "updatedAt"
         )
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, NOW(), NOW())
         ON CONFLICT ("slug") DO NOTHING
         RETURNING
           "id"::text AS "id",
           "parentId"::text AS "parentId",
           "name",
           "slug",
           "description",
           "isActive",
           "createdAt",
           "updatedAt"`,
        categoryId,
        data.parentId ?? null,
        data.name,
        data.slug,
        data.description ?? null,
        data.isActive
      );

      const created = rows[0];
      if (!created) {
        throw new AppError(409, 'CATEGORY_SLUG_EXISTS', 'A category with this slug already exists');
      }

      await writeAuditLogInTx(tx, {
        actorId: data.actorUserId,
        action: 'ADMIN_CREATE_CATEGORY',
        entityType: 'CATEGORY',
        entityId: created.id,
        metadata: { slug: created.slug },
      });

      return {
        ...created,
        createdAt: toIso(created.createdAt),
        updatedAt: toIso(created.updatedAt),
      };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function createAdminProduct(
  input: {
    actorUserId: string;
    categoryId: string;
    name: string;
    slug: string;
    description?: string | null;
    brand?: string | null;
    status?: 'DRAFT' | 'ACTIVE';
    images?: Array<{ imageUrl: string; altText?: string | null; sortOrder?: number }>;
    defaultVariant: {
      sku: string;
      name: string;
      price: string | number;
      compareAtPrice?: string | number | null;
      attributes?: Record<string, unknown>;
      initialStock?: number;
    };
  },
  txOptions?: RunInTransactionOptions
): Promise<AdminProductCreatedView> {
  const parsed = createProductSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADMIN_INPUT', 'Invalid product or default variant payload');
  }

  const data = parsed.data;
  const normalizedPrice = normalizePrice(data.defaultVariant.price);
  const normalizedCompareAt =
    data.defaultVariant.compareAtPrice !== undefined &&
    data.defaultVariant.compareAtPrice !== null
      ? normalizePrice(data.defaultVariant.compareAtPrice)
      : null;

  const productId = randomUUID();
  const variantId = randomUUID();
  const inventoryId = randomUUID();

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const catRows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT "id"::text AS "id" FROM "Category" WHERE "id" = $1::uuid FOR SHARE`,
        data.categoryId
      );
      if (catRows.length === 0) {
        throw new AppError(404, 'CATEGORY_NOT_FOUND', 'Category was not found');
      }

      const productRows = await tx.$queryRawUnsafe<
        Array<{
          id: string;
          categoryId: string;
          name: string;
          slug: string;
          description: string | null;
          brand: string | null;
          status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
          createdAt: Date | string;
        }>
      >(
        `INSERT INTO "Product" (
           "id", "categoryId", "name", "slug", "description", "brand", "status", "createdAt", "updatedAt"
         )
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::"ProductStatus", NOW(), NOW())
         ON CONFLICT ("slug") DO NOTHING
         RETURNING
           "id"::text AS "id",
           "categoryId"::text AS "categoryId",
           "name",
           "slug",
           "description",
           "brand",
           "status"::text AS "status",
           "createdAt"`,
        productId,
        data.categoryId,
        data.name,
        data.slug,
        data.description ?? null,
        data.brand ?? null,
        data.status
      );

      const product = productRows[0];
      if (!product) {
        throw new AppError(409, 'PRODUCT_SLUG_EXISTS', 'A product with this slug already exists');
      }

      const variantRows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO "ProductVariant" (
           "id", "productId", "sku", "name", "attributes", "price", "compareAtPrice", "isDefault", "isActive", "createdAt", "updatedAt"
         )
         VALUES (
           $1::uuid, $2::uuid, $3, $4, $5::jsonb, $6::numeric(12,2), $7::numeric(12,2), true, true, NOW(), NOW()
         )
         ON CONFLICT ("sku") DO NOTHING
         RETURNING "id"::text AS "id"`,
        variantId,
        product.id,
        data.defaultVariant.sku,
        data.defaultVariant.name,
        JSON.stringify(data.defaultVariant.attributes ?? {}),
        normalizedPrice,
        normalizedCompareAt
      );

      if (variantRows.length === 0) {
        throw new AppError(409, 'VARIANT_SKU_EXISTS', 'A variant with this SKU already exists');
      }

      const initialStock = data.defaultVariant.initialStock;
      await tx.$executeRawUnsafe(
        `INSERT INTO "Inventory" ("id", "variantId", "onHand", "reserved", "updatedAt")
         VALUES ($1::uuid, $2::uuid, $3, 0, NOW())`,
        inventoryId,
        variantId,
        initialStock
      );

      if (initialStock > 0) {
        await tx.$executeRawUnsafe(
          `INSERT INTO "StockMovement" (
             "id", "variantId", "type", "quantity", "referenceType", "referenceId", "note", "createdAt"
           )
           VALUES ($1::uuid, $2::uuid, 'RECEIPT'::"StockMovementType", $3, 'ADMIN_INIT', $4, 'Initial stock on product creation', NOW())`,
          randomUUID(),
          variantId,
          initialStock,
          product.id
        );
      }

      const createdImages: AdminProductCreatedView['images'] = [];
      for (let i = 0; i < data.images.length; i += 1) {
        const img = data.images[i]!;
        const imgId = randomUUID();
        const sortOrder = img.sortOrder ?? i;
        await tx.$executeRawUnsafe(
          `INSERT INTO "ProductImage" ("id", "productId", "imageUrl", "altText", "sortOrder", "createdAt")
           VALUES ($1::uuid, $2::uuid, $3, $4, $5, NOW())`,
          imgId,
          product.id,
          img.imageUrl,
          img.altText ?? null,
          sortOrder
        );
        createdImages.push({
          id: imgId,
          imageUrl: img.imageUrl,
          altText: img.altText ?? null,
          sortOrder,
        });
      }

      await writeAuditLogInTx(tx, {
        actorId: data.actorUserId,
        action: 'ADMIN_CREATE_PRODUCT',
        entityType: 'PRODUCT',
        entityId: product.id,
        metadata: { slug: product.slug, defaultVariantId: variantId, initialStock },
      });

      return {
        id: product.id,
        categoryId: product.categoryId,
        name: product.name,
        slug: product.slug,
        description: product.description,
        brand: product.brand,
        status: product.status,
        defaultVariant: {
          id: variantId,
          sku: data.defaultVariant.sku,
          name: data.defaultVariant.name,
          price: normalizedPrice,
          compareAtPrice: normalizedCompareAt,
          onHand: initialStock,
          reserved: 0,
          availableStock: initialStock,
        },
        images: createdImages,
        createdAt: toIso(product.createdAt),
      };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function updateAdminProductStatus(
  input: {
    actorUserId: string;
    productId: string;
    status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
  },
  txOptions?: RunInTransactionOptions
): Promise<{ id: string; status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED'; archivedAt: string | null }> {
  const parsed = updateProductStatusSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADMIN_INPUT', 'Valid productId and status are required');
  }

  const data = parsed.data;

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const existingRows = await tx.$queryRawUnsafe<Array<{ id: string; status: string }>>(
        `SELECT "id"::text AS "id", "status"::text AS "status"
         FROM "Product"
         WHERE "id" = $1::uuid
         FOR UPDATE`,
        data.productId
      );
      if (existingRows.length === 0) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Product was not found');
      }

      const updatedRows = await tx.$queryRawUnsafe<
        Array<{
          id: string;
          status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
          archivedAt: Date | string | null;
        }>
      >(
        `UPDATE "Product"
         SET
           "status" = $2::"ProductStatus",
           "archivedAt" = CASE
             WHEN $2::"ProductStatus" = 'ARCHIVED'::"ProductStatus" THEN COALESCE("archivedAt", NOW())
             ELSE NULL
           END,
           "updatedAt" = NOW()
         WHERE "id" = $1::uuid
         RETURNING "id"::text AS "id", "status"::text AS "status", "archivedAt"`,
        data.productId,
        data.status
      );

      const updated = updatedRows[0]!;
      await writeAuditLogInTx(tx, {
        actorId: data.actorUserId,
        action: 'ADMIN_UPDATE_PRODUCT_STATUS',
        entityType: 'PRODUCT',
        entityId: updated.id,
        metadata: { previousStatus: existingRows[0]!.status, status: updated.status },
      });

      return {
        id: updated.id,
        status: updated.status,
        archivedAt: toNullableIso(updated.archivedAt),
      };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function recordAdminStockReceipt(
  input: {
    actorUserId: string;
    variantId: string;
    quantity: number;
    note?: string;
  },
  txOptions?: RunInTransactionOptions
): Promise<{
  variantId: string;
  onHand: number;
  reserved: number;
  availableStock: number;
  movementId: string;
}> {
  const parsed = stockReceiptSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADMIN_INPUT', 'Valid variantId and positive receipt quantity are required');
  }

  const data = parsed.data;
  const movementId = randomUUID();

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const parentRows = await tx.$queryRawUnsafe<Array<{ productId: string }>>(
        `SELECT "productId"::text AS "productId" FROM "ProductVariant" WHERE "id" = $1::uuid`,
        data.variantId
      );
      const parent = parentRows[0];
      if (!parent) {
        throw new AppError(404, 'VARIANT_NOT_FOUND', 'Product variant was not found');
      }

      // Canonical lock order: Product (FOR SHARE) -> ProductVariant (FOR SHARE) -> Inventory (FOR UPDATE)
      await tx.$queryRawUnsafe(
        `SELECT "id" FROM "Product" WHERE "id" = $1::uuid FOR SHARE`,
        parent.productId
      );
      await tx.$queryRawUnsafe(
        `SELECT "id" FROM "ProductVariant" WHERE "id" = $1::uuid FOR SHARE`,
        data.variantId
      );

      await tx.$executeRawUnsafe(
        `INSERT INTO "Inventory" ("id", "variantId", "onHand", "reserved", "updatedAt")
         VALUES ($1::uuid, $2::uuid, 0, 0, NOW())
         ON CONFLICT ("variantId") DO NOTHING`,
        randomUUID(),
        data.variantId
      );

      const updatedInvRows = await tx.$queryRawUnsafe<Array<{ onHand: number; reserved: number }>>(
        `UPDATE "Inventory"
         SET "onHand" = "onHand" + $2, "updatedAt" = NOW()
         WHERE "variantId" = $1::uuid
         RETURNING "onHand", "reserved"`,
        data.variantId,
        data.quantity
      );
      const inv = updatedInvRows[0]!;

      await tx.$executeRawUnsafe(
        `INSERT INTO "StockMovement" (
           "id", "variantId", "type", "quantity", "referenceType", "referenceId", "note", "createdAt"
         )
         VALUES (
           $1::uuid, $2::uuid, 'RECEIPT'::"StockMovementType", $3, 'ADMIN_RECEIPT', $4, $5, NOW()
         )`,
        movementId,
        data.variantId,
        data.quantity,
        data.actorUserId,
        data.note ?? 'Admin stock receipt'
      );

      await writeAuditLogInTx(tx, {
        actorId: data.actorUserId,
        action: 'ADMIN_INVENTORY_RECEIPT',
        entityType: 'INVENTORY',
        entityId: data.variantId,
        metadata: { quantity: data.quantity, movementId, newOnHand: inv.onHand },
      });

      return {
        variantId: data.variantId,
        onHand: inv.onHand,
        reserved: inv.reserved,
        availableStock: Math.max(0, inv.onHand - inv.reserved),
        movementId,
      };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function listAdminOrders(
  input: { status?: unknown; page?: unknown; limit?: unknown },
  txOptions?: RunInTransactionOptions
): Promise<AdminOrderListResult> {
  const parsed = listAdminOrdersQuerySchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADMIN_INPUT', 'Invalid order list query parameters');
  }

  const { status, page, limit } = parsed.data;
  const offset = (page - 1) * limit;
  const whereClause = status ? `WHERE o."status" = $1::"OrderStatus"` : '';
  const queryParams: unknown[] = status ? [status, limit, offset] : [limit, offset];
  const limitParam = status ? '$2' : '$1';
  const offsetParam = status ? '$3' : '$2';

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const rows = await tx.$queryRawUnsafe<
        Array<AdminOrderSummaryView & { createdAt: Date | string; confirmedAt: Date | string | null; cancelledAt: Date | string | null; totalCount: number }>
      >(
        `SELECT
           o."id"::text AS "id",
           o."orderNumber",
           o."userId"::text AS "userId",
           u."name" AS "customerName",
           u."email" AS "customerEmail",
           o."status"::text AS "status",
           o."cancellationReason"::text AS "cancellationReason",
           o."currency",
           o."grandTotal"::text AS "grandTotal",
           COALESCE(oi_agg."itemCount", 0)::int AS "itemCount",
           o."createdAt",
           o."confirmedAt",
           o."cancelledAt",
           COUNT(*) OVER()::int AS "totalCount"
         FROM "Order" o
         JOIN "User" u ON u."id" = o."userId"
         LEFT JOIN LATERAL (
           SELECT COUNT(*)::int AS "itemCount"
           FROM "OrderItem" oi
           WHERE oi."orderId" = o."id"
         ) oi_agg ON true
         ${whereClause}
         ORDER BY o."createdAt" DESC, o."id" DESC
         LIMIT ${limitParam}
         OFFSET ${offsetParam}`,
        ...queryParams
      );

      let total = rows[0]?.totalCount ?? 0;
      if (rows.length === 0 && page > 1) {
        const countRows = await tx.$queryRawUnsafe<Array<{ total: number }>>(
          `SELECT COUNT(*)::int AS "total" FROM "Order" o ${whereClause}`,
          ...(status ? [status] : [])
        );
        total = countRows[0]?.total ?? 0;
      }

      return {
        items: rows.map((row) => ({
          id: row.id,
          orderNumber: row.orderNumber,
          userId: row.userId,
          customerName: row.customerName,
          customerEmail: row.customerEmail,
          status: row.status,
          cancellationReason: row.cancellationReason,
          currency: row.currency,
          grandTotal: row.grandTotal,
          itemCount: row.itemCount,
          createdAt: toIso(row.createdAt),
          confirmedAt: toNullableIso(row.confirmedAt),
          cancelledAt: toNullableIso(row.cancelledAt),
        })),
        pagination: {
          page,
          limit,
          total,
          totalPages: total === 0 ? 0 : Math.ceil(total / limit),
        },
      };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function getAdminOrderDetail(
  orderId: string,
  txOptions?: RunInTransactionOptions
): Promise<AdminOrderDetailView> {
  const parsed = z.string().uuid().safeParse(orderId);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADMIN_INPUT', 'Valid orderId is required');
  }

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const orderRows = await tx.$queryRawUnsafe<
        Array<{
          id: string;
          orderNumber: string;
          status: string;
          cancellationReason: string | null;
          expiresAt: Date | string | null;
          confirmedAt: Date | string | null;
          cancelledAt: Date | string | null;
          createdAt: Date | string;
          currency: string;
          subtotal: string;
          discountTotal: string;
          shippingTotal: string;
          taxTotal: string;
          grandTotal: string;
          customerId: string;
          customerName: string;
          customerEmail: string;
          recipientName: string;
          recipientPhone: string;
          addressLine1: string;
          addressLine2: string | null;
          city: string;
          state: string;
          postalCode: string;
          country: string;
        }>
      >(
        `SELECT
           o."id"::text AS "id",
           o."orderNumber",
           o."status"::text AS "status",
           o."cancellationReason"::text AS "cancellationReason",
           o."expiresAt",
           o."confirmedAt",
           o."cancelledAt",
           o."createdAt",
           o."currency",
           o."subtotal"::text AS "subtotal",
           o."discountTotal"::text AS "discountTotal",
           o."shippingTotal"::text AS "shippingTotal",
           o."taxTotal"::text AS "taxTotal",
           o."grandTotal"::text AS "grandTotal",
           u."id"::text AS "customerId",
           u."name" AS "customerName",
           u."email" AS "customerEmail",
           o."recipientName",
           o."recipientPhone",
           o."addressLine1",
           o."addressLine2",
           o."city",
           o."state",
           o."postalCode",
           o."country"
         FROM "Order" o
         JOIN "User" u ON u."id" = o."userId"
         WHERE o."id" = $1::uuid
         LIMIT 1`,
        parsed.data
      );

      const order = orderRows[0];
      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found');
      }

      const itemRows = await tx.$queryRawUnsafe<
        Array<{
          id: string;
          variantId: string | null;
          productName: string;
          variantName: string;
          sku: string;
          unitPrice: string;
          quantity: number;
          lineTotal: string;
        }>
      >(
        `SELECT
           "id"::text AS "id",
           "variantId"::text AS "variantId",
           "productNameSnapshot" AS "productName",
           "variantNameSnapshot" AS "variantName",
           "skuSnapshot" AS "sku",
           "unitPrice"::text AS "unitPrice",
           "quantity",
           "lineTotal"::text AS "lineTotal"
         FROM "OrderItem"
         WHERE "orderId" = $1::uuid
         ORDER BY "id" ASC`,
        order.id
      );

      const paymentRows = await tx.$queryRawUnsafe<
        Array<{
          id: string;
          provider: string;
          providerOrderId: string | null;
          providerPaymentId: string | null;
          amount: string;
          currency: string;
          status: string;
          settlementRole: string;
          createdAt: Date | string;
        }>
      >(
        `SELECT
           "id"::text AS "id",
           "provider"::text AS "provider",
           "providerOrderId",
           "providerPaymentId",
           "amount"::text AS "amount",
           "currency",
           "status"::text AS "status",
           "settlementRole"::text AS "settlementRole",
           "createdAt"
         FROM "Payment"
         WHERE "orderId" = $1::uuid
         ORDER BY "createdAt" DESC, "id" DESC`,
        order.id
      );

      return {
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        cancellationReason: order.cancellationReason,
        expiresAt: toNullableIso(order.expiresAt),
        confirmedAt: toNullableIso(order.confirmedAt),
        cancelledAt: toNullableIso(order.cancelledAt),
        createdAt: toIso(order.createdAt),
        currency: order.currency,
        subtotal: order.subtotal,
        discountTotal: order.discountTotal,
        shippingTotal: order.shippingTotal,
        taxTotal: order.taxTotal,
        grandTotal: order.grandTotal,
        customer: {
          id: order.customerId,
          name: order.customerName,
          email: order.customerEmail,
        },
        shippingAddress: {
          recipientName: order.recipientName,
          recipientPhone: order.recipientPhone,
          addressLine1: order.addressLine1,
          addressLine2: order.addressLine2,
          city: order.city,
          state: order.state,
          postalCode: order.postalCode,
          country: order.country,
        },
        items: itemRows,
        payments: paymentRows.map((p) => ({
          ...p,
          createdAt: toIso(p.createdAt),
        })),
      };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function updateAdminOrderStatus(
  input: {
    actorUserId: string;
    orderId: string;
    status: 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED';
    note?: string;
  },
  txOptions?: RunInTransactionOptions
): Promise<{
  id: string;
  orderNumber: string;
  status: string;
  cancellationReason: string | null;
  confirmedAt: string | null;
  cancelledAt: string | null;
}> {
  const parsed = updateAdminOrderStatusSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ADMIN_INPUT', 'Valid orderId and target status are required');
  }

  const data = parsed.data;

  try {
    return await runInTransaction(async (tx: TransactionClient) => {
      const nowRows = await tx.$queryRawUnsafe<Array<{ now: Date | string }>>(`SELECT NOW() AS "now"`);
      const rawNow = nowRows[0]?.now;
      if (!rawNow) {
        throw new AppError(500, 'TIMESTAMP_UNAVAILABLE', 'Failed to obtain transaction timestamp');
      }
      const txNow = rawNow instanceof Date ? rawNow : new Date(rawNow);

      const orderRows = await tx.$queryRawUnsafe<
        Array<{
          id: string;
          orderNumber: string;
          status: string;
          cancellationReason: string | null;
          confirmedAt: Date | string | null;
          cancelledAt: Date | string | null;
        }>
      >(
        `SELECT
           "id"::text AS "id",
           "orderNumber",
           "status"::text AS "status",
           "cancellationReason"::text AS "cancellationReason",
           "confirmedAt",
           "cancelledAt"
         FROM "Order"
         WHERE "id" = $1::uuid
         FOR UPDATE`,
        data.orderId
      );

      const order = orderRows[0];
      if (!order) {
        throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found');
      }

      if (order.status === data.status) {
        return {
          id: order.id,
          orderNumber: order.orderNumber,
          status: order.status,
          cancellationReason: order.cancellationReason,
          confirmedAt: toNullableIso(order.confirmedAt),
          cancelledAt: toNullableIso(order.cancelledAt),
        };
      }

      const allowedNext = ALLOWED_ORDER_TRANSITIONS[order.status] ?? [];
      if (!allowedNext.includes(data.status)) {
        throw new AppError(
          409,
          'INVALID_ORDER_STATUS_TRANSITION',
          `Cannot transition order from ${order.status} to ${data.status}`
        );
      }

      if (data.status === 'CANCELLED') {
        const activeReservations = await tx.$queryRawUnsafe<Array<{ id: string }>>(
          `SELECT r."id"::text AS "id"
           FROM "InventoryReservation" r
           JOIN "OrderItem" oi ON oi."id" = r."orderItemId"
           WHERE oi."orderId" = $1::uuid
             AND r."status" = 'ACTIVE'::"ReservationStatus"
           ORDER BY r."variantId" ASC, r."id" ASC`,
          order.id
        );

        for (const res of activeReservations) {
          await releaseReservationInTx(tx, {
            actorUserId: data.actorUserId,
            actorRole: 'ADMIN',
            reservationId: res.id,
            now: txNow,
          });
        }

        await tx.$executeRawUnsafe(
          `UPDATE "Payment"
           SET "status" = 'FAILED'::"PaymentStatus",
               "failureCode" = COALESCE("failureCode", 'ADMIN_CANCELLED'),
               "failureReason" = COALESCE("failureReason", $2),
               "updatedAt" = $3::timestamptz
           WHERE "orderId" = $1::uuid
             AND "status" IN ('CREATED'::"PaymentStatus", 'PENDING'::"PaymentStatus")`,
          order.id,
          data.note ?? 'Order cancelled by administrator before payment completion',
          txNow
        );

        const cancelledRows = await tx.$queryRawUnsafe<
          Array<{
            id: string;
            orderNumber: string;
            status: string;
            cancellationReason: string | null;
            confirmedAt: Date | string | null;
            cancelledAt: Date | string | null;
          }>
        >(
          `UPDATE "Order"
           SET "status" = 'CANCELLED'::"OrderStatus",
               "cancellationReason" = 'ADMIN_CANCELLED'::"OrderCancellationReason",
               "cancelledAt" = $2::timestamptz,
               "updatedAt" = $2::timestamptz
           WHERE "id" = $1::uuid
           RETURNING
             "id"::text AS "id",
             "orderNumber",
             "status"::text AS "status",
             "cancellationReason"::text AS "cancellationReason",
             "confirmedAt",
             "cancelledAt"`,
          order.id,
          txNow
        );

        const cancelled = cancelledRows[0]!;
        await writeAuditLogInTx(tx, {
          actorId: data.actorUserId,
          action: 'ADMIN_UPDATE_ORDER_STATUS',
          entityType: 'ORDER',
          entityId: cancelled.id,
          metadata: { previousStatus: order.status, status: cancelled.status, note: data.note ?? null },
        });

        return {
          id: cancelled.id,
          orderNumber: cancelled.orderNumber,
          status: cancelled.status,
          cancellationReason: cancelled.cancellationReason,
          confirmedAt: toNullableIso(cancelled.confirmedAt),
          cancelledAt: toNullableIso(cancelled.cancelledAt),
        };
      }

      const updatedRows = await tx.$queryRawUnsafe<
        Array<{
          id: string;
          orderNumber: string;
          status: string;
          cancellationReason: string | null;
          confirmedAt: Date | string | null;
          cancelledAt: Date | string | null;
        }>
      >(
        `UPDATE "Order"
         SET "status" = $2::"OrderStatus",
             "updatedAt" = $3::timestamptz
         WHERE "id" = $1::uuid
         RETURNING
           "id"::text AS "id",
           "orderNumber",
           "status"::text AS "status",
           "cancellationReason"::text AS "cancellationReason",
           "confirmedAt",
           "cancelledAt"`,
        order.id,
        data.status,
        txNow
      );

      const updated = updatedRows[0]!;
      await writeAuditLogInTx(tx, {
        actorId: data.actorUserId,
        action: 'ADMIN_UPDATE_ORDER_STATUS',
        entityType: 'ORDER',
        entityId: updated.id,
        metadata: { previousStatus: order.status, status: updated.status, note: data.note ?? null },
      });

      return {
        id: updated.id,
        orderNumber: updated.orderNumber,
        status: updated.status,
        cancellationReason: updated.cancellationReason,
        confirmedAt: toNullableIso(updated.confirmedAt),
        cancelledAt: toNullableIso(updated.cancelledAt),
      };
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}
