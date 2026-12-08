import { describe, expect, it } from 'vitest';
import {
  Prisma,
  type InteractiveTransactionOptions,
  type InteractiveTransactionRunner,
  type TransactionClient,
} from '@nexora/db';
import { AppError } from '../src/middleware/errorHandler';
import {
  confirmOrderReservations,
  confirmOrderReservationsInTx,
  type ConfirmOrderReservationsInput,
} from '../src/services/inventoryConfirmation.service';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const PAYMENT_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_USER_ID = '44444444-4444-4444-8444-444444444444';
const OTHER_ORDER_ID = '55555555-5555-4555-8555-555555555555';

const ITEM_ID_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ITEM_ID_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const VARIANT_ID_HIGH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9';
const VARIANT_ID_LOW = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const INV_ID_1 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const INV_ID_2 = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const RES_ID_HIGH = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd9';
const RES_ID_LOW = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
const MOVE_ID_1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
const MOVE_ID_2 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';

const TX_NOW = new Date('2026-12-04T10:00:00.000Z');
const FUTURE_EXPIRY = new Date('2026-12-04T10:15:00.000Z');
const PAST_EXPIRY = new Date('2026-12-04T09:59:59.000Z');

interface QueryCall {
  sql: string;
  params: unknown[];
}

interface SqlRule {
  name: string;
  match: (sql: string, params: unknown[]) => boolean;
  respond: (sql: string, params: unknown[]) => unknown | Promise<unknown>;
}

function makeMockTx(rules: SqlRule[]) {
  const calls: QueryCall[] = [];

  const dispatch = async (sql: string, params: unknown[]): Promise<unknown> => {
    calls.push({ sql, params });
    const rule = rules.find((candidate) => candidate.match(sql, params));
    if (!rule) {
      throw new Error(`Unexpected SQL query in mock tx: ${sql}`);
    }
    return rule.respond(sql, params);
  };

  const tx = {
    $queryRawUnsafe: (sql: string, ...params: unknown[]) => dispatch(sql, params),
    $executeRawUnsafe: (sql: string, ...params: unknown[]) => dispatch(sql, params),
  } as unknown as TransactionClient;

  return { tx, calls };
}

function makeRunner(
  attemptFactory: (attempt: number) => TransactionClient | Promise<TransactionClient>
): { runner: InteractiveTransactionRunner; attempts: number[]; optionsSeen: InteractiveTransactionOptions[] } {
  const attempts: number[] = [];
  const optionsSeen: InteractiveTransactionOptions[] = [];

  const runner: InteractiveTransactionRunner = {
    async $transaction<T>(
      fn: (tx: TransactionClient) => Promise<T>,
      options?: InteractiveTransactionOptions
    ): Promise<T> {
      const attempt = attempts.length + 1;
      attempts.push(attempt);
      if (options) {
        optionsSeen.push(options);
      }
      const tx = await attemptFactory(attempt);
      return fn(tx);
    },
  };

  return { runner, attempts, optionsSeen };
}

function makePrismaKnownError(code: string, message = 'Prisma error', meta?: Record<string, unknown>) {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: '6.19.3',
    meta,
  });
}

function makePgError(sqlState: string, message = 'PostgreSQL error', constraint?: string): Error {
  const err = new Error(message) as Error & { code?: string; constraint?: string };
  err.code = sqlState;
  if (constraint) {
    err.constraint = constraint;
  }
  return err;
}

function baseInput(overrides: Partial<ConfirmOrderReservationsInput> = {}): ConfirmOrderReservationsInput {
  return {
    orderId: ORDER_ID,
    paymentId: PAYMENT_ID,
    actorUserId: USER_ID,
    now: TX_NOW,
    ...overrides,
  };
}

interface HappyRuleOverrides {
  order?: {
    id: string;
    userId: string;
    status: string;
    confirmedAt: Date | null;
    expiresAt: Date | null;
  } | null;
  payment?: {
    id: string;
    orderId: string;
    status: string;
    settlementRole: string;
  } | null;
  orderItems?: Array<{
    id: string;
    variantId: string | null;
    quantity: number;
  }>;
  discoveredReservations?: Array<{
    id: string;
    orderItemId: string;
    variantId: string;
    status: string;
  }>;
  lockedInventories?: Array<{
    id: string;
    variantId: string;
    onHand: number;
    reserved: number;
  }>;
  lockedReservations?: Array<{
    id: string;
    orderItemId: string;
    variantId: string;
    quantity: number;
    status: string;
    expiresAt: Date;
  }>;
  existingSaleMovements?: Array<{
    id: string;
    variantId: string;
    type: string;
    quantity: number;
    referenceType: string | null;
    referenceId: string | null;
  }>;
  orderUpdateRows?: Array<{ id: string }>;
  reservationUpdateRows?: Array<{ id: string }>;
  inventoryUpdateHandler?: (variantId: string, qty: number) => Array<{ onHand: number; reserved: number }>;
  saleMovementInsertHandler?: (variantId: string) => Array<{ id: string }>;
}

function buildRules(overrides: HappyRuleOverrides = {}): SqlRule[] {
  const orderRow =
    overrides.order !== undefined
      ? overrides.order
      : {
          id: ORDER_ID,
          userId: USER_ID,
          status: 'PENDING_PAYMENT',
          confirmedAt: null,
          expiresAt: FUTURE_EXPIRY,
        };

  const paymentRow =
    overrides.payment !== undefined
      ? overrides.payment
      : {
          id: PAYMENT_ID,
          orderId: ORDER_ID,
          status: 'SUCCEEDED',
          settlementRole: 'PRIMARY',
        };

  const orderItems = overrides.orderItems ?? [
    { id: ITEM_ID_1, variantId: VARIANT_ID_HIGH, quantity: 2 },
    { id: ITEM_ID_2, variantId: VARIANT_ID_LOW, quantity: 3 },
  ];

  const discoveredReservations = overrides.discoveredReservations ?? [
    { id: RES_ID_HIGH, orderItemId: ITEM_ID_1, variantId: VARIANT_ID_HIGH, status: 'ACTIVE' },
    { id: RES_ID_LOW, orderItemId: ITEM_ID_2, variantId: VARIANT_ID_LOW, status: 'ACTIVE' },
  ];

  const lockedInventories = overrides.lockedInventories ?? [
    { id: INV_ID_2, variantId: VARIANT_ID_LOW, onHand: 10, reserved: 4 },
    { id: INV_ID_1, variantId: VARIANT_ID_HIGH, onHand: 8, reserved: 2 },
  ];

  const lockedReservations = overrides.lockedReservations ?? [
    {
      id: RES_ID_LOW,
      orderItemId: ITEM_ID_2,
      variantId: VARIANT_ID_LOW,
      quantity: 3,
      status: 'ACTIVE',
      expiresAt: FUTURE_EXPIRY,
    },
    {
      id: RES_ID_HIGH,
      orderItemId: ITEM_ID_1,
      variantId: VARIANT_ID_HIGH,
      quantity: 2,
      status: 'ACTIVE',
      expiresAt: FUTURE_EXPIRY,
    },
  ];

  return [
    {
      name: 'select_now',
      match: (sql) => sql.includes('SELECT NOW() AS "now"'),
      respond: () => [{ now: TX_NOW }],
    },
    {
      name: 'lock_order',
      match: (sql) => sql.includes('FROM "Order"') && sql.includes('FOR UPDATE'),
      respond: () => (orderRow ? [orderRow] : []),
    },
    {
      name: 'lock_payment',
      match: (sql) => sql.includes('FROM "Payment"') && sql.includes('FOR SHARE'),
      respond: () => (paymentRow ? [paymentRow] : []),
    },
    {
      name: 'select_order_items',
      match: (sql) => sql.includes('FROM "OrderItem"'),
      respond: () => orderItems,
    },
    {
      name: 'lock_inventories',
      match: (sql) =>
        sql.includes('FROM unnest') && sql.includes('FROM "Inventory"') && sql.includes('FOR UPDATE'),
      respond: () => lockedInventories,
    },
    {
      name: 'lock_reservations',
      match: (sql) =>
        sql.includes('FROM unnest') &&
        sql.includes('FROM "InventoryReservation"') &&
        sql.includes('FOR UPDATE'),
      respond: () => lockedReservations,
    },
    {
      name: 'discover_reservations',
      match: (sql) =>
        sql.includes('FROM "InventoryReservation"') &&
        sql.includes('WHERE "orderItemId" = ANY') &&
        !sql.includes('FOR UPDATE'),
      respond: () => discoveredReservations,
    },
    {
      name: 'select_existing_sale_movements',
      match: (sql) => sql.includes('FROM "StockMovement"') && sql.includes("'SALE'"),
      respond: () => overrides.existingSaleMovements ?? [],
    },
    {
      name: 'update_order_confirmed',
      match: (sql) => sql.includes('UPDATE "Order"'),
      respond: () => overrides.orderUpdateRows ?? [{ id: ORDER_ID }],
    },
    {
      name: 'update_reservations_confirmed',
      match: (sql) => sql.includes('UPDATE "InventoryReservation"'),
      respond: () =>
        overrides.reservationUpdateRows ?? lockedReservations.map((row) => ({ id: row.id })),
    },
    {
      name: 'update_inventory_decrement',
      match: (sql) => sql.includes('UPDATE "Inventory"'),
      respond: (_sql, params) => {
        const variantId = String(params[0]);
        const qty = Number(params[1]);
        if (overrides.inventoryUpdateHandler) {
          return overrides.inventoryUpdateHandler(variantId, qty);
        }
        return [{ onHand: 5, reserved: 0 }];
      },
    },
    {
      name: 'insert_stock_movement',
      match: (sql) => sql.includes('INSERT INTO "StockMovement"'),
      respond: (_sql, params) => {
        const variantId = String(params[1]);
        if (overrides.saleMovementInsertHandler) {
          return overrides.saleMovementInsertHandler(variantId);
        }
        return [{ id: variantId === VARIANT_ID_HIGH ? MOVE_ID_1 : MOVE_ID_2 }];
      },
    },
  ];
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

describe('inventoryConfirmation.service unit tests', () => {
  describe('input validation', () => {
    it('rejects invalid UUIDs before querying the database', async () => {
      const { tx, calls } = makeMockTx([]);

      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput({ orderId: 'not-a-uuid' })),
        400,
        'INVALID_CONFIRMATION_INPUT'
      );
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput({ paymentId: 'bad-payment' })),
        400,
        'INVALID_CONFIRMATION_INPUT'
      );
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput({ actorUserId: '' })),
        400,
        'INVALID_CONFIRMATION_INPUT'
      );

      expect(calls).toHaveLength(0);
    });

    it('rejects invalid now timestamp, blank note, and malformed idempotency metadata', async () => {
      const { tx, calls } = makeMockTx([]);

      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput({ now: new Date('invalid-date') })),
        400,
        'INVALID_TIMESTAMP'
      );
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput({ note: '   ' })),
        400,
        'INVALID_CONFIRMATION_INPUT'
      );
      await expectAppError(
        confirmOrderReservationsInTx(
          tx,
          baseInput({ idempotency: { key: '   ', scope: 'inventory:confirm' } })
        ),
        400,
        'INVALID_CONFIRMATION_INPUT'
      );
      await expectAppError(
        confirmOrderReservationsInTx(
          tx,
          baseInput({ idempotency: { key: 'valid-key', ttlSeconds: 0 } })
        ),
        400,
        'INVALID_CONFIRMATION_INPUT'
      );

      expect(calls).toHaveLength(0);
    });
  });

  describe('happy path, locking order, and timestamp consistency', () => {
    it('acquires locks in strict order (Order -> Payment -> Inventory ASC -> Reservation ASC) and creates one SALE movement per OrderItem', async () => {
      const { tx, calls } = makeMockTx(buildRules());

      const result = await confirmOrderReservationsInTx(
        tx,
        baseInput({ note: 'Confirmed after primary payment' })
      );

      expect(result).toEqual({
        orderId: ORDER_ID,
        paymentId: PAYMENT_ID,
        confirmedAt: TX_NOW.toISOString(),
        replayed: false,
        idempotent: false,
        confirmations: [
          {
            reservationId: RES_ID_HIGH,
            orderItemId: ITEM_ID_1,
            variantId: VARIANT_ID_HIGH,
            quantity: 2,
            status: 'CONFIRMED',
            stockMovementId: MOVE_ID_1,
          },
          {
            reservationId: RES_ID_LOW,
            orderItemId: ITEM_ID_2,
            variantId: VARIANT_ID_LOW,
            quantity: 3,
            status: 'CONFIRMED',
            stockMovementId: MOVE_ID_2,
          },
        ],
      });

      // Verify exact query order (no SELECT NOW when input.now is provided)
      const orderLockIdx = calls.findIndex((c) => c.sql.includes('FROM "Order"'));
      const paymentLockIdx = calls.findIndex((c) => c.sql.includes('FROM "Payment"'));
      const orderItemsIdx = calls.findIndex((c) => c.sql.includes('FROM "OrderItem"'));
      const discoverResIdx = calls.findIndex(
        (c) => c.sql.includes('FROM "InventoryReservation"') && !c.sql.includes('FOR UPDATE')
      );
      const lockInvIdx = calls.findIndex(
        (c) => c.sql.includes('FROM unnest') && c.sql.includes('FROM "Inventory"') && c.sql.includes('FOR UPDATE')
      );
      const lockResIdx = calls.findIndex(
        (c) =>
          c.sql.includes('FROM unnest') &&
          c.sql.includes('FROM "InventoryReservation"') &&
          c.sql.includes('FOR UPDATE')
      );
      const updateOrderIdx = calls.findIndex((c) => c.sql.includes('UPDATE "Order"'));
      const updateResIdx = calls.findIndex((c) => c.sql.includes('UPDATE "InventoryReservation"'));
      const updateInvIdx = calls.findIndex((c) => c.sql.includes('UPDATE "Inventory"'));
      const insertMoveIdx = calls.findIndex((c) => c.sql.includes('INSERT INTO "StockMovement"'));

      expect(calls.some((c) => c.sql.includes('SELECT NOW()'))).toBe(false);
      expect(orderLockIdx).toBe(0);
      expect(paymentLockIdx).toBeGreaterThan(orderLockIdx);
      expect(orderItemsIdx).toBeGreaterThan(paymentLockIdx);
      expect(discoverResIdx).toBeGreaterThan(orderItemsIdx);
      expect(lockInvIdx).toBeGreaterThan(discoverResIdx);
      expect(lockResIdx).toBeGreaterThan(lockInvIdx);
      expect(updateOrderIdx).toBeGreaterThan(lockResIdx);
      expect(updateResIdx).toBeGreaterThan(updateOrderIdx);
      expect(updateInvIdx).toBeGreaterThan(updateResIdx);
      expect(insertMoveIdx).toBeGreaterThan(updateInvIdx);

      // Verify Inventory and Reservation lock arrays are sorted ascending UUIDs
      expect(calls[lockInvIdx].params[0]).toEqual([VARIANT_ID_LOW, VARIANT_ID_HIGH]);
      expect(calls[lockResIdx].params[0]).toEqual([RES_ID_LOW, RES_ID_HIGH]);

      // Verify negative signed SALE quantity and ORDER_ITEM reference
      const moveInserts = calls.filter((c) => c.sql.includes('INSERT INTO "StockMovement"'));
      expect(moveInserts).toHaveLength(2);
      expect(moveInserts[0].params[2]).toBe(-2);
      expect(moveInserts[0].params[3]).toBe(ITEM_ID_1);
      expect(moveInserts[0].params[4]).toBe('Confirmed after primary payment');
      expect(moveInserts[0].params[5]).toEqual(TX_NOW);
      expect(moveInserts[1].params[2]).toBe(-3);
      expect(moveInserts[1].params[3]).toBe(ITEM_ID_2);
      expect(moveInserts[1].params[5]).toEqual(TX_NOW);
    });

    it('uses DB SELECT NOW() once when input.now is omitted and aggregates duplicate variants into a single Inventory decrement', async () => {
      const { tx, calls } = makeMockTx(
        buildRules({
          orderItems: [
            { id: ITEM_ID_1, variantId: VARIANT_ID_LOW, quantity: 2 },
            { id: ITEM_ID_2, variantId: VARIANT_ID_LOW, quantity: 4 },
          ],
          discoveredReservations: [
            { id: RES_ID_HIGH, orderItemId: ITEM_ID_1, variantId: VARIANT_ID_LOW, status: 'ACTIVE' },
            { id: RES_ID_LOW, orderItemId: ITEM_ID_2, variantId: VARIANT_ID_LOW, status: 'ACTIVE' },
          ],
          lockedInventories: [{ id: INV_ID_2, variantId: VARIANT_ID_LOW, onHand: 10, reserved: 6 }],
          lockedReservations: [
            {
              id: RES_ID_LOW,
              orderItemId: ITEM_ID_2,
              variantId: VARIANT_ID_LOW,
              quantity: 4,
              status: 'ACTIVE',
              expiresAt: FUTURE_EXPIRY,
            },
            {
              id: RES_ID_HIGH,
              orderItemId: ITEM_ID_1,
              variantId: VARIANT_ID_LOW,
              quantity: 2,
              status: 'ACTIVE',
              expiresAt: FUTURE_EXPIRY,
            },
          ],
        })
      );

      const inputWithoutNow = baseInput();
      delete inputWithoutNow.now;
      const result = await confirmOrderReservationsInTx(tx, inputWithoutNow);

      expect(result.confirmedAt).toBe(TX_NOW.toISOString());
      expect(calls.filter((c) => c.sql.includes('SELECT NOW()'))).toHaveLength(1);

      const lockInvCall = calls.find(
        (c) => c.sql.includes('FROM unnest') && c.sql.includes('FROM "Inventory"')
      );
      expect(lockInvCall?.params[0]).toEqual([VARIANT_ID_LOW]);

      const invUpdates = calls.filter((c) => c.sql.includes('UPDATE "Inventory"'));
      expect(invUpdates).toHaveLength(1);
      expect(invUpdates[0].params).toEqual([VARIANT_ID_LOW, 6, TX_NOW]);
    });
  });

  describe('order ownership and payment trust verification', () => {
    it('rejects missing Order with 404 ORDER_NOT_FOUND', async () => {
      const { tx } = makeMockTx(buildRules({ order: null }));
      await expectAppError(confirmOrderReservationsInTx(tx, baseInput()), 404, 'ORDER_NOT_FOUND');
    });

    it('rejects mismatched actorUserId with 403 FORBIDDEN', async () => {
      const { tx, calls } = makeMockTx(buildRules());
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput({ actorUserId: OTHER_USER_ID })),
        403,
        'FORBIDDEN'
      );
      expect(calls.some((c) => c.sql.startsWith('UPDATE') || c.sql.startsWith('INSERT'))).toBe(
        false
      );
    });

    it('rejects missing Payment with 404 PAYMENT_NOT_FOUND', async () => {
      const { tx } = makeMockTx(buildRules({ payment: null }));
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        404,
        'PAYMENT_NOT_FOUND'
      );
    });

    it('rejects Payment belonging to a different Order with 409 PAYMENT_ORDER_MISMATCH', async () => {
      const { tx } = makeMockTx(
        buildRules({
          payment: {
            id: PAYMENT_ID,
            orderId: OTHER_ORDER_ID,
            status: 'SUCCEEDED',
            settlementRole: 'PRIMARY',
          },
        })
      );
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        409,
        'PAYMENT_ORDER_MISMATCH'
      );
    });

    it.each(['UNASSIGNED', 'DUPLICATE_CAPTURE', 'CANCELLED_ORDER_CAPTURE'])(
      'rejects non-PRIMARY settlementRole (%s) with 409 PAYMENT_NOT_PRIMARY',
      async (settlementRole) => {
        const { tx } = makeMockTx(
          buildRules({
            payment: {
              id: PAYMENT_ID,
              orderId: ORDER_ID,
              status: 'SUCCEEDED',
              settlementRole,
            },
          })
        );
        await expectAppError(
          confirmOrderReservationsInTx(tx, baseInput()),
          409,
          'PAYMENT_NOT_PRIMARY'
        );
      }
    );

    it.each(['PENDING', 'FAILED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'OVER_REFUNDED'])(
      'rejects non-SUCCEEDED payment (%s) for initial PENDING_PAYMENT confirmation with 409 PAYMENT_NOT_SUCCEEDED',
      async (status) => {
        const { tx } = makeMockTx(
          buildRules({
            payment: {
              id: PAYMENT_ID,
              orderId: ORDER_ID,
              status,
              settlementRole: 'PRIMARY',
            },
          })
        );
        await expectAppError(
          confirmOrderReservationsInTx(tx, baseInput()),
          409,
          'PAYMENT_NOT_SUCCEEDED'
        );
      }
    );

    it.each(['CANCELLED', 'REFUNDED'])(
      'rejects non-confirmable Order status (%s) with 409 INVALID_ORDER_STATUS',
      async (status) => {
        const { tx } = makeMockTx(
          buildRules({
            order: {
              id: ORDER_ID,
              userId: USER_ID,
              status,
              confirmedAt: null,
              expiresAt: FUTURE_EXPIRY,
            },
          })
        );
        await expectAppError(
          confirmOrderReservationsInTx(tx, baseInput()),
          409,
          'INVALID_ORDER_STATUS'
        );
      }
    );
  });

  describe('order items, expiry, mixed reservation states, and inventory integrity', () => {
    it('rejects an Order with no persisted items (422 ORDER_HAS_NO_ITEMS)', async () => {
      const { tx } = makeMockTx(buildRules({ orderItems: [] }));
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        422,
        'ORDER_HAS_NO_ITEMS'
      );
    });

    it('rejects OrderItems whose ProductVariant was deleted/nulled (409 ORDER_ITEM_VARIANT_UNAVAILABLE)', async () => {
      const { tx } = makeMockTx(
        buildRules({
          orderItems: [{ id: ITEM_ID_1, variantId: null, quantity: 2 }],
        })
      );
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        409,
        'ORDER_ITEM_VARIANT_UNAVAILABLE'
      );
    });

    it('rejects partial reservation coverage when an OrderItem lacks any reservation (404 RESERVATION_NOT_FOUND)', async () => {
      const { tx } = makeMockTx(
        buildRules({
          discoveredReservations: [
            { id: RES_ID_LOW, orderItemId: ITEM_ID_2, variantId: VARIANT_ID_LOW, status: 'ACTIVE' },
          ],
        })
      );
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        404,
        'RESERVATION_NOT_FOUND'
      );
    });

    it('rejects ACTIVE reservations where expiresAt <= txNow (409 RESERVATION_EXPIRED) and makes zero mutations', async () => {
      for (const expiredAt of [PAST_EXPIRY, TX_NOW]) {
        const { tx, calls } = makeMockTx(
          buildRules({
            lockedReservations: [
              {
                id: RES_ID_LOW,
                orderItemId: ITEM_ID_2,
                variantId: VARIANT_ID_LOW,
                quantity: 3,
                status: 'ACTIVE',
                expiresAt: FUTURE_EXPIRY,
              },
              {
                id: RES_ID_HIGH,
                orderItemId: ITEM_ID_1,
                variantId: VARIANT_ID_HIGH,
                quantity: 2,
                status: 'ACTIVE',
                expiresAt: expiredAt,
              },
            ],
          })
        );

        await expectAppError(
          confirmOrderReservationsInTx(tx, baseInput()),
          409,
          'RESERVATION_EXPIRED'
        );
        expect(calls.some((c) => c.sql.startsWith('UPDATE') || c.sql.startsWith('INSERT'))).toBe(
          false
        );
      }
    });

    it('rejects RELEASED reservations with 409 RESERVATION_ALREADY_RELEASED', async () => {
      const { tx } = makeMockTx(
        buildRules({
          lockedReservations: [
            {
              id: RES_ID_LOW,
              orderItemId: ITEM_ID_2,
              variantId: VARIANT_ID_LOW,
              quantity: 3,
              status: 'RELEASED',
              expiresAt: FUTURE_EXPIRY,
            },
            {
              id: RES_ID_HIGH,
              orderItemId: ITEM_ID_1,
              variantId: VARIANT_ID_HIGH,
              quantity: 2,
              status: 'ACTIVE',
              expiresAt: FUTURE_EXPIRY,
            },
          ],
        })
      );
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        409,
        'RESERVATION_ALREADY_RELEASED'
      );
    });

    it('rejects EXPIRED reservations with 409 RESERVATION_ALREADY_EXPIRED', async () => {
      const { tx } = makeMockTx(
        buildRules({
          lockedReservations: [
            {
              id: RES_ID_LOW,
              orderItemId: ITEM_ID_2,
              variantId: VARIANT_ID_LOW,
              quantity: 3,
              status: 'EXPIRED',
              expiresAt: PAST_EXPIRY,
            },
            {
              id: RES_ID_HIGH,
              orderItemId: ITEM_ID_1,
              variantId: VARIANT_ID_HIGH,
              quantity: 2,
              status: 'ACTIVE',
              expiresAt: FUTURE_EXPIRY,
            },
          ],
        })
      );
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        409,
        'RESERVATION_ALREADY_EXPIRED'
      );
    });

    it('rejects mixed ACTIVE + CONFIRMED reservation states on PENDING_PAYMENT order (409 RESERVATION_STATE_MISMATCH)', async () => {
      const { tx } = makeMockTx(
        buildRules({
          lockedReservations: [
            {
              id: RES_ID_LOW,
              orderItemId: ITEM_ID_2,
              variantId: VARIANT_ID_LOW,
              quantity: 3,
              status: 'CONFIRMED',
              expiresAt: FUTURE_EXPIRY,
            },
            {
              id: RES_ID_HIGH,
              orderItemId: ITEM_ID_1,
              variantId: VARIANT_ID_HIGH,
              quantity: 2,
              status: 'ACTIVE',
              expiresAt: FUTURE_EXPIRY,
            },
          ],
        })
      );
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        409,
        'RESERVATION_STATE_MISMATCH'
      );
    });

    it('rejects insufficient or inconsistent Inventory during decrement with 409 INSUFFICIENT_OR_INCONSISTENT_INVENTORY', async () => {
      const { tx } = makeMockTx(
        buildRules({
          inventoryUpdateHandler: () => [],
        })
      );
      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        409,
        'INSUFFICIENT_OR_INCONSISTENT_INVENTORY'
      );
    });
  });

  describe('already-confirmed order idempotent verification', () => {
    it.each(['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED', 'OVER_REFUNDED'])(
      'succeeds idempotently for CONFIRMED Order with PRIMARY payment in historical settled status %s and matching SALE movements',
      async (paymentStatus) => {
        const confirmedAt = new Date('2026-12-04T09:30:00.000Z');
        const { tx, calls } = makeMockTx(
          buildRules({
            order: {
              id: ORDER_ID,
              userId: USER_ID,
              status: 'CONFIRMED',
              confirmedAt,
              expiresAt: FUTURE_EXPIRY,
            },
            payment: {
              id: PAYMENT_ID,
              orderId: ORDER_ID,
              status: paymentStatus,
              settlementRole: 'PRIMARY',
            },
            lockedReservations: [
              {
                id: RES_ID_LOW,
                orderItemId: ITEM_ID_2,
                variantId: VARIANT_ID_LOW,
                quantity: 3,
                status: 'CONFIRMED',
                expiresAt: FUTURE_EXPIRY,
              },
              {
                id: RES_ID_HIGH,
                orderItemId: ITEM_ID_1,
                variantId: VARIANT_ID_HIGH,
                quantity: 2,
                status: 'CONFIRMED',
                expiresAt: FUTURE_EXPIRY,
              },
            ],
            existingSaleMovements: [
              {
                id: MOVE_ID_2,
                variantId: VARIANT_ID_LOW,
                type: 'SALE',
                quantity: -3,
                referenceType: 'ORDER_ITEM',
                referenceId: ITEM_ID_2,
              },
              {
                id: MOVE_ID_1,
                variantId: VARIANT_ID_HIGH,
                type: 'SALE',
                quantity: -2,
                referenceType: 'ORDER_ITEM',
                referenceId: ITEM_ID_1,
              },
            ],
          })
        );

        const result = await confirmOrderReservationsInTx(tx, baseInput());

        expect(result.idempotent).toBe(true);
        expect(result.replayed).toBe(false);
        expect(result.confirmedAt).toBe(confirmedAt.toISOString());
        expect(result.confirmations).toHaveLength(2);
        expect(calls.some((c) => c.sql.startsWith('UPDATE') || c.sql.startsWith('INSERT'))).toBe(
          false
        );
      }
    );

    it('rejects CONFIRMED Order when Payment is unsettled (409 PAYMENT_NOT_SETTLED)', async () => {
      const { tx } = makeMockTx(
        buildRules({
          order: {
            id: ORDER_ID,
            userId: USER_ID,
            status: 'CONFIRMED',
            confirmedAt: new Date('2026-12-04T09:30:00.000Z'),
            expiresAt: FUTURE_EXPIRY,
          },
          payment: {
            id: PAYMENT_ID,
            orderId: ORDER_ID,
            status: 'FAILED',
            settlementRole: 'PRIMARY',
          },
        })
      );

      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        409,
        'PAYMENT_NOT_SETTLED'
      );
    });

    it('rejects CONFIRMED Order when a SALE StockMovement is missing or has wrong quantity (409 STOCK_MOVEMENT_INCONSISTENT)', async () => {
      const { tx } = makeMockTx(
        buildRules({
          order: {
            id: ORDER_ID,
            userId: USER_ID,
            status: 'CONFIRMED',
            confirmedAt: new Date('2026-12-04T09:30:00.000Z'),
            expiresAt: FUTURE_EXPIRY,
          },
          lockedReservations: [
            {
              id: RES_ID_LOW,
              orderItemId: ITEM_ID_2,
              variantId: VARIANT_ID_LOW,
              quantity: 3,
              status: 'CONFIRMED',
              expiresAt: FUTURE_EXPIRY,
            },
            {
              id: RES_ID_HIGH,
              orderItemId: ITEM_ID_1,
              variantId: VARIANT_ID_HIGH,
              quantity: 2,
              status: 'CONFIRMED',
              expiresAt: FUTURE_EXPIRY,
            },
          ],
          existingSaleMovements: [
            {
              id: MOVE_ID_2,
              variantId: VARIANT_ID_LOW,
              type: 'SALE',
              quantity: -999,
              referenceType: 'ORDER_ITEM',
              referenceId: ITEM_ID_2,
            },
            {
              id: MOVE_ID_1,
              variantId: VARIANT_ID_HIGH,
              type: 'SALE',
              quantity: -2,
              referenceType: 'ORDER_ITEM',
              referenceId: ITEM_ID_1,
            },
          ],
        })
      );

      await expectAppError(
        confirmOrderReservationsInTx(tx, baseInput()),
        409,
        'STOCK_MOVEMENT_INCONSISTENT'
      );
    });
  });

  describe('transaction retries and database error mapping', () => {
    it('retries transient 40001 / 40P01 / P2034 conflicts and succeeds on a fresh transaction attempt', async () => {
      const { runner, attempts } = makeRunner((attempt) => {
        if (attempt === 1) {
          throw makePgError('40001', 'could not serialize access due to concurrent update');
        }
        if (attempt === 2) {
          throw makePrismaKnownError('P2034', 'Transaction failed due to a write conflict');
        }
        return makeMockTx(buildRules()).tx;
      });

      const result = await confirmOrderReservations(baseInput(), {
        client: runner,
        retry: { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 },
      });

      expect(attempts).toEqual([1, 2, 3]);
      expect(result.orderId).toBe(ORDER_ID);
      expect(result.confirmations).toHaveLength(2);
    });

    it('maps exhausted retryable serialization errors to 503 TRANSIENT_CONFLICT_EXHAUSTED', async () => {
      const { runner, attempts } = makeRunner(() => {
        throw makePgError('40P01', 'deadlock detected');
      });

      await expectAppError(
        confirmOrderReservations(baseInput(), {
          client: runner,
          retry: { maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0 },
        }),
        503,
        'TRANSIENT_CONFLICT_EXHAUSTED'
      );
      expect(attempts).toEqual([1, 2]);
    });

    it('never retries P2028 or constraint violations and maps PostgreSQL constraints to domain errors', async () => {
      const p2028Runner = makeRunner(() => {
        throw makePrismaKnownError('P2028', 'Transaction API error: Transaction already closed');
      });
      await expectAppError(
        confirmOrderReservations(baseInput(), {
          client: p2028Runner.runner,
          retry: { maxRetries: 3, baseDelayMs: 0, maxDelayMs: 0 },
        }),
        503,
        'TRANSACTION_UNAVAILABLE'
      );
      expect(p2028Runner.attempts).toEqual([1]);

      const duplicateSaleRunner = makeRunner(
        () =>
          makeMockTx(
            buildRules({
              saleMovementInsertHandler: () => {
                throw makePgError(
                  '23505',
                  'duplicate key value violates unique constraint',
                  'uq_stock_movement_sale_per_order_item'
                );
              },
            })
          ).tx
      );
      await expectAppError(
        confirmOrderReservations(baseInput(), {
          client: duplicateSaleRunner.runner,
          retry: { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 },
        }),
        409,
        'RESOURCE_CONFLICT'
      );
      expect(duplicateSaleRunner.attempts).toEqual([1]);

      const checkViolationRunner = makeRunner(
        () =>
          makeMockTx(
            buildRules({
              inventoryUpdateHandler: () => {
                throw makePgError('23514', 'check constraint failed', 'chk_inventory_bounds');
              },
            })
          ).tx
      );
      await expectAppError(
        confirmOrderReservations(baseInput(), {
          client: checkViolationRunner.runner,
          retry: { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 },
        }),
        422,
        'CONSTRAINT_VIOLATION'
      );
      expect(checkViolationRunner.attempts).toEqual([1]);
    });
  });
});
