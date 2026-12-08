import { randomUUID } from 'node:crypto';
import {
  runInTransaction,
  type RunInTransactionOptions,
  type TransactionClient,
} from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../utils/money';
import { rethrowMappedDbError } from './dbErrors';

export const MAX_CART_ITEM_QUANTITY = 99;

const addCartItemSchema = z.object({
  actorUserId: z.string().uuid(),
  variantId: z.string().uuid(),
  quantity: z.number().int().min(1).max(MAX_CART_ITEM_QUANTITY),
});

const updateCartItemSchema = z.object({
  actorUserId: z.string().uuid(),
  cartItemId: z.string().uuid(),
  quantity: z.number().int().min(1).max(MAX_CART_ITEM_QUANTITY),
});

const removeCartItemSchema = z.object({
  actorUserId: z.string().uuid(),
  cartItemId: z.string().uuid(),
});

const userOnlySchema = z.object({
  actorUserId: z.string().uuid(),
});

export interface CartItemView {
  id: string;
  variantId: string;
  productId: string;
  productName: string;
  variantName: string;
  sku: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
  availableStock: number;
  isAvailable: boolean;
}

export interface CartView {
  id: string | null;
  userId: string;
  currency: string;
  itemCount: number;
  totalQuantity: number;
  subtotal: string;
  items: CartItemView[];
}

interface CartRow {
  id: string;
  userId: string;
}

interface CartItemDetailRow {
  id: string;
  variantId: string;
  productId: string;
  productName: string;
  productStatus: string;
  variantName: string;
  sku: string;
  variantIsActive: boolean;
  unitPrice: string;
  quantity: number;
  onHand: number | null;
  reserved: number | null;
}

interface VariantStockLockRow {
  variantId: string;
  productId: string;
  productStatus: string;
  variantIsActive: boolean;
  onHand: number | null;
  reserved: number | null;
}

interface ExistingCartItemRow {
  id: string;
  cartId: string;
  cartUserId: string;
  variantId: string;
  quantity: number;
}

async function lockOrCreateCartByUserId(
  tx: TransactionClient,
  userId: string
): Promise<CartRow> {
  await tx.$executeRawUnsafe(
    `INSERT INTO "Cart" ("id", "userId", "createdAt", "updatedAt")
     VALUES ($1::uuid, $2::uuid, NOW(), NOW())
     ON CONFLICT ("userId") DO NOTHING`,
    randomUUID(),
    userId
  );

  const rows = await tx.$queryRawUnsafe<CartRow[]>(
    `SELECT "id"::text AS "id", "userId"::text AS "userId"
     FROM "Cart"
     WHERE "userId" = $1::uuid
     FOR UPDATE`,
    userId
  );
  const cart = rows[0];
  if (!cart) {
    throw new AppError(404, 'USER_NOT_FOUND', 'User cart could not be initialized');
  }
  return cart;
}

async function loadAndValidateVariantForCart(
  tx: TransactionClient,
  variantId: string,
  desiredQuantity: number
): Promise<VariantStockLockRow> {
  const parentRows = await tx.$queryRawUnsafe<Array<{ productId: string }>>(
    `SELECT "productId"::text AS "productId"
     FROM "ProductVariant"
     WHERE "id" = $1::uuid`,
    variantId
  );
  const parent = parentRows[0];
  if (!parent) {
    throw new AppError(404, 'VARIANT_NOT_FOUND', 'Product variant was not found');
  }

  // Canonical lock order: Product (FOR SHARE) -> ProductVariant (FOR SHARE) -> Inventory (FOR SHARE)
  const productRows = await tx.$queryRawUnsafe<Array<{ status: string }>>(
    `SELECT "status"::text AS "status"
     FROM "Product"
     WHERE "id" = $1::uuid
     FOR SHARE`,
    parent.productId
  );
  const product = productRows[0];
  if (!product || product.status !== 'ACTIVE') {
    throw new AppError(409, 'PRODUCT_UNAVAILABLE', 'Product is not available for purchase');
  }

  const rows = await tx.$queryRawUnsafe<VariantStockLockRow[]>(
    `SELECT
       pv."id"::text AS "variantId",
       pv."productId"::text AS "productId",
       $2::text AS "productStatus",
       pv."isActive" AS "variantIsActive",
       i."onHand",
       i."reserved"
     FROM "ProductVariant" pv
     LEFT JOIN "Inventory" i ON i."variantId" = pv."id"
     WHERE pv."id" = $1::uuid
     FOR SHARE OF pv`,
    variantId,
    product.status
  );
  const variant = rows[0];
  if (!variant || !variant.variantIsActive) {
    throw new AppError(409, 'VARIANT_UNAVAILABLE', 'Product variant is not available for purchase');
  }

  const onHand = variant.onHand ?? 0;
  const reserved = variant.reserved ?? 0;
  const available = Math.max(0, onHand - reserved);

  if (variant.onHand === null || available < desiredQuantity) {
    throw new AppError(
      409,
      'INSUFFICIENT_STOCK',
      'Requested quantity exceeds currently available inventory'
    );
  }

  return variant;
}

async function loadCartViewInTx(tx: TransactionClient, userId: string): Promise<CartView> {
  const carts = await tx.$queryRawUnsafe<CartRow[]>(
    `SELECT "id"::text AS "id", "userId"::text AS "userId"
     FROM "Cart"
     WHERE "userId" = $1::uuid`,
    userId
  );
  const cart = carts[0];
  if (!cart) {
    return {
      id: null,
      userId,
      currency: 'INR',
      itemCount: 0,
      totalQuantity: 0,
      subtotal: '0.00',
      items: [],
    };
  }

  const rows = await tx.$queryRawUnsafe<CartItemDetailRow[]>(
    `SELECT
       ci."id"::text AS "id",
       ci."variantId"::text AS "variantId",
       p."id"::text AS "productId",
       p."name" AS "productName",
       p."status"::text AS "productStatus",
       pv."name" AS "variantName",
       pv."sku" AS "sku",
       pv."isActive" AS "variantIsActive",
       pv."price"::text AS "unitPrice",
       ci."quantity",
       i."onHand",
       i."reserved"
     FROM "CartItem" ci
     JOIN "ProductVariant" pv ON pv."id" = ci."variantId"
     JOIN "Product" p ON p."id" = pv."productId"
     LEFT JOIN "Inventory" i ON i."variantId" = pv."id"
     WHERE ci."cartId" = $1::uuid
     ORDER BY ci."createdAt" ASC, ci."id" ASC`,
    cart.id
  );

  let subtotalMinor = 0;
  let totalQuantity = 0;
  const items: CartItemView[] = rows.map((row) => {
    const unitMinor = decimalToMinorUnits(row.unitPrice);
    const lineMinor = unitMinor * row.quantity;
    subtotalMinor += lineMinor;
    totalQuantity += row.quantity;

    const availableStock = Math.max(0, (row.onHand ?? 0) - (row.reserved ?? 0));
    const isAvailable =
      row.productStatus === 'ACTIVE' &&
      row.variantIsActive &&
      row.onHand !== null &&
      availableStock >= row.quantity;

    return {
      id: row.id,
      variantId: row.variantId,
      productId: row.productId,
      productName: row.productName,
      variantName: row.variantName,
      sku: row.sku,
      quantity: row.quantity,
      unitPrice: minorUnitsToDecimalString(unitMinor),
      lineTotal: minorUnitsToDecimalString(lineMinor),
      availableStock,
      isAvailable,
    };
  });

  return {
    id: cart.id,
    userId,
    currency: 'INR',
    itemCount: items.length,
    totalQuantity,
    subtotal: minorUnitsToDecimalString(subtotalMinor),
    items,
  };
}

export async function getCart(
  actorUserId: string,
  txOptions?: RunInTransactionOptions
): Promise<CartView> {
  const parsed = userOnlySchema.safeParse({ actorUserId });
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_CART_INPUT', 'Invalid user identifier');
  }

  try {
    return await runInTransaction((tx) => loadCartViewInTx(tx, parsed.data.actorUserId), txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function addCartItem(
  input: { actorUserId: string; variantId: string; quantity: number },
  txOptions?: RunInTransactionOptions
): Promise<CartView> {
  const parsed = addCartItemSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_CART_INPUT', 'Invalid cart item payload');
  }

  const { actorUserId, variantId, quantity } = parsed.data;

  try {
    return await runInTransaction(async (tx) => {
      const cart = await lockOrCreateCartByUserId(tx, actorUserId);

      const existingRows = await tx.$queryRawUnsafe<Array<{ id: string; quantity: number }>>(
        `SELECT "id"::text AS "id", "quantity"
         FROM "CartItem"
         WHERE "cartId" = $1::uuid AND "variantId" = $2::uuid
         FOR UPDATE`,
        cart.id,
        variantId
      );
      const existing = existingRows[0];
      const nextQuantity = existing ? existing.quantity + quantity : quantity;
      if (nextQuantity > MAX_CART_ITEM_QUANTITY) {
        throw new AppError(
          400,
          'MAX_CART_QUANTITY_EXCEEDED',
          `Quantity per item cannot exceed ${MAX_CART_ITEM_QUANTITY}`
        );
      }

      await loadAndValidateVariantForCart(tx, variantId, nextQuantity);

      if (existing) {
        await tx.$executeRawUnsafe(
          `UPDATE "CartItem"
           SET "quantity" = $2, "updatedAt" = NOW()
           WHERE "id" = $1::uuid`,
          existing.id,
          nextQuantity
        );
      } else {
        await tx.$executeRawUnsafe(
          `INSERT INTO "CartItem" ("id", "cartId", "variantId", "quantity", "createdAt", "updatedAt")
           VALUES ($1::uuid, $2::uuid, $3::uuid, $4, NOW(), NOW())`,
          randomUUID(),
          cart.id,
          variantId,
          nextQuantity
        );
      }

      return loadCartViewInTx(tx, actorUserId);
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function updateCartItemQuantity(
  input: { actorUserId: string; cartItemId: string; quantity: number },
  txOptions?: RunInTransactionOptions
): Promise<CartView> {
  const parsed = updateCartItemSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_CART_INPUT', 'Invalid cart item update payload');
  }

  const { actorUserId, cartItemId, quantity } = parsed.data;

  try {
    return await runInTransaction(async (tx) => {
      const rows = await tx.$queryRawUnsafe<ExistingCartItemRow[]>(
        `SELECT
           ci."id"::text AS "id",
           ci."cartId"::text AS "cartId",
           c."userId"::text AS "cartUserId",
           ci."variantId"::text AS "variantId",
           ci."quantity"
         FROM "CartItem" ci
         JOIN "Cart" c ON c."id" = ci."cartId"
         WHERE ci."id" = $1::uuid
         FOR UPDATE OF c, ci`,
        cartItemId
      );
      const item = rows[0];
      if (!item) {
        throw new AppError(404, 'CART_ITEM_NOT_FOUND', 'Cart item was not found');
      }
      if (item.cartUserId !== actorUserId) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have access to this cart item');
      }

      await loadAndValidateVariantForCart(tx, item.variantId, quantity);

      await tx.$executeRawUnsafe(
        `UPDATE "CartItem"
         SET "quantity" = $2, "updatedAt" = NOW()
         WHERE "id" = $1::uuid`,
        item.id,
        quantity
      );

      return loadCartViewInTx(tx, actorUserId);
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function removeCartItem(
  input: { actorUserId: string; cartItemId: string },
  txOptions?: RunInTransactionOptions
): Promise<CartView> {
  const parsed = removeCartItemSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_CART_INPUT', 'Invalid cart item identifier');
  }

  const { actorUserId, cartItemId } = parsed.data;

  try {
    return await runInTransaction(async (tx) => {
      const rows = await tx.$queryRawUnsafe<ExistingCartItemRow[]>(
        `SELECT
           ci."id"::text AS "id",
           ci."cartId"::text AS "cartId",
           c."userId"::text AS "cartUserId",
           ci."variantId"::text AS "variantId",
           ci."quantity"
         FROM "CartItem" ci
         JOIN "Cart" c ON c."id" = ci."cartId"
         WHERE ci."id" = $1::uuid
         FOR UPDATE OF c, ci`,
        cartItemId
      );
      const item = rows[0];
      if (!item) {
        throw new AppError(404, 'CART_ITEM_NOT_FOUND', 'Cart item was not found');
      }
      if (item.cartUserId !== actorUserId) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have access to this cart item');
      }

      await tx.$executeRawUnsafe(`DELETE FROM "CartItem" WHERE "id" = $1::uuid`, item.id);
      return loadCartViewInTx(tx, actorUserId);
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function clearCart(
  actorUserId: string,
  txOptions?: RunInTransactionOptions
): Promise<CartView> {
  const parsed = userOnlySchema.safeParse({ actorUserId });
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_CART_INPUT', 'Invalid user identifier');
  }

  try {
    return await runInTransaction(async (tx) => {
      const carts = await tx.$queryRawUnsafe<CartRow[]>(
        `SELECT "id"::text AS "id", "userId"::text AS "userId"
         FROM "Cart"
         WHERE "userId" = $1::uuid
         FOR UPDATE`,
        parsed.data.actorUserId
      );
      const cart = carts[0];
      if (cart) {
        await tx.$executeRawUnsafe(`DELETE FROM "CartItem" WHERE "cartId" = $1::uuid`, cart.id);
      }
      return loadCartViewInTx(tx, parsed.data.actorUserId);
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}
