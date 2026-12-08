import { describe, expect, it, vi } from 'vitest';
import type { InteractiveTransactionOptions, InteractiveTransactionRunner, TransactionClient } from '@nexora/db';
import { AppError } from '../src/middleware/errorHandler';
import {
  createSessionAuthMiddleware,
  extractSessionToken,
  hashSessionToken,
  type AuthenticatedRequest,
} from '../src/middleware/auth';
import {
  addCartItem,
  removeCartItem,
  updateCartItemQuantity,
} from '../src/services/cart.service';
import {
  cancelPendingOrder,
  CHECKOUT_TRANSACTION_TIMEOUT_MS,
  checkoutFromCart,
  computeServerOrderTotals,
} from '../src/services/checkout.service';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../src/utils/money';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const CART_ID = '33333333-3333-4333-8333-333333333333';
const CART_ITEM_ID = '44444444-4444-4444-8444-444444444444';
const PRODUCT_ID = '55555555-5555-4555-8555-555555555555';
const VARIANT_ID = '66666666-6666-4666-8666-666666666666';
const ADDRESS_ID = '77777777-7777-4777-8777-777777777777';
const ORDER_ID = '88888888-8888-4888-8888-888888888888';

interface SqlRule {
  match: (sql: string, params: unknown[]) => boolean;
  respond: (sql: string, params: unknown[]) => unknown;
}

function makeRunner(rules: SqlRule[]): {
  runner: InteractiveTransactionRunner;
  calls: Array<{ sql: string; params: unknown[] }>;
  txOptionsHistory: Array<InteractiveTransactionOptions | undefined>;
} {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const txOptionsHistory: Array<InteractiveTransactionOptions | undefined> = [];
  const dispatch = async (sql: string, params: unknown[]) => {
    calls.push({ sql, params });
    const found = rules.find((r) => r.match(sql, params));
    if (!found) {
      throw new Error(`Unexpected SQL in mock tx: ${sql}`);
    }
    return found.respond(sql, params);
  };

  const tx = {
    $queryRawUnsafe: (sql: string, ...params: unknown[]) => dispatch(sql, params),
    $executeRawUnsafe: (sql: string, ...params: unknown[]) => dispatch(sql, params),
  } as unknown as TransactionClient;

  const runner: InteractiveTransactionRunner = {
    async $transaction<T>(
      fn: (txClient: TransactionClient) => Promise<T>,
      options?: InteractiveTransactionOptions
    ): Promise<T> {
      txOptionsHistory.push(options);
      return fn(tx);
    },
  };

  return { runner, calls, txOptionsHistory };
}

async function expectAppError(promise: Promise<unknown>, statusCode: number, code: string) {
  try {
    await promise;
    expect.unreachable(`Expected AppError(${statusCode}, ${code})`);
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).statusCode).toBe(statusCode);
    expect((err as AppError).code).toBe(code);
  }
}

describe('money helpers', () => {
  it('converts decimal values to exact integer minor units and back without float drift', () => {
    expect(decimalToMinorUnits('49.99')).toBe(4999);
    expect(decimalToMinorUnits('100')).toBe(10000);
    expect(decimalToMinorUnits('0.50')).toBe(50);
    expect(decimalToMinorUnits('12.3000')).toBe(1230);
    expect(minorUnitsToDecimalString(4999)).toBe('49.99');
    expect(minorUnitsToDecimalString(0)).toBe('0.00');
  });

  it('rejects malformed or sub-paisa precision values', () => {
    expect(() => decimalToMinorUnits('12.345')).toThrow(AppError);
    expect(() => decimalToMinorUnits('abc')).toThrow(AppError);
  });
});

describe('session auth middleware', () => {
  it('extracts Bearer or cookie tokens and rejects short/missing tokens', () => {
    expect(
      extractSessionToken({
        headers: { authorization: 'Bearer valid_session_token_123456' },
      } as never)
    ).toBe('valid_session_token_123456');

    expect(
      extractSessionToken({
        headers: { cookie: 'foo=bar; nexora_session=cookie_session_token_7890' },
      } as never)
    ).toBe('cookie_session_token_7890');

    expect(
      extractSessionToken({
        headers: { 'x-user-id': USER_A },
      } as never)
    ).toBeNull();
  });

  it('authenticates active DB session and rejects revoked/expired/suspended sessions', async () => {
    const rawToken = 'session_secret_token_abcdef123456';
    const expectedHash = hashSessionToken(rawToken);
    let sessionRows: unknown[] = [
      {
        sessionId: '99999999-9999-4999-8999-999999999999',
        userId: USER_A,
        role: 'CUSTOMER',
        userStatus: 'ACTIVE',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      },
    ];

    const middleware = createSessionAuthMiddleware({
      client: {
        $queryRawUnsafe: vi.fn(async (_sql: string, hashArg: unknown) => {
          expect(hashArg).toBe(expectedHash);
          return sessionRows;
        }),
        $executeRawUnsafe: vi.fn(async () => 1),
      } as never,
    });

    const req = {
      headers: { authorization: `Bearer ${rawToken}` },
    } as AuthenticatedRequest;
    const next = vi.fn();

    await middleware(req, {} as never, next);
    expect(next).toHaveBeenCalledWith();
    expect(req.auth).toEqual({
      sessionId: '99999999-9999-4999-8999-999999999999',
      userId: USER_A,
      role: 'CUSTOMER',
    });

    // Expired session -> 401 SESSION_EXPIRED
    sessionRows = [
      {
        sessionId: '99999999-9999-4999-8999-999999999999',
        userId: USER_A,
        role: 'CUSTOMER',
        userStatus: 'ACTIVE',
        revokedAt: null,
        expiresAt: new Date(Date.now() - 10_000),
      },
    ];
    const nextExpired = vi.fn();
    await middleware({ headers: { authorization: `Bearer ${rawToken}` } } as never, {} as never, nextExpired);
    expect(nextExpired.mock.calls[0]?.[0]).toMatchObject({ statusCode: 401, code: 'SESSION_EXPIRED' });

    // Suspended user -> 403 ACCOUNT_INACTIVE
    sessionRows = [
      {
        sessionId: '99999999-9999-4999-8999-999999999999',
        userId: USER_A,
        role: 'CUSTOMER',
        userStatus: 'SUSPENDED',
        revokedAt: null,
        expiresAt: new Date(Date.now() + 60_000),
      },
    ];
    const nextSuspended = vi.fn();
    await middleware(
      { headers: { authorization: `Bearer ${rawToken}` } } as never,
      {} as never,
      nextSuspended
    );
    expect(nextSuspended.mock.calls[0]?.[0]).toMatchObject({
      statusCode: 403,
      code: 'ACCOUNT_INACTIVE',
    });
  });
});

describe('cart service unit tests', () => {
  it('blocks accessing or mutating another user cart item with 403 FORBIDDEN', async () => {
    const { runner } = makeRunner([
      {
        match: (sql) => sql.includes('FROM "CartItem" ci') && sql.includes('FOR UPDATE OF c, ci'),
        respond: () => [
          {
            id: CART_ITEM_ID,
            cartId: CART_ID,
            cartUserId: USER_A,
            variantId: VARIANT_ID,
            quantity: 1,
          },
        ],
      },
    ]);

    await expectAppError(
      updateCartItemQuantity({ actorUserId: USER_B, cartItemId: CART_ITEM_ID, quantity: 2 }, { client: runner }),
      403,
      'FORBIDDEN'
    );
    await expectAppError(
      removeCartItem({ actorUserId: USER_B, cartItemId: CART_ITEM_ID }, { client: runner }),
      403,
      'FORBIDDEN'
    );
  });

  it('rejects adding unavailable products or quantities exceeding available stock', async () => {
    const { runner: inactiveProductRunner } = makeRunner([
      { match: (sql) => sql.includes('INSERT INTO "Cart"'), respond: () => 1 },
      { match: (sql) => sql.includes('FROM "Cart"'), respond: () => [{ id: CART_ID, userId: USER_A }] },
      { match: (sql) => sql.includes('FROM "CartItem"'), respond: () => [] },
      {
        match: (sql) => sql.includes('SELECT "productId"'),
        respond: () => [{ productId: PRODUCT_ID }],
      },
      {
        match: (sql) => sql.includes('FROM "Product"'),
        respond: () => [{ status: 'ARCHIVED' }],
      },
    ]);

    await expectAppError(
      addCartItem({ actorUserId: USER_A, variantId: VARIANT_ID, quantity: 1 }, { client: inactiveProductRunner }),
      409,
      'PRODUCT_UNAVAILABLE'
    );

    const { runner: lowStockRunner } = makeRunner([
      { match: (sql) => sql.includes('INSERT INTO "Cart"'), respond: () => 1 },
      { match: (sql) => sql.includes('FROM "Cart"'), respond: () => [{ id: CART_ID, userId: USER_A }] },
      { match: (sql) => sql.includes('FROM "CartItem"'), respond: () => [] },
      {
        match: (sql) => sql.includes('SELECT "productId"'),
        respond: () => [{ productId: PRODUCT_ID }],
      },
      {
        match: (sql) => sql.includes('FROM "Product"'),
        respond: () => [{ status: 'ACTIVE' }],
      },
      {
        match: (sql) => sql.includes('FROM "ProductVariant" pv'),
        respond: () => [
          {
            variantId: VARIANT_ID,
            productId: PRODUCT_ID,
            productStatus: 'ACTIVE',
            variantIsActive: true,
            onHand: 5,
            reserved: 4,
          },
        ],
      },
    ]);

    await expectAppError(
      addCartItem({ actorUserId: USER_A, variantId: VARIANT_ID, quantity: 2 }, { client: lowStockRunner }),
      409,
      'INSUFFICIENT_STOCK'
    );
  });
});

describe('checkout service unit tests', () => {
  it('computes server totals accurately using integer minor units', () => {
    const belowThreshold = computeServerOrderTotals(50000);
    expect(belowThreshold).toEqual({
      subtotalMinor: 50000,
      discountMinor: 0,
      shippingMinor: 9900,
      taxMinor: 9000,
      grandTotalMinor: 68900,
    });

    const freeShipping = computeServerOrderTotals(100000);
    expect(freeShipping).toEqual({
      subtotalMinor: 100000,
      discountMinor: 0,
      shippingMinor: 0,
      taxMinor: 18000,
      grandTotalMinor: 118000,
    });
  });

  it('rejects checkout using another user delivery address with 403 FORBIDDEN', async () => {
    const { runner } = makeRunner([
      { match: (sql) => sql.includes('SELECT NOW()'), respond: () => [{ now: new Date() }] },
      {
        match: (sql) => sql.includes('FROM "Address"'),
        respond: () => [
          {
            id: ADDRESS_ID,
            userId: USER_A,
            recipientName: 'Owner',
            phone: '+919999999999',
            addressLine1: '1 Main St',
            addressLine2: null,
            city: 'Bengaluru',
            state: 'KA',
            postalCode: '560001',
            country: 'IN',
          },
        ],
      },
    ]);

    await expectAppError(
      checkoutFromCart({ actorUserId: USER_B, addressId: ADDRESS_ID }, { client: runner }),
      403,
      'FORBIDDEN'
    );
  });

  it('rejects checkout on empty cart with 422 EMPTY_CART and sets scoped 45s timeout', async () => {
    const { runner, txOptionsHistory } = makeRunner([
      { match: (sql) => sql.includes('SELECT NOW()'), respond: () => [{ now: new Date() }] },
      {
        match: (sql) => sql.includes('FROM "Address"'),
        respond: () => [
          {
            id: ADDRESS_ID,
            userId: USER_A,
            recipientName: 'Owner',
            phone: '+919999999999',
            addressLine1: '1 Main St',
            addressLine2: null,
            city: 'Bengaluru',
            state: 'KA',
            postalCode: '560001',
            country: 'IN',
          },
        ],
      },
      {
        match: (sql) => sql.includes('FROM "Cart"'),
        respond: () => [
          {
            cartId: CART_ID,
            userId: USER_A,
            cartItemId: null,
            variantId: null,
            quantity: null,
          },
        ],
      },
    ]);

    await expectAppError(
      checkoutFromCart({ actorUserId: USER_A, addressId: ADDRESS_ID }, { client: runner }),
      422,
      'EMPTY_CART'
    );
    expect(txOptionsHistory[0]?.timeout).toBe(CHECKOUT_TRANSACTION_TIMEOUT_MS);
    expect(CHECKOUT_TRANSACTION_TIMEOUT_MS).toBe(45_000);
  });

  it('rejects cancelling a CONFIRMED order with 409 INVALID_ORDER_STATUS', async () => {
    const { runner } = makeRunner([
      { match: (sql) => sql.includes('SELECT NOW()'), respond: () => [{ now: new Date() }] },
      {
        match: (sql) => sql.includes('FROM "Order"') && sql.includes('FOR UPDATE'),
        respond: () => [{ id: ORDER_ID, userId: USER_A, status: 'CONFIRMED' }],
      },
    ]);

    await expectAppError(
      cancelPendingOrder({ actorUserId: USER_A, orderId: ORDER_ID }, { client: runner }),
      409,
      'INVALID_ORDER_STATUS'
    );
  });
});
