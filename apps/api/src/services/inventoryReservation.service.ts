import { randomUUID } from 'node:crypto';
import {
  runInTransaction,
  type RunInTransactionOptions,
  type TransactionClient,
} from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { rethrowMappedDbError } from './dbErrors';
import {
  acquireIdempotencyKeyInTx,
  completeIdempotencyKeyInTx,
  computeRequestHash,
} from './idempotency.service';

export const DEFAULT_RESERVATION_TTL_SECONDS = 900;
export const MIN_RESERVATION_TTL_SECONDS = 60;
export const MAX_RESERVATION_TTL_SECONDS = 1800;

export const DEFAULT_EXPIRATION_BATCH_LIMIT = 100;
export const MAX_EXPIRATION_BATCH_LIMIT = 500;
export const DEFAULT_RESERVE_IDEMPOTENCY_SCOPE = 'inventory:reserve';

export type ActorRole = 'CUSTOMER' | 'ADMIN';

const actorSchema = z.object({
  actorUserId: z.string().uuid(),
  actorRole: z.enum(['CUSTOMER', 'ADMIN']),
});

const reserveInputSchema = actorSchema.extend({
  orderId: z.string().uuid(),
  orderItemIds: z
    .array(z.string().uuid())
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'orderItemIds must not contain duplicates',
    })
    .optional(),
  ttlSeconds: z
    .number()
    .int()
    .min(MIN_RESERVATION_TTL_SECONDS)
    .max(MAX_RESERVATION_TTL_SECONDS)
    .default(DEFAULT_RESERVATION_TTL_SECONDS),
  idempotency: z
    .object({
      scope: z.string().trim().min(1).max(120).default(DEFAULT_RESERVE_IDEMPOTENCY_SCOPE),
      key: z.string().trim().min(1).max(255),
      ttlSeconds: z.number().int().min(1).max(7 * 24 * 60 * 60).optional(),
    })
    .optional(),
});

const releaseInputSchema = actorSchema.extend({
  reservationId: z.string().uuid(),
});

const expireInputSchema = z.object({
  limit: z.number().int().min(1).max(MAX_EXPIRATION_BATCH_LIMIT).default(DEFAULT_EXPIRATION_BATCH_LIMIT),
});

export interface ReserveInventoryInput {
  actorUserId: string;
  actorRole: ActorRole;
  orderId: string;
  orderItemIds?: string[];
  ttlSeconds?: number;
  idempotency?: {
    scope?: string;
    key: string;
    ttlSeconds?: number;
  };
  /** Optional deterministic timestamp override (primarily for tests). */
  now?: Date;
}

export interface ReservedItemSummary {
  id: string;
  orderItemId: string;
  variantId: string;
  quantity: number;
  status: 'ACTIVE';
  expiresAt: string;
}

export interface ReserveInventoryResult {
  orderId: string;
  expiresAt: string;
  replayed: boolean;
  reservations: ReservedItemSummary[];
}

export interface ReleaseReservationInput {
  actorUserId: string;
  actorRole: ActorRole;
  reservationId: string;
  /** Optional deterministic timestamp override (primarily for tests). */
  now?: Date;
}

export interface ReleaseReservationResult {
  id: string;
  orderItemId: string;
  variantId: string;
  quantity: number;
  status: 'RELEASED';
  idempotent: boolean;
}

export interface ExpireStaleReservationsInput {
  now?: Date;
  limit?: number;
}

export interface ExpireStaleReservationsResult {
  expiredCount: number;
  expiredReservationIds: string[];
  releasedByVariant: Array<{ variantId: string; quantityReleased: number }>;
}

interface NowRow {
  now: Date | string;
}

interface OrderRow {
  id: string;
  userId: string;
  status: string;
  expiresAt: Date | string | null;
}

interface OrderItemRow {
  id: string;
  variantId: string | null;
  quantity: number;
}

interface VariantParentRow {
  productId: string;
}

interface LockedProductRow {
  id: string;
  status: string;
}

interface LockedVariantRow {
  id: string;
  productId: string;
  isActive: boolean;
}

interface LockedInventoryRow {
  id: string;
  variantId: string;
  onHand: number;
  reserved: number;
}

interface ActiveReservationOrderItemRow {
  orderItemId: string;
}

interface ReleaseLookupRow {
  id: string;
  variantId: string;
  orderId: string;
}

interface LockedReservationRow {
  id: string;
  variantId: string;
  orderItemId: string;
  quantity: number;
  status: 'ACTIVE' | 'CONFIRMED' | 'RELEASED' | 'EXPIRED';
  expiresAt: Date | string;
}

interface ExpirationCandidateRow {
  id: string;
  variantId: string;
  orderId: string;
}

function sortUniqueUuids(ids: Iterable<string>): string[] {
  return Array.from(new Set(ids)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

async function resolveTransactionNow(tx: TransactionClient, override?: Date): Promise<Date> {
  if (override !== undefined) {
    if (!(override instanceof Date) || Number.isNaN(override.getTime())) {
      throw new AppError(400, 'INVALID_TIMESTAMP', 'Provided transaction timestamp is invalid');
    }
    return override;
  }

  const rows = await tx.$queryRawUnsafe<NowRow[]>(`SELECT NOW() AS "now"`);
  const row = rows[0];
  if (!row) {
    throw new AppError(500, 'TIMESTAMP_UNAVAILABLE', 'Failed to obtain transaction timestamp');
  }
  return toDate(row.now);
}

async function lockOrdersAscending(tx: TransactionClient, orderIds: string[]): Promise<OrderRow[]> {
  if (orderIds.length === 0) {
    return [];
  }
  const sorted = sortUniqueUuids(orderIds);
  return tx.$queryRawUnsafe<OrderRow[]>(
    `SELECT o."id"::text AS "id", o."userId"::text AS "userId", o."status"::text AS "status", o."expiresAt"
     FROM unnest($1::uuid[]) AS u(id)
     CROSS JOIN LATERAL (
       SELECT "id", "userId", "status", "expiresAt"
       FROM "Order"
       WHERE "id" = u.id
       LIMIT 1
       FOR UPDATE
     ) o`,
    sorted
  );
}

async function lockProductsShareAscending(
  tx: TransactionClient,
  productIds: string[]
): Promise<LockedProductRow[]> {
  if (productIds.length === 0) {
    return [];
  }
  const sorted = sortUniqueUuids(productIds);
  return tx.$queryRawUnsafe<LockedProductRow[]>(
    `SELECT p."id"::text AS "id", p."status"::text AS "status"
     FROM unnest($1::uuid[]) AS u(id)
     CROSS JOIN LATERAL (
       SELECT "id", "status"
       FROM "Product"
       WHERE "id" = u.id
       LIMIT 1
       FOR SHARE
     ) p`,
    sorted
  );
}

async function lockVariantsShareAscending(
  tx: TransactionClient,
  variantIds: string[]
): Promise<LockedVariantRow[]> {
  if (variantIds.length === 0) {
    return [];
  }
  const sorted = sortUniqueUuids(variantIds);
  return tx.$queryRawUnsafe<LockedVariantRow[]>(
    `SELECT pv."id"::text AS "id", pv."productId"::text AS "productId", pv."isActive"
     FROM unnest($1::uuid[]) AS u(id)
     CROSS JOIN LATERAL (
       SELECT "id", "productId", "isActive"
       FROM "ProductVariant"
       WHERE "id" = u.id
       LIMIT 1
       FOR SHARE
     ) pv`,
    sorted
  );
}

async function lockInventoriesUpdateAscending(
  tx: TransactionClient,
  variantIds: string[]
): Promise<LockedInventoryRow[]> {
  if (variantIds.length === 0) {
    return [];
  }
  const sorted = sortUniqueUuids(variantIds);
  return tx.$queryRawUnsafe<LockedInventoryRow[]>(
    `SELECT i."id"::text AS "id", i."variantId"::text AS "variantId", i."onHand", i."reserved"
     FROM unnest($1::uuid[]) AS u(id)
     CROSS JOIN LATERAL (
       SELECT "id", "variantId", "onHand", "reserved"
       FROM "Inventory"
       WHERE "variantId" = u.id
       LIMIT 1
       FOR UPDATE
     ) i`,
    sorted
  );
}

async function lockReservationsUpdateAscending(
  tx: TransactionClient,
  reservationIds: string[]
): Promise<LockedReservationRow[]> {
  if (reservationIds.length === 0) {
    return [];
  }
  const sorted = sortUniqueUuids(reservationIds);
  return tx.$queryRawUnsafe<LockedReservationRow[]>(
    `SELECT
       r."id"::text AS "id",
       r."variantId"::text AS "variantId",
       r."orderItemId"::text AS "orderItemId",
       r."quantity",
       r."status"::text AS "status",
       r."expiresAt"
     FROM unnest($1::uuid[]) AS u(id)
     CROSS JOIN LATERAL (
       SELECT "id", "variantId", "orderItemId", "quantity", "status", "expiresAt"
       FROM "InventoryReservation"
       WHERE "id" = u.id
       LIMIT 1
       FOR UPDATE
     ) r`,
    sorted
  );
}

/**
 * Reserves inventory atomically for persisted `OrderItem`s of an existing `PENDING_PAYMENT` order
 * inside the caller's transaction (`READ COMMITTED`).
 *
 * Lock order:
 * IdempotencyKey -> Order (FOR UPDATE) -> Product (id ASC, FOR SHARE) ->
 * ProductVariant (id ASC, FOR SHARE) -> Inventory (variantId ASC, FOR UPDATE) -> InventoryReservation.
 */
export async function reserveInventoryInTx(
  tx: TransactionClient,
  input: ReserveInventoryInput
): Promise<ReserveInventoryResult> {
  const parsed = reserveInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_RESERVATION_INPUT', 'Invalid inventory reservation input');
  }

  const { actorUserId, actorRole, orderId, orderItemIds, ttlSeconds, idempotency } = parsed.data;
  const txNow = await resolveTransactionNow(tx, input.now);

  let idempotencyRecordId: string | undefined;
  if (idempotency) {
    const requestHash = computeRequestHash({
      scope: idempotency.scope,
      orderId,
      orderItemIds: orderItemIds ? sortUniqueUuids(orderItemIds) : null,
      ttlSeconds,
    });
    const acq = await acquireIdempotencyKeyInTx<ReserveInventoryResult>(tx, {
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

  const orders = await lockOrdersAscending(tx, [orderId]);
  const order = orders[0];
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found');
  }
  if (actorRole !== 'ADMIN' && order.userId !== actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Actor is not authorized to reserve inventory for this order');
  }
  if (order.status !== 'PENDING_PAYMENT') {
    throw new AppError(409, 'INVALID_ORDER_STATUS', 'Order must be in PENDING_PAYMENT status');
  }
  if (order.expiresAt === null) {
    throw new AppError(409, 'ORDER_MISSING_EXPIRY', 'Pending payment order is missing expiresAt');
  }

  const orderExpiresAt = toDate(order.expiresAt);
  if (orderExpiresAt.getTime() <= txNow.getTime()) {
    throw new AppError(409, 'ORDER_EXPIRED', 'Order reservation window has expired');
  }

  const requestedExpiresAt = new Date(txNow.getTime() + ttlSeconds * 1_000);
  const reservationExpiresAt =
    requestedExpiresAt.getTime() <= orderExpiresAt.getTime() ? requestedExpiresAt : orderExpiresAt;

  const allOrderItems = await tx.$queryRawUnsafe<OrderItemRow[]>(
    `SELECT "id"::text AS "id", "variantId"::text AS "variantId", "quantity"
     FROM "OrderItem"
     WHERE "orderId" = $1::uuid
     ORDER BY "id" ASC`,
    orderId
  );

  let targetItems: OrderItemRow[];
  if (orderItemIds) {
    const itemById = new Map(allOrderItems.map((item) => [item.id, item]));
    targetItems = orderItemIds.map((id) => {
      const found = itemById.get(id);
      if (!found) {
        throw new AppError(404, 'ORDER_ITEM_NOT_FOUND', 'Order item does not belong to this order');
      }
      return found;
    });
  } else {
    targetItems = allOrderItems;
  }

  if (targetItems.length === 0) {
    throw new AppError(422, 'ORDER_HAS_NO_ITEMS', 'Order has no items to reserve');
  }

  const requiredByVariant = new Map<string, number>();
  const resolvedItems: Array<{ orderItemId: string; variantId: string; quantity: number }> = [];

  for (const item of targetItems) {
    if (!item.variantId) {
      throw new AppError(
        409,
        'ORDER_ITEM_VARIANT_UNAVAILABLE',
        'Order item no longer references a product variant'
      );
    }
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new AppError(422, 'INVALID_ORDER_ITEM_QUANTITY', 'Order item quantity must be positive');
    }
    resolvedItems.push({
      orderItemId: item.id,
      variantId: item.variantId,
      quantity: item.quantity,
    });
    requiredByVariant.set(item.variantId, (requiredByVariant.get(item.variantId) ?? 0) + item.quantity);
  }

  const sortedVariantIds = sortUniqueUuids(requiredByVariant.keys());

  // Step 1: Discover parent Product IDs without locks, then lock Product -> ProductVariant -> Inventory.
  const parentRows = await tx.$queryRawUnsafe<VariantParentRow[]>(
    `SELECT DISTINCT pv."productId"::text AS "productId"
     FROM "ProductVariant" pv
     WHERE pv."id" = ANY($1::uuid[])`,
    sortedVariantIds
  );
  const discoveredProductIds = sortUniqueUuids(parentRows.map((row) => row.productId));
  if (discoveredProductIds.length === 0) {
    throw new AppError(409, 'VARIANT_UNAVAILABLE', 'Referenced product variants were not found');
  }

  const lockedProducts = await lockProductsShareAscending(tx, discoveredProductIds);
  const productMap = new Map(lockedProducts.map((p) => [p.id, p]));
  for (const productId of discoveredProductIds) {
    const product = productMap.get(productId);
    if (!product || product.status !== 'ACTIVE') {
      throw new AppError(409, 'PRODUCT_UNAVAILABLE', 'Product must be ACTIVE to reserve inventory');
    }
  }

  const lockedVariants = await lockVariantsShareAscending(tx, sortedVariantIds);
  const variantMap = new Map(lockedVariants.map((v) => [v.id, v]));
  for (const variantId of sortedVariantIds) {
    const variant = variantMap.get(variantId);
    if (!variant || !variant.isActive) {
      throw new AppError(409, 'VARIANT_UNAVAILABLE', 'Product variant must be active to reserve');
    }
    const parentProduct = productMap.get(variant.productId);
    if (!parentProduct || parentProduct.status !== 'ACTIVE') {
      throw new AppError(409, 'PRODUCT_UNAVAILABLE', 'Variant parent product is not ACTIVE');
    }
  }

  const lockedInventories = await lockInventoriesUpdateAscending(tx, sortedVariantIds);
  const inventoryMap = new Map(lockedInventories.map((inv) => [inv.variantId, inv]));

  for (const variantId of sortedVariantIds) {
    const inv = inventoryMap.get(variantId);
    if (!inv) {
      throw new AppError(404, 'INVENTORY_NOT_FOUND', 'Inventory record missing for variant');
    }
    const needed = requiredByVariant.get(variantId) ?? 0;
    const available = inv.onHand - inv.reserved;
    if (available < needed) {
      throw new AppError(409, 'INSUFFICIENT_STOCK', 'Insufficient available inventory for variant');
    }
  }

  const targetOrderItemIds = sortUniqueUuids(resolvedItems.map((i) => i.orderItemId));
  const existingActive = await tx.$queryRawUnsafe<ActiveReservationOrderItemRow[]>(
    `SELECT "orderItemId"::text AS "orderItemId"
     FROM "InventoryReservation"
     WHERE "orderItemId" = ANY($1::uuid[])
       AND "status" = 'ACTIVE'::"ReservationStatus"`,
    targetOrderItemIds
  );
  if (existingActive.length > 0) {
    throw new AppError(
      409,
      'RESERVATION_ALREADY_ACTIVE',
      'An active reservation already exists for one or more order items'
    );
  }

  for (const variantId of sortedVariantIds) {
    const needed = requiredByVariant.get(variantId) ?? 0;
    const updatedRows = await tx.$queryRawUnsafe<Array<{ reserved: number }>>(
      `UPDATE "Inventory"
       SET "reserved" = "reserved" + $2,
           "updatedAt" = $3::timestamptz
       WHERE "variantId" = $1::uuid
         AND ("onHand" - "reserved") >= $2
       RETURNING "reserved"`,
      variantId,
      needed,
      txNow
    );
    if (updatedRows.length !== 1) {
      throw new AppError(409, 'INSUFFICIENT_STOCK', 'Insufficient available inventory for variant');
    }
  }

  const orderedItems = [...resolvedItems].sort((a, b) => {
    if (a.variantId !== b.variantId) {
      return a.variantId < b.variantId ? -1 : 1;
    }
    return a.orderItemId < b.orderItemId ? -1 : a.orderItemId > b.orderItemId ? 1 : 0;
  });

  const expiresIso = reservationExpiresAt.toISOString();
  const reservations: ReservedItemSummary[] = [];

  for (const item of orderedItems) {
    const reservationId = randomUUID();
    await tx.$executeRawUnsafe(
      `INSERT INTO "InventoryReservation" (
         "id", "variantId", "orderItemId", "quantity", "status",
         "expiresAt", "createdAt", "updatedAt"
       ) VALUES (
         $1::uuid, $2::uuid, $3::uuid, $4, 'ACTIVE'::"ReservationStatus",
         $5::timestamptz, $6::timestamptz, $6::timestamptz
       )`,
      reservationId,
      item.variantId,
      item.orderItemId,
      item.quantity,
      reservationExpiresAt,
      txNow
    );

    reservations.push({
      id: reservationId,
      orderItemId: item.orderItemId,
      variantId: item.variantId,
      quantity: item.quantity,
      status: 'ACTIVE',
      expiresAt: expiresIso,
    });
  }

  const result: ReserveInventoryResult = {
    orderId,
    expiresAt: expiresIso,
    replayed: false,
    reservations,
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

/**
 * Reserves inventory in a bounded `READ COMMITTED` transaction using `runInTransaction()`.
 * Must contain zero external side effects so transient `40001` / `40P01` / `P2034` retries stay pure.
 */
export async function reserveInventory(
  input: ReserveInventoryInput,
  txOptions?: RunInTransactionOptions
): Promise<ReserveInventoryResult> {
  try {
    return await runInTransaction((tx) => reserveInventoryInTx(tx, input), txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

/**
 * Releases an `ACTIVE` inventory reservation inside an existing transaction (`ACTIVE -> RELEASED`),
 * returning idempotent success if already `RELEASED` and rejecting `CONFIRMED` or `EXPIRED` rows.
 *
 * Lock order: Order (FOR UPDATE) -> Inventory (FOR UPDATE) -> InventoryReservation (FOR UPDATE).
 */
export async function releaseReservationInTx(
  tx: TransactionClient,
  input: ReleaseReservationInput
): Promise<ReleaseReservationResult> {
  const parsed = releaseInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_RELEASE_INPUT', 'Invalid reservation release input');
  }

  const { actorUserId, actorRole, reservationId } = parsed.data;
  const txNow = await resolveTransactionNow(tx, input.now);

  const lookupRows = await tx.$queryRawUnsafe<ReleaseLookupRow[]>(
    `SELECT r."id"::text AS "id", r."variantId"::text AS "variantId", oi."orderId"::text AS "orderId"
     FROM "InventoryReservation" r
     JOIN "OrderItem" oi ON oi."id" = r."orderItemId"
     WHERE r."id" = $1::uuid`,
    reservationId
  );
  const lookup = lookupRows[0];
  if (!lookup) {
    throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Inventory reservation was not found');
  }

  const orders = await lockOrdersAscending(tx, [lookup.orderId]);
  const order = orders[0];
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Parent order was not found');
  }
  if (actorRole !== 'ADMIN' && order.userId !== actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Actor is not authorized to release this reservation');
  }

  const inventories = await lockInventoriesUpdateAscending(tx, [lookup.variantId]);
  if (inventories.length !== 1) {
    throw new AppError(404, 'INVENTORY_NOT_FOUND', 'Inventory record missing for variant');
  }

  const reservations = await lockReservationsUpdateAscending(tx, [reservationId]);
  const reservation = reservations[0];
  if (!reservation) {
    throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Inventory reservation was not found');
  }

  if (reservation.status === 'RELEASED') {
    return {
      id: reservation.id,
      orderItemId: reservation.orderItemId,
      variantId: reservation.variantId,
      quantity: reservation.quantity,
      status: 'RELEASED',
      idempotent: true,
    };
  }

  if (reservation.status === 'CONFIRMED') {
    throw new AppError(
      409,
      'RESERVATION_ALREADY_CONFIRMED',
      'Confirmed inventory reservation cannot be released'
    );
  }

  if (reservation.status === 'EXPIRED') {
    throw new AppError(
      409,
      'RESERVATION_ALREADY_EXPIRED',
      'Expired inventory reservation cannot be released'
    );
  }

  await tx.$executeRawUnsafe(
    `UPDATE "InventoryReservation"
     SET "status" = 'RELEASED'::"ReservationStatus",
         "updatedAt" = $2::timestamptz
     WHERE "id" = $1::uuid
       AND "status" = 'ACTIVE'::"ReservationStatus"`,
    reservation.id,
    txNow
  );

  const invUpdated = await tx.$queryRawUnsafe<Array<{ reserved: number }>>(
    `UPDATE "Inventory"
     SET "reserved" = "reserved" - $2,
         "updatedAt" = $3::timestamptz
     WHERE "variantId" = $1::uuid
       AND "reserved" >= $2
     RETURNING "reserved"`,
    reservation.variantId,
    reservation.quantity,
    txNow
  );

  if (invUpdated.length !== 1) {
    throw new AppError(
      409,
      'INVENTORY_RESERVED_UNDERFLOW',
      'Inventory reserved quantity is lower than reservation quantity'
    );
  }

  return {
    id: reservation.id,
    orderItemId: reservation.orderItemId,
    variantId: reservation.variantId,
    quantity: reservation.quantity,
    status: 'RELEASED',
    idempotent: false,
  };
}

/**
 * Releases an inventory reservation using `runInTransaction()`.
 */
export async function releaseInventoryReservation(
  input: ReleaseReservationInput,
  txOptions?: RunInTransactionOptions
): Promise<ReleaseReservationResult> {
  try {
    return await runInTransaction((tx) => releaseReservationInTx(tx, input), txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

/**
 * Bounded expiration service primitive (`ACTIVE -> EXPIRED`) for stale reservations.
 *
 * Lock order:
 * 1. Read candidate rows without row locks.
 * 2. Lock relevant Orders in ascending UUID order (FOR UPDATE).
 * 3. Lock Inventory rows in ascending variantId order (FOR UPDATE).
 * 4. Lock InventoryReservation rows in ascending ID order (FOR UPDATE).
 * 5. Recheck `status = 'ACTIVE'` and `expiresAt <= txNow`, skipping rows already handled concurrently.
 */
export async function expireStaleReservationsInTx(
  tx: TransactionClient,
  input: ExpireStaleReservationsInput = {}
): Promise<ExpireStaleReservationsResult> {
  const parsed = expireInputSchema.safeParse({ limit: input.limit });
  if (!parsed.success) {
    throw new AppError(
      400,
      'INVALID_EXPIRATION_LIMIT',
      `Expiration batch limit must be between 1 and ${MAX_EXPIRATION_BATCH_LIMIT}`
    );
  }

  const { limit } = parsed.data;
  const txNow = await resolveTransactionNow(tx, input.now);

  // Step 1: Unlocked candidate read (no SKIP LOCKED before parent/inventory locks).
  const candidates = await tx.$queryRawUnsafe<ExpirationCandidateRow[]>(
    `SELECT r."id"::text AS "id", r."variantId"::text AS "variantId", oi."orderId"::text AS "orderId"
     FROM "InventoryReservation" r
     JOIN "OrderItem" oi ON oi."id" = r."orderItemId"
     WHERE r."status" = 'ACTIVE'::"ReservationStatus"
       AND r."expiresAt" <= $1::timestamptz
     ORDER BY r."expiresAt" ASC, r."id" ASC
     LIMIT $2`,
    txNow,
    limit
  );

  if (candidates.length === 0) {
    return {
      expiredCount: 0,
      expiredReservationIds: [],
      releasedByVariant: [],
    };
  }

  const orderIds = sortUniqueUuids(candidates.map((c) => c.orderId));
  const variantIds = sortUniqueUuids(candidates.map((c) => c.variantId));
  const reservationIds = sortUniqueUuids(candidates.map((c) => c.id));

  // Step 2 -> 3 -> 4: Canonical lock hierarchy.
  await lockOrdersAscending(tx, orderIds);
  await lockInventoriesUpdateAscending(tx, variantIds);
  const lockedReservations = await lockReservationsUpdateAscending(tx, reservationIds);

  // Step 5: Recheck eligibility post-lock, skipping concurrently released/confirmed/expired rows.
  const eligible = lockedReservations.filter((row) => {
    if (row.status !== 'ACTIVE') {
      return false;
    }
    return toDate(row.expiresAt).getTime() <= txNow.getTime();
  });

  if (eligible.length === 0) {
    return {
      expiredCount: 0,
      expiredReservationIds: [],
      releasedByVariant: [],
    };
  }

  const eligibleIds = eligible.map((row) => row.id);
  const decrementByVariant = new Map<string, number>();

  for (const row of eligible) {
    decrementByVariant.set(row.variantId, (decrementByVariant.get(row.variantId) ?? 0) + row.quantity);
  }

  await tx.$executeRawUnsafe(
    `UPDATE "InventoryReservation"
     SET "status" = 'EXPIRED'::"ReservationStatus",
         "updatedAt" = $2::timestamptz
     WHERE "id" = ANY($1::uuid[])
       AND "status" = 'ACTIVE'::"ReservationStatus"`,
    eligibleIds,
    txNow
  );

  const sortedReleaseVariants = sortUniqueUuids(decrementByVariant.keys());
  const releasedByVariant: Array<{ variantId: string; quantityReleased: number }> = [];

  for (const variantId of sortedReleaseVariants) {
    const qty = decrementByVariant.get(variantId) ?? 0;
    const invUpdated = await tx.$queryRawUnsafe<Array<{ reserved: number }>>(
      `UPDATE "Inventory"
       SET "reserved" = "reserved" - $2,
           "updatedAt" = $3::timestamptz
       WHERE "variantId" = $1::uuid
         AND "reserved" >= $2
       RETURNING "reserved"`,
      variantId,
      qty,
      txNow
    );
    if (invUpdated.length !== 1) {
      throw new AppError(
        409,
        'INVENTORY_RESERVED_UNDERFLOW',
        'Inventory reserved quantity is lower than expired reservation total'
      );
    }
    releasedByVariant.push({ variantId, quantityReleased: qty });
  }

  return {
    expiredCount: eligibleIds.length,
    expiredReservationIds: eligibleIds,
    releasedByVariant,
  };
}
