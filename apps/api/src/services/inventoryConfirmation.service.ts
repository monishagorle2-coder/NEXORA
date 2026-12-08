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

export const DEFAULT_CONFIRM_IDEMPOTENCY_SCOPE = 'inventory:confirm';

const confirmInputSchema = z.object({
  orderId: z.string().uuid(),
  paymentId: z.string().uuid(),
  actorUserId: z.string().uuid(),
  note: z.string().trim().min(1).max(500).optional(),
  idempotency: z
    .object({
      scope: z.string().trim().min(1).max(120).default(DEFAULT_CONFIRM_IDEMPOTENCY_SCOPE),
      key: z.string().trim().min(1).max(255),
      ttlSeconds: z.number().int().min(1).max(7 * 24 * 60 * 60).optional(),
    })
    .optional(),
});

export interface ConfirmOrderReservationsInput {
  orderId: string;
  paymentId: string;
  /** Order owner User ID used for ownership verification and IdempotencyKey scoping. */
  actorUserId: string;
  idempotency?: {
    scope?: string;
    key: string;
    ttlSeconds?: number;
  };
  note?: string;
  /** Optional deterministic timestamp override (primarily for tests). */
  now?: Date;
}

export interface ConfirmedItemSummary {
  reservationId: string;
  orderItemId: string;
  variantId: string;
  quantity: number;
  status: 'CONFIRMED';
  stockMovementId: string;
}

export interface ConfirmOrderReservationsResult {
  orderId: string;
  paymentId: string;
  confirmedAt: string;
  replayed: boolean;
  idempotent: boolean;
  confirmations: ConfirmedItemSummary[];
}

interface NowRow {
  now: Date | string;
}

interface OrderRow {
  id: string;
  userId: string;
  status: string;
  confirmedAt: Date | string | null;
  expiresAt: Date | string | null;
}

interface PaymentRow {
  id: string;
  orderId: string;
  status: string;
  settlementRole: string;
}

interface OrderItemRow {
  id: string;
  variantId: string | null;
  quantity: number;
}

interface ReservationCandidateRow {
  id: string;
  orderItemId: string;
  variantId: string;
  status: 'ACTIVE' | 'CONFIRMED' | 'RELEASED' | 'EXPIRED';
}

interface LockedInventoryRow {
  id: string;
  variantId: string;
  onHand: number;
  reserved: number;
}

interface LockedReservationRow {
  id: string;
  variantId: string;
  orderItemId: string;
  quantity: number;
  status: 'ACTIVE' | 'CONFIRMED' | 'RELEASED' | 'EXPIRED';
  expiresAt: Date | string;
}

interface StockMovementRow {
  id: string;
  variantId: string;
  type: string;
  quantity: number;
  referenceType: string | null;
  referenceId: string | null;
}

const POST_CONFIRMED_ORDER_STATUSES = new Set(['CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED']);
const HISTORICAL_SETTLED_PAYMENT_STATUSES = new Set([
  'SUCCEEDED',
  'PARTIALLY_REFUNDED',
  'REFUNDED',
  'OVER_REFUNDED',
]);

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

function selectTargetReservationPerOrderItem(
  orderItemIds: string[],
  candidates: ReservationCandidateRow[]
): Map<string, ReservationCandidateRow> {
  const byOrderItem = new Map<string, ReservationCandidateRow[]>();
  for (const row of candidates) {
    const list = byOrderItem.get(row.orderItemId);
    if (list) {
      list.push(row);
    } else {
      byOrderItem.set(row.orderItemId, [row]);
    }
  }

  const selected = new Map<string, ReservationCandidateRow>();
  for (const orderItemId of orderItemIds) {
    const rows = byOrderItem.get(orderItemId) ?? [];
    if (rows.length === 0) {
      throw new AppError(
        404,
        'RESERVATION_NOT_FOUND',
        'Every order item must have a matching inventory reservation'
      );
    }

    const activeRows = rows.filter((r) => r.status === 'ACTIVE');
    const confirmedRows = rows.filter((r) => r.status === 'CONFIRMED');

    if (activeRows.length > 1 || confirmedRows.length > 1 || (activeRows.length > 0 && confirmedRows.length > 0)) {
      throw new AppError(
        409,
        'RESERVATION_STATE_MISMATCH',
        'Order item has conflicting active or confirmed reservations'
      );
    }

    if (activeRows[0]) {
      selected.set(orderItemId, activeRows[0]);
    } else if (confirmedRows[0]) {
      selected.set(orderItemId, confirmedRows[0]);
    } else {
      // Latest historical non-active/non-confirmed reservation (RELEASED or EXPIRED)
      selected.set(orderItemId, rows[0]!);
    }
  }

  return selected;
}

/**
 * Atomically confirms all inventory reservations for an order and records `SALE` stock movements
 * inside the caller's transaction (`READ COMMITTED`).
 *
 * This is an internal domain service — never expose directly to customer-initiated endpoints
 * without server-side verified payment settlement.
 *
 * Lock order:
 * IdempotencyKey -> Order (FOR UPDATE) -> Payment (FOR SHARE) ->
 * Inventory (variantId ASC, FOR UPDATE) -> InventoryReservation (id ASC, FOR UPDATE) -> StockMovement INSERT.
 */
export async function confirmOrderReservationsInTx(
  tx: TransactionClient,
  input: ConfirmOrderReservationsInput
): Promise<ConfirmOrderReservationsResult> {
  const parsed = confirmInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_CONFIRMATION_INPUT', 'Invalid reservation confirmation input');
  }

  const { orderId, paymentId, actorUserId, idempotency, note } = parsed.data;
  const txNow = await resolveTransactionNow(tx, input.now);

  // 3. Acquire IdempotencyKey inside the same transaction, if supplied.
  let idempotencyRecordId: string | undefined;
  if (idempotency) {
    const requestHash = computeRequestHash({
      scope: idempotency.scope,
      orderId,
      paymentId,
    });
    const acq = await acquireIdempotencyKeyInTx<ConfirmOrderReservationsResult>(tx, {
      userId: actorUserId,
      scope: idempotency.scope,
      key: idempotency.key,
      requestHash,
      ttlSeconds: idempotency.ttlSeconds,
      now: txNow,
    });
    if (acq.kind === 'replay') {
      if (!acq.response || typeof acq.response !== 'object') {
        throw new AppError(409, 'IDEMPOTENCY_CONFLICT', 'Stored idempotency response is invalid');
      }
      return {
        ...acq.response,
        replayed: true,
      };
    }
    idempotencyRecordId = acq.recordId;
  }

  // 4. Lock Order using FOR UPDATE.
  const orderRows = await tx.$queryRawUnsafe<OrderRow[]>(
    `SELECT "id"::text AS "id", "userId"::text AS "userId", "status"::text AS "status", "confirmedAt", "expiresAt"
     FROM "Order"
     WHERE "id" = $1::uuid
     FOR UPDATE`,
    orderId
  );
  const order = orderRows[0];
  if (!order) {
    throw new AppError(404, 'ORDER_NOT_FOUND', 'Order was not found');
  }
  if (order.userId !== actorUserId) {
    throw new AppError(403, 'FORBIDDEN', 'Actor does not match order ownership');
  }

  const isPendingOrder = order.status === 'PENDING_PAYMENT';
  const isAlreadyConfirmedOrder = POST_CONFIRMED_ORDER_STATUSES.has(order.status);

  if (!isPendingOrder && !isAlreadyConfirmedOrder) {
    throw new AppError(
      409,
      'INVALID_ORDER_STATUS',
      'Order must be PENDING_PAYMENT or already CONFIRMED to verify/confirm reservations'
    );
  }

  // 5. Lock persisted Payment using FOR SHARE.
  const paymentRows = await tx.$queryRawUnsafe<PaymentRow[]>(
    `SELECT "id"::text AS "id", "orderId"::text AS "orderId", "status"::text AS "status", "settlementRole"::text AS "settlementRole"
     FROM "Payment"
     WHERE "id" = $1::uuid
     FOR SHARE`,
    paymentId
  );
  const payment = paymentRows[0];
  if (!payment) {
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record was not found');
  }

  // 6. Verify payment ownership, PRIMARY settlement role, and status rules.
  if (payment.orderId !== order.id) {
    throw new AppError(409, 'PAYMENT_ORDER_MISMATCH', 'Payment does not belong to the requested order');
  }
  if (payment.settlementRole !== 'PRIMARY') {
    throw new AppError(409, 'PAYMENT_NOT_PRIMARY', 'Payment settlement role must be PRIMARY');
  }

  if (isPendingOrder) {
    if (payment.status !== 'SUCCEEDED') {
      throw new AppError(
        409,
        'PAYMENT_NOT_SUCCEEDED',
        'Initial order confirmation requires Payment status SUCCEEDED'
      );
    }
  } else if (!HISTORICAL_SETTLED_PAYMENT_STATUSES.has(payment.status)) {
    throw new AppError(
      409,
      'PAYMENT_NOT_SETTLED',
      'Confirmed order verification requires a settled Payment status'
    );
  }

  // 7. Load all persisted OrderItems in deterministic ascending ID order.
  const orderItems = await tx.$queryRawUnsafe<OrderItemRow[]>(
    `SELECT "id"::text AS "id", "variantId"::text AS "variantId", "quantity"
     FROM "OrderItem"
     WHERE "orderId" = $1::uuid
     ORDER BY "id" ASC`,
    orderId
  );

  if (orderItems.length === 0) {
    throw new AppError(422, 'ORDER_HAS_NO_ITEMS', 'Order has no items to confirm');
  }

  const resolvedItems: Array<{ orderItemId: string; variantId: string; quantity: number }> = [];
  for (const item of orderItems) {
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
  }

  const orderItemIds = resolvedItems.map((i) => i.orderItemId);

  // 8. Discover matching reservation metadata without locking.
  const candidateReservations = await tx.$queryRawUnsafe<ReservationCandidateRow[]>(
    `SELECT "id"::text AS "id", "orderItemId"::text AS "orderItemId",
            "variantId"::text AS "variantId", "status"::text AS "status"
     FROM "InventoryReservation"
     WHERE "orderItemId" = ANY($1::uuid[])
     ORDER BY "createdAt" DESC, "id" DESC`,
    orderItemIds
  );

  const selectedByOrderItem = selectTargetReservationPerOrderItem(orderItemIds, candidateReservations);
  const selectedIds = Array.from(selectedByOrderItem.values()).map((r) => r.id);

  // 9. Lock Inventory rows in ascending variantId order (before locking InventoryReservation).
  const variantIdsForLock = sortUniqueUuids([
    ...resolvedItems.map((i) => i.variantId),
    ...Array.from(selectedByOrderItem.values()).map((r) => r.variantId),
  ]);
  const lockedInventories = await lockInventoriesUpdateAscending(tx, variantIdsForLock);
  const inventoryMap = new Map(lockedInventories.map((inv) => [inv.variantId, inv]));

  for (const item of resolvedItems) {
    if (!inventoryMap.has(item.variantId)) {
      throw new AppError(404, 'INVENTORY_NOT_FOUND', 'Inventory record missing for variant');
    }
  }

  // 10. Lock InventoryReservation rows in ascending ID order.
  const lockedReservations = await lockReservationsUpdateAscending(tx, selectedIds);
  const lockedResByOrderItem = new Map<string, LockedReservationRow>();
  for (const res of lockedReservations) {
    lockedResByOrderItem.set(res.orderItemId, res);
  }

  if (lockedResByOrderItem.size !== resolvedItems.length) {
    throw new AppError(
      404,
      'RESERVATION_NOT_FOUND',
      'One or more inventory reservations could not be locked'
    );
  }

  // 11. Recheck all states, relationships, and quantities after acquiring locks.
  let activeCount = 0;
  let confirmedCount = 0;

  for (const item of resolvedItems) {
    const res = lockedResByOrderItem.get(item.orderItemId);
    if (!res) {
      throw new AppError(404, 'RESERVATION_NOT_FOUND', 'Missing reservation for order item');
    }
    if (res.variantId !== item.variantId || res.quantity !== item.quantity) {
      throw new AppError(
        409,
        'RESERVATION_ITEM_MISMATCH',
        'Reservation variant or quantity does not match persisted order item'
      );
    }

    if (res.status === 'ACTIVE') {
      activeCount += 1;
    } else if (res.status === 'CONFIRMED') {
      confirmedCount += 1;
    } else if (res.status === 'RELEASED') {
      throw new AppError(
        409,
        'RESERVATION_ALREADY_RELEASED',
        'Released inventory reservation cannot be confirmed'
      );
    } else {
      throw new AppError(
        409,
        'RESERVATION_ALREADY_EXPIRED',
        'Expired inventory reservation cannot be confirmed'
      );
    }
  }

  if (activeCount > 0 && confirmedCount > 0) {
    throw new AppError(
      409,
      'RESERVATION_STATE_MISMATCH',
      'Order items contain mixed ACTIVE and CONFIRMED reservation states'
    );
  }

  // Already-confirmed order idempotency verification path
  if (isAlreadyConfirmedOrder) {
    if (confirmedCount !== resolvedItems.length) {
      throw new AppError(
        409,
        'RESERVATION_STATE_MISMATCH',
        'Already-confirmed order must have every reservation in CONFIRMED state'
      );
    }
    if (!order.confirmedAt) {
      throw new AppError(
        409,
        'ORDER_CONFIRMATION_INCONSISTENT',
        'Confirmed order is missing confirmedAt timestamp'
      );
    }

    const movements = await tx.$queryRawUnsafe<StockMovementRow[]>(
      `SELECT
         "id"::text AS "id",
         "variantId"::text AS "variantId",
         "type"::text AS "type",
         "quantity",
         "referenceType",
         "referenceId"
       FROM "StockMovement"
       WHERE "type" = 'SALE'::"StockMovementType"
         AND "referenceType" = 'ORDER_ITEM'
         AND "referenceId" = ANY($1::text[])`,
      orderItemIds
    );

    const movementByOrderItem = new Map<string, StockMovementRow[]>();
    for (const m of movements) {
      if (!m.referenceId) continue;
      const arr = movementByOrderItem.get(m.referenceId);
      if (arr) {
        arr.push(m);
      } else {
        movementByOrderItem.set(m.referenceId, [m]);
      }
    }

    const confirmations: ConfirmedItemSummary[] = [];
    for (const item of resolvedItems) {
      const res = lockedResByOrderItem.get(item.orderItemId)!;
      const itemMovements = movementByOrderItem.get(item.orderItemId) ?? [];
      if (itemMovements.length !== 1) {
        throw new AppError(
          409,
          'STOCK_MOVEMENT_INCONSISTENT',
          'Confirmed order item is missing matching SALE stock movement'
        );
      }
      const m = itemMovements[0]!;
      if (
        m.type !== 'SALE' ||
        m.referenceType !== 'ORDER_ITEM' ||
        m.referenceId !== item.orderItemId ||
        m.variantId !== item.variantId ||
        m.quantity !== -item.quantity
      ) {
        throw new AppError(
          409,
          'STOCK_MOVEMENT_INCONSISTENT',
          'SALE stock movement does not match confirmed order item'
        );
      }

      confirmations.push({
        reservationId: res.id,
        orderItemId: item.orderItemId,
        variantId: item.variantId,
        quantity: item.quantity,
        status: 'CONFIRMED',
        stockMovementId: m.id,
      });
    }

    const idempotentResult: ConfirmOrderReservationsResult = {
      orderId,
      paymentId,
      confirmedAt: toDate(order.confirmedAt).toISOString(),
      replayed: false,
      idempotent: true,
      confirmations,
    };

    if (idempotencyRecordId) {
      await completeIdempotencyKeyInTx(tx, {
        recordId: idempotencyRecordId,
        statusCode: 200,
        response: idempotentResult,
        now: txNow,
      });
    }

    return idempotentResult;
  }

  // Initial confirmation path (isPendingOrder === true)
  if (activeCount !== resolvedItems.length) {
    throw new AppError(
      409,
      'RESERVATION_STATE_MISMATCH',
      'Initial confirmation requires every order item reservation to be ACTIVE'
    );
  }

  // 12. Reject ACTIVE reservations where expiresAt <= txNow.
  const requiredByVariant = new Map<string, number>();
  for (const item of resolvedItems) {
    const res = lockedResByOrderItem.get(item.orderItemId)!;
    if (toDate(res.expiresAt).getTime() <= txNow.getTime()) {
      throw new AppError(
        409,
        'RESERVATION_EXPIRED',
        'Active reservation has passed expiresAt and cannot be confirmed'
      );
    }
    requiredByVariant.set(item.variantId, (requiredByVariant.get(item.variantId) ?? 0) + item.quantity);
  }

  const sortedVariantIds = sortUniqueUuids(requiredByVariant.keys());
  for (const variantId of sortedVariantIds) {
    const needed = requiredByVariant.get(variantId) ?? 0;
    const inv = inventoryMap.get(variantId)!;
    if (inv.onHand < needed || inv.reserved < needed || inv.reserved > inv.onHand) {
      throw new AppError(
        409,
        'INSUFFICIENT_OR_INCONSISTENT_INVENTORY',
        'Inventory onHand or reserved is insufficient to confirm reservation'
      );
    }
  }

  // 13. Promote Order to CONFIRMED with confirmedAt within the same transaction.
  const updatedOrders = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `UPDATE "Order"
     SET "status" = 'CONFIRMED'::"OrderStatus",
         "confirmedAt" = $2::timestamptz,
         "updatedAt" = $2::timestamptz
     WHERE "id" = $1::uuid
       AND "status" = 'PENDING_PAYMENT'::"OrderStatus"
     RETURNING "id"::text AS "id"`,
    orderId,
    txNow
  );
  if (updatedOrders.length !== 1) {
    throw new AppError(409, 'INVALID_ORDER_STATUS', 'Order status changed before confirmation');
  }

  // 14. Transition all reservations ACTIVE -> CONFIRMED using UPDATE ... RETURNING and assert count.
  const reservationIdsToConfirm = sortUniqueUuids(
    Array.from(lockedResByOrderItem.values()).map((r) => r.id)
  );
  const confirmedRows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
    `UPDATE "InventoryReservation"
     SET "status" = 'CONFIRMED'::"ReservationStatus",
         "updatedAt" = $2::timestamptz
     WHERE "id" = ANY($1::uuid[])
       AND "status" = 'ACTIVE'::"ReservationStatus"
     RETURNING "id"::text AS "id"`,
    reservationIdsToConfirm,
    txNow
  );
  if (confirmedRows.length !== reservationIdsToConfirm.length) {
    throw new AppError(
      409,
      'RESERVATION_STATE_MISMATCH',
      'Failed to transition all active reservations to CONFIRMED'
    );
  }

  // 15. Atomically decrement both Inventory.onHand and Inventory.reserved per variant with RETURNING.
  for (const variantId of sortedVariantIds) {
    const needed = requiredByVariant.get(variantId) ?? 0;
    const invUpdated = await tx.$queryRawUnsafe<Array<{ onHand: number; reserved: number }>>(
      `UPDATE "Inventory"
       SET "onHand" = "onHand" - $2,
           "reserved" = "reserved" - $2,
           "updatedAt" = $3::timestamptz
       WHERE "variantId" = $1::uuid
         AND "onHand" >= $2
         AND "reserved" >= $2
       RETURNING "onHand", "reserved"`,
      variantId,
      needed,
      txNow
    );
    if (invUpdated.length !== 1) {
      throw new AppError(
        409,
        'INSUFFICIENT_OR_INCONSISTENT_INVENTORY',
        'Inventory update failed guard check during confirmation'
      );
    }
  }

  // 16 & 17. Insert exactly one SALE StockMovement per OrderItem and verify insert count.
  const movementNote = note ?? `Sale confirmed for order ${orderId}`;
  const confirmations: ConfirmedItemSummary[] = [];

  for (const item of resolvedItems) {
    const res = lockedResByOrderItem.get(item.orderItemId)!;
    const movementId = randomUUID();
    const insertedMovements = await tx.$queryRawUnsafe<Array<{ id: string }>>(
      `INSERT INTO "StockMovement" (
         "id", "variantId", "type", "quantity", "referenceType", "referenceId", "note", "createdAt"
       ) VALUES (
         $1::uuid, $2::uuid, 'SALE'::"StockMovementType", $3, 'ORDER_ITEM', $4, $5, $6::timestamptz
       )
       RETURNING "id"::text AS "id"`,
      movementId,
      item.variantId,
      -item.quantity,
      item.orderItemId,
      movementNote,
      txNow
    );
    if (insertedMovements.length !== 1 || !insertedMovements[0]) {
      throw new AppError(500, 'STOCK_MOVEMENT_INSERT_FAILED', 'Failed to record SALE stock movement');
    }

    confirmations.push({
      reservationId: res.id,
      orderItemId: item.orderItemId,
      variantId: item.variantId,
      quantity: item.quantity,
      status: 'CONFIRMED',
      stockMovementId: insertedMovements[0].id,
    });
  }

  if (confirmations.length !== resolvedItems.length) {
    throw new AppError(500, 'STOCK_MOVEMENT_COUNT_MISMATCH', 'Stock movement count mismatch');
  }

  const result: ConfirmOrderReservationsResult = {
    orderId,
    paymentId,
    confirmedAt: txNow.toISOString(),
    replayed: false,
    idempotent: false,
    confirmations,
  };

  // 18. Complete IdempotencyKey inside the same transaction.
  if (idempotencyRecordId) {
    await completeIdempotencyKeyInTx(tx, {
      recordId: idempotencyRecordId,
      statusCode: 200,
      response: result,
      now: txNow,
    });
  }

  return result;
}

/**
 * Confirms order reservations inside a `READ COMMITTED` transaction via `runInTransaction()`.
 * Maps exhausted transient errors and constraint violations outside the retryable callback.
 */
export async function confirmOrderReservations(
  input: ConfirmOrderReservationsInput,
  txOptions?: RunInTransactionOptions
): Promise<ConfirmOrderReservationsResult> {
  try {
    return await runInTransaction((tx) => confirmOrderReservationsInTx(tx, input), txOptions);
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}
