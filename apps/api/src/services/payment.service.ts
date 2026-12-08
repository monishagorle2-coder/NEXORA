import { createHash, randomUUID } from 'node:crypto';
import {
  runInTransaction,
  type RunInTransactionOptions,
  type TransactionClient,
} from '@nexora/db';
import { z } from 'zod';
import { AppError } from '../middleware/errorHandler';
import { decimalToMinorUnits, minorUnitsToDecimalString } from '../utils/money';
import { cancelPendingOrderInTx } from './checkout.service';
import { rethrowMappedDbError } from './dbErrors';
import {
  confirmOrderReservationsInTx,
  type ConfirmOrderReservationsResult,
} from './inventoryConfirmation.service';
import {
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
  type RazorpayGateway,
} from './razorpay.client';

const createPaymentInputSchema = z.object({
  actorUserId: z.string().uuid(),
  orderId: z.string().uuid(),
});

const verifyPaymentInputSchema = z.object({
  actorUserId: z.string().uuid(),
  orderId: z.string().uuid(),
  paymentId: z.string().uuid(),
  razorpayOrderId: z.string().trim().min(1).max(120),
  razorpayPaymentId: z.string().trim().min(1).max(120),
  razorpaySignature: z.string().trim().min(1).max(256),
});

const webhookPayloadSchema = z.object({
  event: z.string().trim().min(1).max(120),
  payload: z.object({
    payment: z.object({
      entity: z.object({
        id: z.string().trim().min(1).max(120),
        order_id: z.string().trim().min(1).max(120),
        amount: z.number().int().positive(),
        currency: z.string().trim().length(3),
        status: z.string().trim().min(1).max(60),
        error_code: z.string().max(100).nullable().optional(),
        error_description: z.string().max(500).nullable().optional(),
      }),
    }),
  }),
});

export const PAYMENT_CONFIRM_TRANSACTION_TIMEOUT_MS = 45_000;

export interface CreateRazorpayPaymentOrderResult {
  paymentId: string;
  orderId: string;
  provider: 'RAZORPAY';
  providerOrderId: string;
  amount: string;
  amountPaise: number;
  currency: string;
  keyId: string;
  replayed: boolean;
}

export interface VerifyRazorpayPaymentResult {
  paymentId: string;
  status: 'SUCCEEDED';
  settlementRole: 'PRIMARY';
  confirmation: ConfirmOrderReservationsResult;
}

export interface ProcessWebhookResult {
  received: boolean;
  deduplicated: boolean;
  eventType: string;
  outcome: 'CONFIRMED' | 'FAILED_RELEASED' | 'RECORDED_LATE_CAPTURE' | 'IGNORED' | 'FAILED_VALIDATION';
}

interface OrderLockRow {
  id: string;
  userId: string;
  orderNumber: string;
  status: string;
  grandTotal: string;
  currency: string;
  expiresAt: Date | string | null;
}

interface PaymentLockRow {
  id: string;
  orderId: string;
  provider: string;
  providerOrderId: string | null;
  providerPaymentId: string | null;
  amount: string;
  currency: string;
  status: string;
  settlementRole: string;
  hasOtherPrimary?: boolean;
}

async function getTxNow(tx: TransactionClient): Promise<Date> {
  const rows = await tx.$queryRawUnsafe<Array<{ now: Date | string }>>(`SELECT NOW() AS "now"`);
  const val = rows[0]?.now;
  if (!val) {
    throw new AppError(500, 'TIMESTAMP_UNAVAILABLE', 'Failed to obtain transaction timestamp');
  }
  return val instanceof Date ? val : new Date(val);
}

/**
 * Creates (or replays existing open) Razorpay test-mode payment order for a `PENDING_PAYMENT` order.
 * Never executes external Razorpay HTTP requests inside retryable `runInTransaction()` callbacks.
 */
export async function createRazorpayPaymentOrder(
  input: {
    actorUserId: string;
    orderId: string;
    gateway: RazorpayGateway;
  },
  txOptions?: RunInTransactionOptions
): Promise<CreateRazorpayPaymentOrderResult> {
  const parsed = createPaymentInputSchema.safeParse({
    actorUserId: input.actorUserId,
    orderId: input.orderId,
  });
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_PAYMENT_INPUT', 'Valid orderId is required');
  }

  const { actorUserId, orderId } = parsed.data;

  try {
    // Phase A: Lock Order, check ownership & existing open payment, and reserve DB slot.
    const phaseA = await runInTransaction(async (tx) => {
      const txNow = await getTxNow(tx);

      const orderRows = await tx.$queryRawUnsafe<OrderLockRow[]>(
        `SELECT "id"::text AS "id", "userId"::text AS "userId", "orderNumber",
                "status"::text AS "status", "grandTotal"::text AS "grandTotal",
                "currency", "expiresAt"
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
        throw new AppError(403, 'FORBIDDEN', 'Order does not belong to user');
      }
      if (order.status !== 'PENDING_PAYMENT') {
        throw new AppError(409, 'INVALID_ORDER_STATUS', 'Order is not awaiting payment');
      }
      if (!order.expiresAt) {
        throw new AppError(409, 'ORDER_MISSING_EXPIRY', 'Pending order is missing expiration timestamp');
      }
      const orderExpiresAt =
        order.expiresAt instanceof Date ? order.expiresAt : new Date(order.expiresAt);
      if (orderExpiresAt.getTime() <= txNow.getTime()) {
        throw new AppError(409, 'ORDER_EXPIRED', 'Order payment window has expired');
      }

      const existingPrimary = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `SELECT "id"::text AS "id"
         FROM "Payment"
         WHERE "orderId" = $1::uuid
           AND "settlementRole" = 'PRIMARY'::"PaymentSettlementRole"
         FOR SHARE`,
        order.id
      );
      if (existingPrimary.length > 0) {
        throw new AppError(409, 'PAYMENT_ALREADY_SETTLED', 'Order already has a primary settled payment');
      }

      const openPayments = await tx.$queryRawUnsafe<PaymentLockRow[]>(
        `SELECT "id"::text AS "id", "orderId"::text AS "orderId", "provider"::text AS "provider",
                "providerOrderId", "providerPaymentId", "amount"::text AS "amount",
                "currency", "status"::text AS "status", "settlementRole"::text AS "settlementRole"
         FROM "Payment"
         WHERE "orderId" = $1::uuid
           AND "status" IN ('CREATED'::"PaymentStatus", 'PENDING'::"PaymentStatus")
         FOR UPDATE`,
        order.id
      );
      const existingOpen = openPayments[0];
      const orderAmountMinor = decimalToMinorUnits(order.grandTotal);

      if (existingOpen) {
        if (existingOpen.providerOrderId) {
          return {
            kind: 'replay' as const,
            result: {
              paymentId: existingOpen.id,
              orderId: order.id,
              provider: 'RAZORPAY' as const,
              providerOrderId: existingOpen.providerOrderId,
              amount: minorUnitsToDecimalString(decimalToMinorUnits(existingOpen.amount)),
              amountPaise: decimalToMinorUnits(existingOpen.amount),
              currency: existingOpen.currency,
              keyId: input.gateway.keyId,
              replayed: true,
            },
          };
        }
        throw new AppError(
          409,
          'PAYMENT_CREATION_IN_PROGRESS',
          'Payment order creation is already in progress for this order'
        );
      }

      const paymentId = randomUUID();
      const amountDecimal = minorUnitsToDecimalString(orderAmountMinor);

      await tx.$executeRawUnsafe(
        `INSERT INTO "Payment" (
           "id", "orderId", "provider", "amount", "refundedAmount", "currency",
           "status", "settlementRole", "createdAt", "updatedAt"
         ) VALUES (
           $1::uuid, $2::uuid, 'RAZORPAY'::"PaymentProvider", $3::numeric(12,2), 0, $4,
           'CREATED'::"PaymentStatus", 'UNASSIGNED'::"PaymentSettlementRole", $5::timestamptz, $5::timestamptz
         )`,
        paymentId,
        order.id,
        amountDecimal,
        order.currency,
        txNow
      );

      return {
        kind: 'created' as const,
        paymentId,
        orderId: order.id,
        orderNumber: order.orderNumber,
        amountDecimal,
        amountPaise: orderAmountMinor,
        currency: order.currency,
      };
    }, txOptions);

    if (phaseA.kind === 'replay') {
      return phaseA.result;
    }

    // Phase B: Call Razorpay API strictly OUTSIDE DB transaction so retries stay pure.
    let gatewayOrder;
    try {
      gatewayOrder = await input.gateway.createOrder({
        amountPaise: phaseA.amountPaise,
        currency: phaseA.currency,
        receipt: phaseA.orderNumber,
        notes: {
          orderId: phaseA.orderId,
          paymentId: phaseA.paymentId,
        },
      });
    } catch (gatewayError) {
      await runInTransaction(async (tx) => {
        const txNow = await getTxNow(tx);
        await tx.$executeRawUnsafe(
          `UPDATE "Payment"
           SET "status" = 'FAILED'::"PaymentStatus",
               "failureCode" = 'GATEWAY_ORDER_CREATE_FAILED',
               "failureReason" = 'Failed to initialize provider order',
               "updatedAt" = $2::timestamptz
           WHERE "id" = $1::uuid
             AND "status" = 'CREATED'::"PaymentStatus"`,
          phaseA.paymentId,
          txNow
        );
      }, txOptions);
      throw gatewayError;
    }

    if (
      gatewayOrder.amount !== phaseA.amountPaise ||
      gatewayOrder.currency !== phaseA.currency
    ) {
      await runInTransaction(async (tx) => {
        const txNow = await getTxNow(tx);
        await tx.$executeRawUnsafe(
          `UPDATE "Payment"
           SET "status" = 'FAILED'::"PaymentStatus",
               "failureCode" = 'GATEWAY_AMOUNT_MISMATCH',
               "failureReason" = 'Provider order amount or currency mismatch',
               "updatedAt" = $2::timestamptz
           WHERE "id" = $1::uuid
             AND "status" = 'CREATED'::"PaymentStatus"`,
          phaseA.paymentId,
          txNow
        );
      }, txOptions);
      throw new AppError(
        502,
        'PAYMENT_GATEWAY_ERROR',
        'Provider returned mismatched amount or currency'
      );
    }

    // Phase C: Bind providerOrderId and advance Payment CREATED -> PENDING if order still awaiting payment.
    await runInTransaction(async (tx) => {
      const txNow = await getTxNow(tx);
      const lockedOrders = await tx.$queryRawUnsafe<Array<{ id: string; status: string }>>(
        `SELECT "id"::text AS "id", "status"::text AS "status" FROM "Order" WHERE "id" = $1::uuid FOR UPDATE`,
        phaseA.orderId
      );
      if (lockedOrders[0]?.status !== 'PENDING_PAYMENT') {
        await tx.$executeRawUnsafe(
          `UPDATE "Payment"
           SET "status" = 'FAILED'::"PaymentStatus",
               "failureCode" = 'ORDER_NO_LONGER_PENDING',
               "failureReason" = 'Order transitioned out of PENDING_PAYMENT during payment initialization',
               "updatedAt" = $2::timestamptz
           WHERE "id" = $1::uuid
             AND "status" = 'CREATED'::"PaymentStatus"`,
          phaseA.paymentId,
          txNow
        );
        throw new AppError(409, 'INVALID_ORDER_STATUS', 'Order is no longer awaiting payment');
      }
      const updated = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `UPDATE "Payment"
         SET "providerOrderId" = $2,
             "status" = 'PENDING'::"PaymentStatus",
             "updatedAt" = $3::timestamptz
         WHERE "id" = $1::uuid
           AND "status" = 'CREATED'::"PaymentStatus"
         RETURNING "id"::text AS "id"`,
        phaseA.paymentId,
        gatewayOrder.id,
        txNow
      );
      if (updated.length !== 1) {
        throw new AppError(409, 'PAYMENT_STATE_CONFLICT', 'Payment record state changed concurrently');
      }
    }, txOptions);

    return {
      paymentId: phaseA.paymentId,
      orderId: phaseA.orderId,
      provider: 'RAZORPAY',
      providerOrderId: gatewayOrder.id,
      amount: phaseA.amountDecimal,
      amountPaise: phaseA.amountPaise,
      currency: phaseA.currency,
      keyId: input.gateway.keyId,
      replayed: false,
    };
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

/**
 * Verifies a client-submitted Razorpay payment signature in constant time, verifies persisted
 * amount/currency parity against Order, promotes Payment to PRIMARY/SUCCEEDED, and atomically
 * confirms reservations via M3.1B inside the same DB transaction.
 */
export async function verifyAndConfirmRazorpayPayment(
  input: {
    actorUserId: string;
    orderId: string;
    paymentId: string;
    razorpayOrderId: string;
    razorpayPaymentId: string;
    razorpaySignature: string;
    keySecret: string;
  },
  txOptions?: RunInTransactionOptions
): Promise<VerifyRazorpayPaymentResult> {
  const parsed = verifyPaymentInputSchema.safeParse({
    actorUserId: input.actorUserId,
    orderId: input.orderId,
    paymentId: input.paymentId,
    razorpayOrderId: input.razorpayOrderId,
    razorpayPaymentId: input.razorpayPaymentId,
    razorpaySignature: input.razorpaySignature,
  });
  if (!parsed.success) {
    throw new AppError(400, 'INVALID_PAYMENT_INPUT', 'Invalid payment verification payload');
  }

  const validSig = verifyRazorpayPaymentSignature({
    razorpayOrderId: parsed.data.razorpayOrderId,
    razorpayPaymentId: parsed.data.razorpayPaymentId,
    razorpaySignature: parsed.data.razorpaySignature,
    keySecret: input.keySecret,
  });
  if (!validSig) {
    throw new AppError(400, 'INVALID_PAYMENT_SIGNATURE', 'Razorpay payment signature verification failed');
  }

  const { actorUserId, orderId, paymentId, razorpayOrderId, razorpayPaymentId } = parsed.data;

  try {
    return await runInTransaction(async (tx) => {
      const txNow = await getTxNow(tx);

      // Lock Order (FOR UPDATE) BEFORE Payment (FOR UPDATE) per canonical lock order.
      const orderRows = await tx.$queryRawUnsafe<OrderLockRow[]>(
        `SELECT "id"::text AS "id", "userId"::text AS "userId", "orderNumber",
                "status"::text AS "status", "grandTotal"::text AS "grandTotal",
                "currency", "expiresAt"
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
        throw new AppError(403, 'FORBIDDEN', 'Order does not belong to user');
      }

      const paymentRows = await tx.$queryRawUnsafe<PaymentLockRow[]>(
        `SELECT "id"::text AS "id", "orderId"::text AS "orderId", "provider"::text AS "provider",
                "providerOrderId", "providerPaymentId", "amount"::text AS "amount",
                "currency", "status"::text AS "status", "settlementRole"::text AS "settlementRole",
                EXISTS (
                  SELECT 1
                  FROM "Payment" p2
                  WHERE p2."orderId" = "Payment"."orderId"
                    AND p2."settlementRole" = 'PRIMARY'::"PaymentSettlementRole"
                    AND p2."id" <> "Payment"."id"
                ) AS "hasOtherPrimary"
         FROM "Payment"
         WHERE "id" = $1::uuid
         FOR UPDATE`,
        paymentId
      );
      const payment = paymentRows[0];
      if (!payment) {
        throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record was not found');
      }
      if (payment.orderId !== order.id) {
        throw new AppError(409, 'PAYMENT_ORDER_MISMATCH', 'Payment does not belong to requested order');
      }
      if (payment.providerOrderId !== razorpayOrderId) {
        throw new AppError(409, 'PROVIDER_ORDER_MISMATCH', 'Provider order ID does not match payment');
      }
      if (payment.providerPaymentId && payment.providerPaymentId !== razorpayPaymentId) {
        throw new AppError(409, 'PROVIDER_PAYMENT_MISMATCH', 'Payment already bound to a different provider payment');
      }

      // Mandatory invariant: persisted Payment amount & currency MUST equal Order grandTotal & currency.
      if (decimalToMinorUnits(payment.amount) !== decimalToMinorUnits(order.grandTotal)) {
        throw new AppError(409, 'PAYMENT_AMOUNT_MISMATCH', 'Payment amount does not match order grandTotal');
      }
      if (payment.currency !== order.currency) {
        throw new AppError(409, 'PAYMENT_CURRENCY_MISMATCH', 'Payment currency does not match order currency');
      }

      if (order.status === 'PENDING_PAYMENT') {
        if (payment.status !== 'CREATED' && payment.status !== 'PENDING' && payment.status !== 'SUCCEEDED') {
          throw new AppError(409, 'PAYMENT_NOT_CONFIRMABLE', 'Payment status cannot settle this order');
        }

        if (payment.hasOtherPrimary) {
          throw new AppError(409, 'PRIMARY_PAYMENT_EXISTS', 'Another primary payment already settled this order');
        }

        await tx.$executeRawUnsafe(
          `UPDATE "Payment"
           SET "providerPaymentId" = $2,
               "status" = 'SUCCEEDED'::"PaymentStatus",
               "settlementRole" = 'PRIMARY'::"PaymentSettlementRole",
               "updatedAt" = $3::timestamptz
           WHERE "id" = $1::uuid`,
          payment.id,
          razorpayPaymentId,
          txNow
        );
      }

      const confirmation = await confirmOrderReservationsInTx(tx, {
        orderId: order.id,
        paymentId: payment.id,
        actorUserId: order.userId,
        now: txNow,
      });

      return {
        paymentId: payment.id,
        status: 'SUCCEEDED',
        settlementRole: 'PRIMARY',
        confirmation,
      };
    }, { timeout: PAYMENT_CONFIRM_TRANSACTION_TIMEOUT_MS, ...txOptions });
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}

/**
 * Verifies Razorpay webhook authenticity via `X-Razorpay-Signature`, deduplicates delivery via
 * `PaymentWebhookEvent`, validates server amount/currency parity, and confirms or releases inventory.
 */
export async function processRazorpayWebhook(
  input: {
    rawBody: Buffer;
    signature: string;
    eventIdHeader?: string;
    webhookSecret: string;
  },
  txOptions?: RunInTransactionOptions
): Promise<ProcessWebhookResult> {
  const validSig = verifyRazorpayWebhookSignature({
    rawBody: input.rawBody,
    signature: input.signature,
    webhookSecret: input.webhookSecret,
  });
  if (!validSig) {
    throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Webhook signature verification failed');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(input.rawBody.toString('utf8'));
  } catch {
    throw new AppError(400, 'INVALID_WEBHOOK_PAYLOAD', 'Malformed JSON webhook body');
  }

  const parsedPayload = webhookPayloadSchema.safeParse(parsedJson);
  if (!parsedPayload.success) {
    throw new AppError(400, 'INVALID_WEBHOOK_PAYLOAD', 'Unsupported or incomplete Razorpay webhook payload');
  }

  const { event, payload } = parsedPayload.data;
  const entity = payload.payment.entity;
  const providerEventId =
    input.eventIdHeader?.trim() ||
    createHash('sha256').update(input.rawBody).digest('hex');

  try {
    return await runInTransaction(async (tx) => {
      const txNow = await getTxNow(tx);

      // Step 1: Deduplicate via PaymentWebhookEvent unique (provider, providerEventId).
      const inserted = await tx.$queryRawUnsafe<Array<{ id: string }>>(
        `INSERT INTO "PaymentWebhookEvent" (
           "id", "provider", "providerEventId", "eventType", "payload",
           "attempts", "nextAttemptAt", "createdAt"
         ) VALUES (
           $1::uuid, 'RAZORPAY'::"PaymentProvider", $2, $3, $4::jsonb,
           1, $5::timestamptz, $5::timestamptz
         )
         ON CONFLICT ("provider", "providerEventId") DO NOTHING
         RETURNING "id"::text AS "id"`,
        randomUUID(),
        providerEventId,
        event,
        JSON.stringify(parsedJson),
        txNow
      );

      let webhookEventId: string;
      if (inserted.length === 1 && inserted[0]) {
        webhookEventId = inserted[0].id;
      } else {
        const existingRows = await tx.$queryRawUnsafe<
          Array<{ id: string; processedAt: Date | null; failedAt: Date | null }>
        >(
          `SELECT "id"::text AS "id", "processedAt", "failedAt"
           FROM "PaymentWebhookEvent"
           WHERE "provider" = 'RAZORPAY'::"PaymentProvider"
             AND "providerEventId" = $1
           FOR UPDATE`,
          providerEventId
        );
        const existing = existingRows[0];
        if (!existing) {
          throw new AppError(409, 'WEBHOOK_CONFLICT', 'Webhook event state changed concurrently');
        }
        if (existing.processedAt !== null || existing.failedAt !== null) {
          return {
            received: true,
            deduplicated: true,
            eventType: event,
            outcome: 'IGNORED' as const,
          };
        }
        webhookEventId = existing.id;
        await tx.$executeRawUnsafe(
          `UPDATE "PaymentWebhookEvent" SET "attempts" = "attempts" + 1 WHERE "id" = $1::uuid`,
          webhookEventId
        );
      }

      // Step 2: Unlocked Payment -> Order lookup, then canonical lock Order (FOR UPDATE) -> Payment (FOR UPDATE).
      const lookupRows = await tx.$queryRawUnsafe<Array<{ paymentId: string; orderId: string }>>(
        `SELECT "id"::text AS "paymentId", "orderId"::text AS "orderId"
         FROM "Payment"
         WHERE "providerOrderId" = $1
         LIMIT 1`,
        entity.order_id
      );
      const lookup = lookupRows[0];
      if (!lookup) {
        await tx.$executeRawUnsafe(
          `UPDATE "PaymentWebhookEvent"
           SET "failedAt" = $2::timestamptz, "lastError" = 'Payment record not found for providerOrderId'
           WHERE "id" = $1::uuid`,
          webhookEventId,
          txNow
        );
        return {
          received: true,
          deduplicated: false,
          eventType: event,
          outcome: 'FAILED_VALIDATION' as const,
        };
      }

      const orderRows = await tx.$queryRawUnsafe<OrderLockRow[]>(
        `SELECT "id"::text AS "id", "userId"::text AS "userId", "orderNumber",
                "status"::text AS "status", "grandTotal"::text AS "grandTotal",
                "currency", "expiresAt"
         FROM "Order"
         WHERE "id" = $1::uuid
         FOR UPDATE`,
        lookup.orderId
      );
      const order = orderRows[0]!;

      const paymentRows = await tx.$queryRawUnsafe<PaymentLockRow[]>(
        `SELECT "id"::text AS "id", "orderId"::text AS "orderId", "provider"::text AS "provider",
                "providerOrderId", "providerPaymentId", "amount"::text AS "amount",
                "currency", "status"::text AS "status", "settlementRole"::text AS "settlementRole",
                EXISTS (
                  SELECT 1
                  FROM "Payment" p2
                  WHERE p2."orderId" = "Payment"."orderId"
                    AND p2."settlementRole" = 'PRIMARY'::"PaymentSettlementRole"
                    AND p2."id" <> "Payment"."id"
                ) AS "hasOtherPrimary"
         FROM "Payment"
         WHERE "id" = $1::uuid
         FOR UPDATE`,
        lookup.paymentId
      );
      const payment = paymentRows[0]!;

      if (event === 'payment.captured' || event === 'order.paid') {
        const orderMinor = decimalToMinorUnits(order.grandTotal);
        const paymentMinor = decimalToMinorUnits(payment.amount);

        if (
          entity.amount !== orderMinor ||
          entity.amount !== paymentMinor ||
          entity.currency.toUpperCase() !== order.currency.toUpperCase() ||
          payment.currency.toUpperCase() !== order.currency.toUpperCase()
        ) {
          await tx.$executeRawUnsafe(
            `UPDATE "PaymentWebhookEvent"
             SET "paymentId" = $3::uuid,
                 "failedAt" = $2::timestamptz,
                 "lastError" = 'Captured amount or currency mismatch'
             WHERE "id" = $1::uuid`,
            webhookEventId,
            txNow,
            payment.id
          );
          return {
            received: true,
            deduplicated: false,
            eventType: event,
            outcome: 'FAILED_VALIDATION' as const,
          };
        }

        if (payment.hasOtherPrimary) {
          await tx.$executeRawUnsafe(
            `UPDATE "Payment"
             SET "providerPaymentId" = COALESCE("providerPaymentId", $2),
                 "status" = 'SUCCEEDED'::"PaymentStatus",
                 "settlementRole" = 'DUPLICATE_CAPTURE'::"PaymentSettlementRole",
                 "updatedAt" = $3::timestamptz
             WHERE "id" = $1::uuid`,
            payment.id,
            entity.id,
            txNow
          );
          await tx.$executeRawUnsafe(
            `UPDATE "PaymentWebhookEvent"
             SET "paymentId" = $3::uuid, "processedAt" = $2::timestamptz
             WHERE "id" = $1::uuid`,
            webhookEventId,
            txNow,
            payment.id
          );
          return {
            received: true,
            deduplicated: false,
            eventType: event,
            outcome: 'RECORDED_LATE_CAPTURE' as const,
          };
        }

        if (order.status === 'CANCELLED' || order.status === 'REFUNDED') {
          await tx.$executeRawUnsafe(
            `UPDATE "Payment"
             SET "providerPaymentId" = COALESCE("providerPaymentId", $2),
                 "status" = 'SUCCEEDED'::"PaymentStatus",
                 "settlementRole" = 'CANCELLED_ORDER_CAPTURE'::"PaymentSettlementRole",
                 "updatedAt" = $3::timestamptz
             WHERE "id" = $1::uuid`,
            payment.id,
            entity.id,
            txNow
          );
          await tx.$executeRawUnsafe(
            `UPDATE "PaymentWebhookEvent"
             SET "paymentId" = $3::uuid, "processedAt" = $2::timestamptz
             WHERE "id" = $1::uuid`,
            webhookEventId,
            txNow,
            payment.id
          );
          return {
            received: true,
            deduplicated: false,
            eventType: event,
            outcome: 'RECORDED_LATE_CAPTURE' as const,
          };
        }

        // Check whether pending order or its reservations are expired before promoting PRIMARY
        if (order.status === 'PENDING_PAYMENT') {
          const expiredResRows = await tx.$queryRawUnsafe<Array<{ id: string }>>(
            `SELECT r."id"::text AS "id"
             FROM "InventoryReservation" r
             JOIN "OrderItem" oi ON oi."id" = r."orderItemId"
             WHERE oi."orderId" = $1::uuid
               AND r."status" = 'ACTIVE'::"ReservationStatus"
               AND r."expiresAt" <= $2::timestamptz
             LIMIT 1`,
            order.id,
            txNow
          );
          if (expiredResRows.length > 0) {
            await cancelPendingOrderInTx(tx, {
              actorUserId: order.userId,
              orderId: order.id,
              reason: 'RESERVATION_EXPIRED',
              now: txNow,
            });
            await tx.$executeRawUnsafe(
              `UPDATE "Payment"
               SET "providerPaymentId" = COALESCE("providerPaymentId", $2),
                   "status" = 'SUCCEEDED'::"PaymentStatus",
                   "settlementRole" = 'CANCELLED_ORDER_CAPTURE'::"PaymentSettlementRole",
                   "updatedAt" = $3::timestamptz
               WHERE "id" = $1::uuid`,
              payment.id,
              entity.id,
              txNow
            );
            await tx.$executeRawUnsafe(
              `UPDATE "PaymentWebhookEvent"
               SET "paymentId" = $3::uuid, "processedAt" = $2::timestamptz
               WHERE "id" = $1::uuid`,
              webhookEventId,
              txNow,
              payment.id
            );
            return {
              received: true,
              deduplicated: false,
              eventType: event,
              outcome: 'RECORDED_LATE_CAPTURE' as const,
            };
          }

          await tx.$executeRawUnsafe(
            `UPDATE "Payment"
             SET "providerPaymentId" = COALESCE("providerPaymentId", $2),
                 "status" = 'SUCCEEDED'::"PaymentStatus",
                 "settlementRole" = 'PRIMARY'::"PaymentSettlementRole",
                 "updatedAt" = $3::timestamptz
             WHERE "id" = $1::uuid`,
            payment.id,
            entity.id,
            txNow
          );
        }

        await confirmOrderReservationsInTx(tx, {
          orderId: order.id,
          paymentId: payment.id,
          actorUserId: order.userId,
          now: txNow,
        });

        await tx.$executeRawUnsafe(
          `UPDATE "PaymentWebhookEvent"
           SET "paymentId" = $3::uuid, "processedAt" = $2::timestamptz
           WHERE "id" = $1::uuid`,
          webhookEventId,
          txNow,
          payment.id
        );
        return {
          received: true,
          deduplicated: false,
          eventType: event,
          outcome: 'CONFIRMED' as const,
        };
      }

      if (event === 'payment.failed') {
        if (payment.status === 'CREATED' || payment.status === 'PENDING') {
          await tx.$executeRawUnsafe(
            `UPDATE "Payment"
             SET "providerPaymentId" = COALESCE("providerPaymentId", $2),
                 "status" = 'FAILED'::"PaymentStatus",
                 "settlementRole" = 'UNASSIGNED'::"PaymentSettlementRole",
                 "failureCode" = COALESCE($3, 'PAYMENT_FAILED'),
                 "failureReason" = COALESCE($4, 'Payment failed at provider'),
                 "updatedAt" = $5::timestamptz
             WHERE "id" = $1::uuid`,
            payment.id,
            entity.id,
            entity.error_code ?? null,
            entity.error_description ?? null,
            txNow
          );
        }

        if (order.status === 'PENDING_PAYMENT') {
          await cancelPendingOrderInTx(tx, {
            actorUserId: order.userId,
            orderId: order.id,
            reason: 'PAYMENT_FAILED',
            now: txNow,
          });
        }

        await tx.$executeRawUnsafe(
          `UPDATE "PaymentWebhookEvent"
           SET "paymentId" = $3::uuid, "processedAt" = $2::timestamptz
           WHERE "id" = $1::uuid`,
          webhookEventId,
          txNow,
          payment.id
        );
        return {
          received: true,
          deduplicated: false,
          eventType: event,
          outcome: 'FAILED_RELEASED' as const,
        };
      }

      await tx.$executeRawUnsafe(
        `UPDATE "PaymentWebhookEvent"
         SET "paymentId" = $3::uuid, "processedAt" = $2::timestamptz
         WHERE "id" = $1::uuid`,
        webhookEventId,
        txNow,
        payment.id
      );
      return {
        received: true,
        deduplicated: false,
        eventType: event,
        outcome: 'IGNORED' as const,
      };
    }, { timeout: PAYMENT_CONFIRM_TRANSACTION_TIMEOUT_MS, ...txOptions });
  } catch (error) {
    return rethrowMappedDbError(error);
  }
}
