import { randomBytes, randomUUID } from 'node:crypto';
import {
  runInTransaction,
  type RunInTransactionOptions,
  type TransactionClient,
} from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../utils/money';
import { rethrowMappedDbError } from './dbErrors';
import {
  acquireIdempotencyKeyInTx,
  completeIdempotencyKeyInTx,
  computeRequestHash,
} from './idempotency.service';
import {
  DEFAULT_RESERVATION_TTL_SECONDS,
  MAX_RESERVATION_TTL_SECONDS,
  MIN_RESERVATION_TTL_SECONDS,
  releaseReservationInTx,
  reserveInventoryInTx,
} from './inventoryReservation.service';

export const DEFAULT_CHECKOUT_IDEMPOTENCY_SCOPE = 'checkout:create';
export const CHECKOUT_TRANSACTION_TIMEOUT_MS = 45_000;

export interface PricingPolicy {
  taxRateBps: number;
  flatShippingPaise: number;
  freeShippingThresholdPaise: number;
}

export const DEFAULT_PRICING_POLICY: PricingPolicy = {
  taxRateBps: 1800,
  flatShippingPaise: 9900,
  freeShippingThresholdPaise: 99900,
};

const checkoutInputSchema = z.object({
  actorUserId: z.string().uuid(),
  addressId: z.string().uuid(),
  reservationTtlSeconds: z
    .number()
    .int()
    .min(MIN_RESERVATION_TTL_SECONDS)
    .max(MAX_RESERVATION_TTL_SECONDS)
    .default(DEFAULT_RESERVATION_TTL_SECONDS),
  idempotency: z
    .object({
      scope: z.string().trim().min(1).max(120).default(DEFAULT_CHECKOUT_IDEMPOTENCY_SCOPE),
      key: z.string().trim().min(1).max(255),
      ttlSeconds: z.number().int().min(1).max(7 * 24 * 60 * 60).optional(),
    })
    .optional(),
});

const orderActionSchema = z.object({
  actorUserId: z.string().uuid(),
  orderId: z.string().uuid(),
});

export interface CheckoutOrderInput {
  actorUserId: string;
  addressId: string;
  reservationTtlSeconds?: number;
  pricing?: PricingPolicy;
  idempotency?: {
    scope?: string;
    key: string;
    ttlSeconds?: number;
  };
}

export interface OrderItemView {
  id: string;
  variantId: string | null;
  productName: string;
  variantName: string;
  sku: string;
  unitPrice: string;
  quantity: number;
  lineTotal: string;
}

export interface OrderView {
  id: string;
  orderNumber: string;
  userId: string;
  addressId: string | null;
  status: string;
  cancellationReason: string | null;
  expiresAt: string | null;
  confirmedAt: string | null;
  cancelledAt: string | null;
  currency: string;
  subtotal: string;
  discountTotal: string;
  shippingTotal: string;
  taxTotal: string;
  grandTotal: string;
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
  items: OrderItemView[];
  replayed?: boolean;
}

interface AddressRow {
  id: string;
  userId: string;
  recipientName: string;
  phone: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

interface CartCheckoutJoinRow {
  cartId: string;
  cartItemId: string | null;
  variantId: string | null;
  quantity: number | null;
  productId: string | null;
  sku: string | null;
  variantName: string | null;
  price: string | null;
  variantIsActive: boolean | null;
  productName: string | null;
  productStatus: string | null;
}

interface OrderDbRow {
  id: string;
  orderNumber: string;
  userId: string;
  addressId: string | null;
  status: string;
  cancellationReason: string | null;
  expiresAt: Date | string | null;
  confirmedAt: Date | string | null;
  cancelledAt: Date | string | null;
  currency: string;
  subtotal: string;
  discountTotal: string;
  shippingTotal: string;
  taxTotal: string;
  grandTotal: string;
  recipientName: string;
  recipientPhone: string;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

interface OrderItemDbRow {
  id: string;
  variantId: string | null;
  productNameSnapshot: string;
  variantNameSnapshot: string;
  skuSnapshot: string;
  unitPrice: string;
  quantity: number;
  lineTotal: string;
}

function toIsoOrNull(value: Date | string | null): string | null {
  if (value === null) {
    return null;
  }
  const dt = value instanceof Date ? value : new Date(value);
  return dt.toISOString();
}

function formatOrderNumber(now: Date): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const suffix = randomBytes(4).toString('hex').toUpperCase();
  return `ORD-${yyyy}${mm}${dd}-${suffix}`;
}

export function computeServerOrderTotals(
  subtotalMinor: number,
  policy: PricingPolicy = DEFAULT_PRICING_POLICY
): {
  subtotalMinor: number;
  discountMinor: number;
  shippingMinor: number;
  taxMinor: number;
  grandTotalMinor: number;
} {
  if (!Number.isSafeInteger(subtotalMinor) || subtotalMinor < 0) {
    throw new AppError(422, 'INVALID_ORDER_TOTAL', 'Order subtotal must be non-negative');
  }
  const discountMinor = 0;
  const shippingMinor =
    subtotalMinor === 0 || subtotalMinor >= policy.freeShippingThresholdPaise
      ? 0
      : policy.flatShippingPaise;
  const taxMinor = Math.round(((subtotalMinor - discountMinor) * policy.taxRateBps) / 10_000);
  const grandTotalMinor = subtotalMinor - discountMinor + shippingMinor + taxMinor;

  return {
    subtotalMinor,
    discountMinor,
    shippingMinor,
    taxMinor,
    grandTotalMinor,
  };
}

function mapOrderRowToView(
  order: OrderDbRow,
  items: OrderItemDbRow[],
  replayed?: boolean
): OrderView {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    userId: order.userId,
    addressId: order.addressId,
    status: order.status,
    cancellationReason: order.cancellationReason,
    expiresAt: toIsoOrNull(order.expiresAt),
    confirmedAt: toIsoOrNull(order.confirmedAt),
    cancelledAt: toIsoOrNull(order.cancelledAt),
    currency: order.currency,
    subtotal: minorUnitsToDecimalString(decimalToMinorUnits(order.subtotal)),
    discountTotal: minorUnitsToDecimalString(decimalToMinorUnits(order.discountTotal)),
    shippingTotal: minorUnitsToDecimalString(decimalToMinorUnits(order.shippingTotal)),
    taxTotal: minorUnitsToDecimalString(decimalToMinorUnits(order.taxTotal)),
    grandTotal: minorUnitsToDecimalString(decimalToMinorUnits(order.grandTotal)),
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
    items: items.map((item) => ({
      id: item.id,
      variantId: item.variantId,
      productName: item.productNameSnapshot,
      variantName: item.variantNameSnapshot,
      sku: item.skuSnapshot,
      unitPrice: minorUnitsToDecimalString(decimalToMinorUnits(item.unitPrice)),
      quantity: item.quantity,
      lineTotal: minorUnitsToDecimalString(decimalToMinorUnits(item.lineTotal)),
    })),
    ...(replayed !== undefined ? { replayed } : {}),
  };
}

async function fetchOrderViewInTx(tx: TransactionClient, orderId: string): Promise<OrderView> {
  const orderRows = await tx.$queryRawUnsafe<OrderDbRow[]>(
    `SELECT
       "id"::text AS "id",
       "orderNumber",
       "userId"::text AS "userId",
       "addressId"::text AS "addressId",
       "status"::text AS "status",
       "cancellationReason"::text AS "cancellationReason",
       "expiresAt",
       "confirmedAt",
       "cancelledAt",
       "currency",
       "subtotal"::text AS "subtotal",
       "discountTotal"::text AS "discountTotal",
       "shippingTotal"::text AS "shippingTotal",
       "taxTotal"::text AS "taxTotal",
       "grandTotal"::text AS "grandTotal",
       "recipientName",
       "recipientPhone",
       "addressLine1",
       "addressLine2",
       "city",
       "state",
       "postalCode",
       "country"
     FROM "Order"
     WHERE "id" = $1::uuid`,
    orderId
  );
  const order = orderRows[0];
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found');
  }

  const itemRows = await tx.$queryRawUnsafe<OrderItemDbRow[]>(
    `SELECT
       "id"::text AS "id",
       "variantId"::text AS "variantId",
       "productNameSnapshot",
       "variantNameSnapshot",
       "skuSnapshot",
       "unitPrice"::text AS "unitPrice",
       "quantity",
       "lineTotal"::text AS "lineTotal"
     FROM "OrderItem"
     WHERE "orderId" = $1::uuid
     ORDER BY "id" ASC`,
    orderId
  );

  return mapOrderRowToView(order, itemRows);
}

/**
 * Converts the authenticated user's active database Cart + verified Address into a `PENDING_PAYMENT`
 * Order with immutable line-item & address snapshots and atomically reserves inventory via M3.1A.
 * Never accepts client prices, totals, or transaction timestamps.
 */
export async function checkoutFromCartInTx(
  tx: TransactionClient,
  input: CheckoutOrderInput
): Promise<OrderView> {
  const parsed = checkoutInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_CHECKOUT_INPUT', 'Invalid checkout payload');
  }

  const { actorUserId, addressId, reservationTtlSeconds, idempotency } = parsed.data;
  const pricing = input.pricing ?? DEFAULT_PRICING_POLICY;

  const nowRows = await tx.$queryRawUnsafe<Array<{ now: Date | string }>>(`SELECT NOW() AS "now"`);
  const txNow = nowRows[0]?.now
    ? nowRows[0].now instanceof Date
      ? nowRows[0].now
      : new Date(nowRows[0].now)
    : null;
  if (!txNow) {
    throw new AppError(500, 'TIMESTAMP_UNAVAILABLE', 'Failed to obtain transaction timestamp');
  }

  let idempotencyRecordId: string | undefined;
  if (idempotency) {
    const requestHash = computeRequestHash({
      scope: idempotency.scope,
      addressId,
      reservationTtlSeconds,
    });
    const acq = await acquireIdempotencyKeyInTx<OrderView>(tx, {
      userId: actorUserId,
      scope: idempotency.scope,
      key: idempotency.key,
      requestHash,
      ttlSeconds: idempotency.ttlSeconds,
      now: txNow,
    });
    if (acq.kind === 'replay') {
      return {
        ...acq.response,
        replayed: true,
      };
    }
    idempotencyRecordId = acq.recordId;
  }

  // Verify delivery address ownership cleanly
  const addrRows = await tx.$queryRawUnsafe<AddressRow[]>(
    `SELECT
       "id"::text AS "id",
       "userId"::text AS "userId",
       "recipientName",
       "phone",
       "addressLine1",
       "addressLine2",
       "city",
       "state",
       "postalCode",
       "country"
     FROM "Address"
     WHERE "id" = $1::uuid
     FOR SHARE`,
    addressId
  );
  const address = addrRows[0];
  if (!address) {
    throw new AppError(404, 'ADDRESS_NOT_FOUND', 'Delivery address was not found');
  }
  if (address.userId !== actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Delivery address does not belong to user');
  }

  // Lock user's Cart row exclusively while loading CartItem + catalog snapshots in one roundtrip.
  // Authoritative Product (FOR SHARE) -> ProductVariant (FOR SHARE) -> Inventory (FOR UPDATE) locks
  // are acquired immediately below by reserveInventoryInTx() in canonical M3.1A lock order.
  const cartRows = await tx.$queryRawUnsafe<CartCheckoutJoinRow[]>(
    `SELECT
       c."id"::text AS "cartId",
       ci."id"::text AS "cartItemId",
       ci."variantId"::text AS "variantId",
       ci."quantity",
       pv."productId"::text AS "productId",
       pv."sku",
       pv."name" AS "variantName",
       pv."price"::text AS "price",
       pv."isActive" AS "variantIsActive",
       p."name" AS "productName",
       p."status"::text AS "productStatus"
     FROM "Cart" c
     LEFT JOIN "CartItem" ci ON ci."cartId" = c."id"
     LEFT JOIN "ProductVariant" pv ON pv."id" = ci."variantId"
     LEFT JOIN "Product" p ON p."id" = pv."productId"
     WHERE c."userId" = $1::uuid
     ORDER BY ci."variantId" ASC
     FOR UPDATE OF c`,
    actorUserId
  );
  if (cartRows.length === 0) {
    throw new AppError(422, 'EMPTY_CART', 'Cart is empty');
  }
  const cartId = cartRows[0]!.cartId;
  const cartItems = cartRows.filter((row) => row.cartItemId !== null && row.variantId !== null);
  if (cartItems.length === 0) {
    throw new AppError(422, 'EMPTY_CART', 'Cart has no items to check out');
  }

  let subtotalMinor = 0;
  const orderItemsToCreate: Array<{
    id: string;
    variantId: string;
    productNameSnapshot: string;
    variantNameSnapshot: string;
    skuSnapshot: string;
    unitMinor: number;
    quantity: number;
    lineMinor: number;
  }> = [];

  for (const cartItem of cartItems) {
    if (!cartItem.variantId || !cartItem.variantIsActive) {
      throw new AppError(409, 'VARIANT_UNAVAILABLE', 'Cart contains an unavailable variant');
    }
    if (!cartItem.productId || cartItem.productStatus !== 'ACTIVE' || !cartItem.productName) {
      throw new AppError(409, 'PRODUCT_UNAVAILABLE', 'Cart contains an unavailable product');
    }
    const quantity = cartItem.quantity ?? 0;
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new AppError(422, 'INVALID_CART_INPUT', 'Cart item quantity must be positive');
    }

    const unitMinor = decimalToMinorUnits(cartItem.price);
    const lineMinor = unitMinor * quantity;
    subtotalMinor += lineMinor;

    orderItemsToCreate.push({
      id: randomUUID(),
      variantId: cartItem.variantId,
      productNameSnapshot: cartItem.productName,
      variantNameSnapshot: cartItem.variantName ?? '',
      skuSnapshot: cartItem.sku ?? '',
      unitMinor,
      quantity,
      lineMinor,
    });
  }

  const totals = computeServerOrderTotals(subtotalMinor, pricing);
  const orderId = randomUUID();
  const orderNumber = formatOrderNumber(txNow);
  const orderExpiresAt = new Date(txNow.getTime() + reservationTtlSeconds * 1_000);
  const subtotalStr = minorUnitsToDecimalString(totals.subtotalMinor);
  const discountStr = minorUnitsToDecimalString(totals.discountMinor);
  const shippingStr = minorUnitsToDecimalString(totals.shippingMinor);
  const taxStr = minorUnitsToDecimalString(totals.taxMinor);
  const grandTotalStr = minorUnitsToDecimalString(totals.grandTotalMinor);

  await tx.$executeRawUnsafe(
    `INSERT INTO "Order" (
       "id", "userId", "addressId", "orderNumber", "status", "expiresAt",
       "subtotal", "discountTotal", "shippingTotal", "taxTotal", "grandTotal", "currency",
       "recipientName", "recipientPhone", "addressLine1", "addressLine2",
       "city", "state", "postalCode", "country", "createdAt", "updatedAt"
     ) VALUES (
       $1::uuid, $2::uuid, $3::uuid, $4, 'PENDING_PAYMENT'::"OrderStatus", $5::timestamptz,
       $6::numeric(12,2), $7::numeric(12,2), $8::numeric(12,2), $9::numeric(12,2), $10::numeric(12,2), 'INR',
       $11, $12, $13, $14, $15, $16, $17, $18, $19::timestamptz, $19::timestamptz
     )`,
    orderId,
    actorUserId,
    address.id,
    orderNumber,
    orderExpiresAt,
    subtotalStr,
    discountStr,
    shippingStr,
    taxStr,
    grandTotalStr,
    address.recipientName,
    address.phone,
    address.addressLine1,
    address.addressLine2,
    address.city,
    address.state,
    address.postalCode,
    address.country,
    txNow
  );

  // Batch insert all OrderItems in one SQL roundtrip.
  await tx.$executeRawUnsafe(
    `INSERT INTO "OrderItem" (
       "id", "orderId", "variantId",
       "productNameSnapshot", "variantNameSnapshot", "skuSnapshot",
       "unitPrice", "quantity", "lineTotal", "createdAt"
     )
     SELECT
       u.id, $2::uuid, u.variant_id,
       u.product_name, u.variant_name, u.sku,
       u.unit_price::numeric(12,2), u.quantity, u.line_total::numeric(12,2), $10::timestamptz
     FROM unnest(
       $1::uuid[], $3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[], $8::int[], $9::text[]
     ) AS u(id, variant_id, product_name, variant_name, sku, unit_price, quantity, line_total)`,
    orderItemsToCreate.map((i) => i.id),
    orderId,
    orderItemsToCreate.map((i) => i.variantId),
    orderItemsToCreate.map((i) => i.productNameSnapshot),
    orderItemsToCreate.map((i) => i.variantNameSnapshot),
    orderItemsToCreate.map((i) => i.skuSnapshot),
    orderItemsToCreate.map((i) => minorUnitsToDecimalString(i.unitMinor)),
    orderItemsToCreate.map((i) => i.quantity),
    orderItemsToCreate.map((i) => minorUnitsToDecimalString(i.lineMinor)),
    txNow
  );

  // Reserve all order items atomically via M3.1A using the same transaction timestamp.
  await reserveInventoryInTx(tx, {
    actorUserId,
    actorRole: 'CUSTOMER',
    orderId,
    ttlSeconds: reservationTtlSeconds,
    now: txNow,
  });

  // Clear checked-out cart items & bump Cart.updatedAt in one roundtrip.
  await tx.$executeRawUnsafe(
    `WITH cleared AS (
       DELETE FROM "CartItem" WHERE "cartId" = $1::uuid
     )
     UPDATE "Cart" SET "updatedAt" = $2::timestamptz WHERE "id" = $1::uuid`,
    cartId,
    txNow
  );

  const itemsView: OrderItemView[] = [...orderItemsToCreate]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((item) => ({
      id: item.id,
      variantId: item.variantId,
      productName: item.productNameSnapshot,
      variantName: item.variantNameSnapshot,
      sku: item.skuSnapshot,
      unitPrice: minorUnitsToDecimalString(item.unitMinor),
      quantity: item.quantity,
      lineTotal: minorUnitsToDecimalString(item.lineMinor),
    }));

  const result: OrderView = {
    id: orderId,
    orderNumber,
    userId: actorUserId,
    addressId: address.id,
    status: 'PENDING_PAYMENT',
    cancellationReason: null,
    expiresAt: orderExpiresAt.toISOString(),
    confirmedAt: null,
    cancelledAt: null,
    currency: 'INR',
    subtotal: subtotalStr,
    discountTotal: discountStr,
    shippingTotal: shippingStr,
    taxTotal: taxStr,
    grandTotal: grandTotalStr,
    shippingAddress: {
      recipientName: address.recipientName,
      recipientPhone: address.phone,
      addressLine1: address.addressLine1,
      addressLine2: address.addressLine2,
      city: address.city,
      state: address.state,
      postalCode: address.postalCode,
      country: address.country,
    },
    items: itemsView,
    replayed: false,
  };

  if (idempotencyRecordId) {
    await completeIdempotencyKeyInTx(tx, {
      recordId: idempotencyRecordId,
      statusCode: 201,
      response: result,
      now: txNow,
    });
  }

  return result;
}

export async function checkoutFromCart(
  input: CheckoutOrderInput,
  txOptions?: RunInTransactionOptions
): Promise<OrderView> {
  try {
    return await runInTransaction((tx) => checkoutFromCartInTx(tx, input), {
      timeout: CHECKOUT_TRANSACTION_TIMEOUT_MS,
      ...txOptions,
    });
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function getUserOrder(
  input: { actorUserId: string; orderId: string },
  txOptions?: RunInTransactionOptions
): Promise<OrderView> {
  const parsed = orderActionSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ORDER_INPUT', 'Invalid order query parameters');
  }

  try {
    return await runInTransaction(async (tx) => {
      const order = await fetchOrderViewInTx(tx, parsed.data.orderId);
      if (order.userId !== parsed.data.actorUserId) {
        throw new AppError(403, 'FORBIDDEN', 'Order does not belong to user');
      }
      return order;
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export async function listUserOrders(
  actorUserId: string,
  txOptions?: RunInTransactionOptions
): Promise<OrderView[]> {
  const parsed = z.string().uuid().safeParse(actorUserId);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ORDER_INPUT', 'Invalid user identifier');
  }

  try {
    return await runInTransaction(async (tx) => {
      const orders = await tx.$queryRawUnsafe<OrderDbRow[]>(
        `SELECT
           "id"::text AS "id",
           "orderNumber",
           "userId"::text AS "userId",
           "addressId"::text AS "addressId",
           "status"::text AS "status",
           "cancellationReason"::text AS "cancellationReason",
           "expiresAt",
           "confirmedAt",
           "cancelledAt",
           "currency",
           "subtotal"::text AS "subtotal",
           "discountTotal"::text AS "discountTotal",
           "shippingTotal"::text AS "shippingTotal",
           "taxTotal"::text AS "taxTotal",
           "grandTotal"::text AS "grandTotal",
           "recipientName",
           "recipientPhone",
           "addressLine1",
           "addressLine2",
           "city",
           "state",
           "postalCode",
           "country"
         FROM "Order"
         WHERE "userId" = $1::uuid
         ORDER BY "createdAt" DESC, "id" DESC`,
        parsed.data
      );

      if (orders.length === 0) {
        return [];
      }

      const orderIds = orders.map((o) => o.id);
      const items = await tx.$queryRawUnsafe<Array<OrderItemDbRow & { orderId: string }>>(
        `SELECT
           "id"::text AS "id",
           "orderId"::text AS "orderId",
           "variantId"::text AS "variantId",
           "productNameSnapshot",
           "variantNameSnapshot",
           "skuSnapshot",
           "unitPrice"::text AS "unitPrice",
           "quantity",
           "lineTotal"::text AS "lineTotal"
         FROM "OrderItem"
         WHERE "orderId" = ANY($1::uuid[])
         ORDER BY "id" ASC`,
        orderIds
      );

      const byOrder = new Map<string, OrderItemDbRow[]>();
      for (const item of items) {
        const arr = byOrder.get(item.orderId);
        if (arr) arr.push(item);
        else byOrder.set(item.orderId, [item]);
      }

      return orders.map((order) => mapOrderRowToView(order, byOrder.get(order.id) ?? []));
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

export type OrderCancelReason =
  | 'CUSTOMER_CANCELLED'
  | 'RESERVATION_EXPIRED'
  | 'PAYMENT_FAILED';

/**
 * Cancels a `PENDING_PAYMENT` order inside `tx`, releasing active inventory reservations in
 * ascending `(variantId, reservationId)` order and failing any open unsettled payments.
 */
export async function cancelPendingOrderInTx(
  tx: TransactionClient,
  input: {
    actorUserId: string;
    orderId: string;
    reason: OrderCancelReason;
    now: Date;
  }
): Promise<OrderView> {
  const orderRows = await tx.$queryRawUnsafe<Array<{ id: string; userId: string; status: string }>>(
    `SELECT "id"::text AS "id", "userId"::text AS "userId", "status"::text AS "status"
     FROM "Order"
     WHERE "id" = $1::uuid
     FOR UPDATE`,
    input.orderId
  );
  const order = orderRows[0];
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found');
  }
  if (order.userId !== input.actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Order does not belong to user');
  }

  if (order.status === 'CANCELLED') {
    return fetchOrderViewInTx(tx, order.id);
  }

  if (order.status !== 'PENDING_PAYMENT') {
    throw new AppError(
      409,
      'INVALID_ORDER_STATUS',
      `Order in status ${order.status} cannot be cancelled`
    );
  }

  // Sort active reservations by variantId ASC, id ASC so looping releaseReservationInTx never inverts Inventory locks.
  const activeReservations = await tx.$queryRawUnsafe<Array<{ id: string; variantId: string }>>(
    `SELECT r."id"::text AS "id", r."variantId"::text AS "variantId"
     FROM "InventoryReservation" r
     JOIN "OrderItem" oi ON oi."id" = r."orderItemId"
     WHERE oi."orderId" = $1::uuid
       AND r."status" = 'ACTIVE'::"ReservationStatus"
     ORDER BY r."variantId" ASC, r."id" ASC`,
    order.id
  );

  for (const res of activeReservations) {
    await releaseReservationInTx(tx, {
      actorUserId: order.userId,
      actorRole: 'CUSTOMER',
      reservationId: res.id,
      now: input.now,
    });
  }

  await tx.$executeRawUnsafe(
    `UPDATE "Payment"
     SET "status" = 'FAILED'::"PaymentStatus",
         "failureCode" = COALESCE("failureCode", $2),
         "failureReason" = COALESCE("failureReason", $3),
         "updatedAt" = $4::timestamptz
     WHERE "orderId" = $1::uuid
       AND "status" IN ('CREATED'::"PaymentStatus", 'PENDING'::"PaymentStatus")`,
    order.id,
    input.reason,
    'Order cancelled before payment completion',
    input.now
  );

  await tx.$executeRawUnsafe(
    `UPDATE "Order"
     SET "status" = 'CANCELLED'::"OrderStatus",
         "cancellationReason" = $2::"OrderCancellationReason",
         "cancelledAt" = $3::timestamptz,
         "updatedAt" = $3::timestamptz
     WHERE "id" = $1::uuid`,
    order.id,
    input.reason,
    input.now
  );

  return fetchOrderViewInTx(tx, order.id);
}

export async function cancelPendingOrder(
  input: { actorUserId: string; orderId: string },
  txOptions?: RunInTransactionOptions
): Promise<OrderView> {
  const parsed = orderActionSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_ORDER_INPUT', 'Invalid order cancellation parameters');
  }

  try {
    return await runInTransaction(async (tx) => {
      const nowRows = await tx.$queryRawUnsafe<Array<{ now: Date | string }>>(`SELECT NOW() AS "now"`);
      const rawNow = nowRows[0]?.now;
      if (!rawNow) {
        throw new AppError(500, 'TIMESTAMP_UNAVAILABLE', 'Failed to obtain transaction timestamp');
      }
      const txNow = rawNow instanceof Date ? rawNow : new Date(rawNow);

      return cancelPendingOrderInTx(tx, {
        actorUserId: parsed.data.actorUserId,
        orderId: parsed.data.orderId,
        reason: 'CUSTOMER_CANCELLED',
        now: txNow,
      });
    }, txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}
