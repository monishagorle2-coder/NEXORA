import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '../middleware/errorHandler';

export interface CreateRazorpayOrderInput {
  amountPaise: number;
  currency: string;
  receipt: string;
  notes?: Record<string, string>;
}

export interface RazorpayOrderResponse {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
}

export interface RazorpayGateway {
  keyId: string;
  createOrder(input: CreateRazorpayOrderInput): Promise<RazorpayOrderResponse>;
}

function safeHexEqual(expectedHex: string, providedHex: string): boolean {
  const normalizedProvided = providedHex.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedProvided)) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const providedBuf = Buffer.from(normalizedProvided, 'hex');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Verifies Razorpay Checkout callback signature:
 * `HMAC-SHA256(key = RAZORPAY_KEY_SECRET, payload = "${razorpayOrderId}|${razorpayPaymentId}")`.
 */
export function verifyRazorpayPaymentSignature(input: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  keySecret: string;
}): boolean {
  if (!input.keySecret) {
    return false;
  }
  const payload = `${input.razorpayOrderId}|${input.razorpayPaymentId}`;
  const expected = createHmac('sha256', input.keySecret).update(payload).digest('hex');
  return safeHexEqual(expected, input.razorpaySignature);
}

/**
 * Verifies Razorpay webhook `X-Razorpay-Signature` header over the exact raw request body bytes.
 */
export function verifyRazorpayWebhookSignature(input: {
  rawBody: Buffer | string;
  signature: string;
  webhookSecret: string;
}): boolean {
  if (!input.webhookSecret || !input.signature) {
    return false;
  }
  const expected = createHmac('sha256', input.webhookSecret).update(input.rawBody).digest('hex');
  return safeHexEqual(expected, input.signature);
}

export interface CreateRazorpayGatewayOptions {
  keyId: string;
  keySecret: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

/**
 * Creates a strict test-mode Razorpay Orders HTTP client using Node's native `fetch`.
 */
export function createRazorpayTestGateway(options: CreateRazorpayGatewayOptions): RazorpayGateway {
  if (!options.keyId || !options.keySecret) {
    throw new AppError(500, 'RAZORPAY_NOT_CONFIGURED', 'Razorpay credentials are missing');
  }
  if (options.keyId.startsWith('rzp_live_')) {
    throw new AppError(
      400,
      'RAZORPAY_TEST_MODE_REQUIRED',
      'Live Razorpay keys are blocked; configure test-mode credentials'
    );
  }

  const baseUrl = (options.baseUrl ?? 'https://api.razorpay.com/v1').replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? fetch;
  const authToken = Buffer.from(`${options.keyId}:${options.keySecret}`).toString('base64');

  return {
    keyId: options.keyId,
    async createOrder(input: CreateRazorpayOrderInput): Promise<RazorpayOrderResponse> {
      const response = await fetchFn(`${baseUrl}/orders`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: input.amountPaise,
          currency: input.currency,
          receipt: input.receipt,
          notes: input.notes ?? {},
        }),
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) {
        throw new AppError(
          502,
          'PAYMENT_GATEWAY_ERROR',
          `Payment provider returned status ${response.status}`
        );
      }

      const data = (await response.json()) as Partial<RazorpayOrderResponse>;
      if (
        typeof data.id !== 'string' ||
        typeof data.amount !== 'number' ||
        typeof data.currency !== 'string'
      ) {
        throw new AppError(
          502,
          'PAYMENT_GATEWAY_ERROR',
          'Payment provider returned malformed order payload'
        );
      }

      return {
        id: data.id,
        amount: data.amount,
        currency: data.currency,
        receipt: typeof data.receipt === 'string' ? data.receipt : input.receipt,
        status: typeof data.status === 'string' ? data.status : 'created',
      };
    },
  };
}
