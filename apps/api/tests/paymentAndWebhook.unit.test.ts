import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { InteractiveTransactionOptions, InteractiveTransactionRunner, TransactionClient } from '@nexora/db';
import { AppError } from '../src/middleware/errorHandler';
import {
  createRazorpayPaymentOrder,
  PAYMENT_CONFIRM_TRANSACTION_TIMEOUT_MS,
  processRazorpayWebhook,
  verifyAndConfirmRazorpayPayment,
} from '../src/services/payment.service';
import {
  createRazorpayTestGateway,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
  type RazorpayGateway,
} from '../src/services/razorpay.client';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '22222222-2222-4222-8222-222222222222';
const PAYMENT_ID = '33333333-3333-4333-8333-333333333333';
const KEY_SECRET = 'test_rzp_key_secret_123456';
const WEBHOOK_SECRET = 'test_rzp_webhook_secret_123456';

function signCheckout(razorpayOrderId: string, razorpayPaymentId: string, secret = KEY_SECRET) {
  return createHmac('sha256', secret)
    .update(`${razorpayOrderId}|${razorpayPaymentId}`)
    .digest('hex');
}

function signWebhook(rawBody: Buffer | string, secret = WEBHOOK_SECRET) {
  return createHmac('sha256', secret).update(rawBody).digest('hex');
}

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

describe('razorpay client & signatures', () => {
  it('blocks live Razorpay keys in test-mode gateway', () => {
    expect(() =>
      createRazorpayTestGateway({ keyId: 'rzp_live_abc123', keySecret: KEY_SECRET })
    ).toThrow(/test-mode/i);
  });

  it('creates test-mode Razorpay order via Basic Auth fetch and validates response', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.method).toBe('POST');
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ amount: 11800, currency: 'INR', receipt: 'ORD-20261205-ABCD' });
      return new Response(
        JSON.stringify({
          id: 'order_test_123',
          amount: 11800,
          currency: 'INR',
          receipt: 'ORD-20261205-ABCD',
          status: 'created',
        }),
        { status: 200 }
      );
    });

    const gateway = createRazorpayTestGateway({
      keyId: 'rzp_test_abc123',
      keySecret: KEY_SECRET,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const order = await gateway.createOrder({
      amountPaise: 11800,
      currency: 'INR',
      receipt: 'ORD-20261205-ABCD',
    });
    expect(order.id).toBe('order_test_123');
    expect(order.amount).toBe(11800);
  });

  it('verifies payment and webhook HMAC-SHA256 signatures in constant time', () => {
    const sig = signCheckout('order_1', 'pay_1');
    expect(
      verifyRazorpayPaymentSignature({
        razorpayOrderId: 'order_1',
        razorpayPaymentId: 'pay_1',
        razorpaySignature: sig,
        keySecret: KEY_SECRET,
      })
    ).toBe(true);
    expect(
      verifyRazorpayPaymentSignature({
        razorpayOrderId: 'order_1',
        razorpayPaymentId: 'pay_tampered',
        razorpaySignature: sig,
        keySecret: KEY_SECRET,
      })
    ).toBe(false);
    expect(
      verifyRazorpayPaymentSignature({
        razorpayOrderId: 'order_1',
        razorpayPaymentId: 'pay_1',
        razorpaySignature: 'not-hex',
        keySecret: KEY_SECRET,
      })
    ).toBe(false);

    const rawBody = Buffer.from(JSON.stringify({ event: 'payment.captured' }), 'utf8');
    const webhookSig = signWebhook(rawBody);
    expect(
      verifyRazorpayWebhookSignature({
        rawBody,
        signature: webhookSig,
        webhookSecret: WEBHOOK_SECRET,
      })
    ).toBe(true);
    expect(
      verifyRazorpayWebhookSignature({
        rawBody: Buffer.from(JSON.stringify({ event: 'payment.failed' }), 'utf8'),
        signature: webhookSig,
        webhookSecret: WEBHOOK_SECRET,
      })
    ).toBe(false);
  });
});

describe('payment service unit tests', () => {
  it('replays existing PENDING providerOrderId without invoking Razorpay gateway', async () => {
    const createOrderSpy = vi.fn();
    const gateway: RazorpayGateway = {
      keyId: 'rzp_test_123',
      createOrder: createOrderSpy,
    };

    const { runner } = makeRunner([
      { match: (sql) => sql.includes('SELECT NOW()'), respond: () => [{ now: new Date() }] },
      {
        match: (sql) => sql.includes('FROM "Order"') && sql.includes('FOR UPDATE'),
        respond: () => [
          {
            id: ORDER_ID,
            userId: USER_ID,
            orderNumber: 'ORD-1',
            status: 'PENDING_PAYMENT',
            grandTotal: '118.00',
            currency: 'INR',
            expiresAt: new Date(Date.now() + 300_000),
          },
        ],
      },
      {
        match: (sql) => sql.includes('settlementRole') && sql.includes("'PRIMARY'"),
        respond: () => [],
      },
      {
        match: (sql) => sql.includes('FROM "Payment"') && sql.includes('FOR UPDATE'),
        respond: () => [
          {
            id: PAYMENT_ID,
            orderId: ORDER_ID,
            provider: 'RAZORPAY',
            providerOrderId: 'order_rzp_existing',
            providerPaymentId: null,
            amount: '118.00',
            currency: 'INR',
            status: 'PENDING',
            settlementRole: 'UNASSIGNED',
          },
        ],
      },
    ]);

    const res = await createRazorpayPaymentOrder(
      { actorUserId: USER_ID, orderId: ORDER_ID, gateway },
      { client: runner }
    );
    expect(res.replayed).toBe(true);
    expect(res.providerOrderId).toBe('order_rzp_existing');
    expect(createOrderSpy).not.toHaveBeenCalled();
  });

  it('rejects verifyAndConfirmRazorpayPayment on invalid signature before touching DB', async () => {
    const { runner, calls } = makeRunner([]);

    await expectAppError(
      verifyAndConfirmRazorpayPayment(
        {
          actorUserId: USER_ID,
          orderId: ORDER_ID,
          paymentId: PAYMENT_ID,
          razorpayOrderId: 'order_rzp_1',
          razorpayPaymentId: 'pay_rzp_1',
          razorpaySignature: '0'.repeat(64),
          keySecret: KEY_SECRET,
        },
        { client: runner }
      ),
      400,
      'INVALID_PAYMENT_SIGNATURE'
    );
    expect(calls).toHaveLength(0);
  });

  it('rejects payment verification when Payment amount differs from Order grandTotal', async () => {
    const sig = signCheckout('order_rzp_1', 'pay_rzp_1');
    const { runner } = makeRunner([
      { match: (sql) => sql.includes('SELECT NOW()'), respond: () => [{ now: new Date() }] },
      {
        match: (sql) => sql.includes('FROM "Order"') && sql.includes('FOR UPDATE'),
        respond: () => [
          {
            id: ORDER_ID,
            userId: USER_ID,
            orderNumber: 'ORD-1',
            status: 'PENDING_PAYMENT',
            grandTotal: '118.00',
            currency: 'INR',
            expiresAt: new Date(Date.now() + 300_000),
          },
        ],
      },
      {
        match: (sql) => sql.includes('FROM "Payment"') && sql.includes('FOR UPDATE'),
        respond: () => [
          {
            id: PAYMENT_ID,
            orderId: ORDER_ID,
            provider: 'RAZORPAY',
            providerOrderId: 'order_rzp_1',
            providerPaymentId: null,
            amount: '100.00',
            currency: 'INR',
            status: 'PENDING',
            settlementRole: 'UNASSIGNED',
          },
        ],
      },
    ]);

    await expectAppError(
      verifyAndConfirmRazorpayPayment(
        {
          actorUserId: USER_ID,
          orderId: ORDER_ID,
          paymentId: PAYMENT_ID,
          razorpayOrderId: 'order_rzp_1',
          razorpayPaymentId: 'pay_rzp_1',
          razorpaySignature: sig,
          keySecret: KEY_SECRET,
        },
        { client: runner }
      ),
      409,
      'PAYMENT_AMOUNT_MISMATCH'
    );
  });

  it('rejects invalid webhook signatures with 401 and deduplicates already-processed webhook events', async () => {
    const { runner: unusedRunner, calls } = makeRunner([]);
    const rawBody = Buffer.from(
      JSON.stringify({
        event: 'payment.captured',
        payload: {
          payment: {
            entity: {
              id: 'pay_rzp_1',
              order_id: 'order_rzp_1',
              amount: 11800,
              currency: 'INR',
              status: 'captured',
            },
          },
        },
      }),
      'utf8'
    );

    await expectAppError(
      processRazorpayWebhook(
        {
          rawBody,
          signature: 'f'.repeat(64),
          eventIdHeader: 'evt_1',
          webhookSecret: WEBHOOK_SECRET,
        },
        { client: unusedRunner }
      ),
      401,
      'INVALID_WEBHOOK_SIGNATURE'
    );
    expect(calls).toHaveLength(0);

    const validSig = signWebhook(rawBody);
    const { runner: dedupeRunner, txOptionsHistory } = makeRunner([
      { match: (sql) => sql.includes('SELECT NOW()'), respond: () => [{ now: new Date() }] },
      { match: (sql) => sql.includes('INSERT INTO "PaymentWebhookEvent"'), respond: () => [] },
      {
        match: (sql) => sql.includes('FROM "PaymentWebhookEvent"') && sql.includes('FOR UPDATE'),
        respond: () => [{ id: 'evt_uuid', processedAt: new Date(), failedAt: null }],
      },
    ]);

    const res = await processRazorpayWebhook(
      {
        rawBody,
        signature: validSig,
        eventIdHeader: 'evt_1',
        webhookSecret: WEBHOOK_SECRET,
      },
      { client: dedupeRunner }
    );
    expect(res).toEqual({
      received: true,
      deduplicated: true,
      eventType: 'payment.captured',
      outcome: 'IGNORED',
    });
    expect(txOptionsHistory[0]?.timeout).toBe(PAYMENT_CONFIRM_TRANSACTION_TIMEOUT_MS);
    expect(PAYMENT_CONFIRM_TRANSACTION_TIMEOUT_MS).toBe(45_000);
  });
});
