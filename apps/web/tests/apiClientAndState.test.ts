import { describe, expect, it, vi } from 'vitest';
import { ApiClientError, createApiClient } from '../src/lib/api-client';
import { formatCurrency, sanitizeRedirectPath } from '../src/lib/format';
import { describeOrderState } from '../src/lib/order-display';

describe('NEXORA API client', () => {
  it('sends credentials: include on auth/cart requests and parses data envelopes', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.credentials).toBe('include');
      return new Response(
        JSON.stringify({
          data: {
            user: {
              id: 'u1',
              name: 'Ada',
              email: 'ada@example.com',
              role: 'CUSTOMER',
              status: 'ACTIVE',
              emailVerifiedAt: null,
              createdAt: '2026-12-07T00:00:00.000Z',
              updatedAt: '2026-12-07T00:00:00.000Z',
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const client = createApiClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    const res = await client.auth.me();
    expect(res.user.email).toBe('ada@example.com');
    expect(fetchMock).toHaveBeenCalledWith('/api/v1/auth/me', expect.objectContaining({
      method: 'GET',
      credentials: 'include',
    }));
  });

  it('throws structured ApiClientError on backend error responses', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          error: {
            code: 'INVALID_CREDENTIALS',
            message: 'Invalid email or password',
          },
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    );

    const client = createApiClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(
      client.auth.login({ email: 'ada@example.com', password: 'wrong' })
    ).rejects.toMatchObject({
      name: 'ApiClientError',
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password',
    });
  });

  it('builds catalog query parameters cleanly and attaches Idempotency-Key header on checkout', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.startsWith('/api/v1/products')) {
        return new Response(
          JSON.stringify({
            data: { items: [], pagination: { page: 2, limit: 8, total: 0, totalPages: 0 } },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({ data: { id: 'ord-1', status: 'PENDING_PAYMENT' } }),
        { status: 201, headers: { 'Content-Type': 'application/json' } }
      );
    });

    const client = createApiClient({ fetchImpl: fetchMock as unknown as typeof fetch });

    await client.catalog.listProducts({
      q: 'k1',
      category: 'mechanical-keyboards',
      sort: 'price_asc',
      page: 2,
      limit: 8,
    });
    expect(calls[0]?.url).toBe(
      '/api/v1/products?q=k1&category=mechanical-keyboards&sort=price_asc&page=2&limit=8'
    );

    await client.orders.checkout({ addressId: 'addr-1', idempotencyKey: 'chk-key-123' });
    const headers = calls[1]?.init?.headers as Headers;
    expect(headers.get('Idempotency-Key')).toBe('chk-key-123');
    expect(calls[1]?.init?.credentials).toBe('include');
  });

  it('supports cart add/update/remove and Razorpay verification calls', async () => {
    const urls: string[] = [];
    const methods: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      methods.push(init?.method ?? 'GET');
      return new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const client = createApiClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    await client.cart.addItem('var-1', 2);
    await client.cart.updateItemQuantity('ci-1', 3);
    await client.cart.removeItem('ci-1');
    await client.payments.createRazorpayOrder('ord-1');
    await client.payments.verifyRazorpayPayment({
      orderId: 'ord-1',
      paymentId: 'pay-1',
      razorpayOrderId: 'order_rzp',
      razorpayPaymentId: 'pay_rzp',
      razorpaySignature: 'sig',
    });

    expect(urls).toEqual([
      '/api/v1/cart/items',
      '/api/v1/cart/items/ci-1',
      '/api/v1/cart/items/ci-1',
      '/api/v1/payments/razorpay/order',
      '/api/v1/payments/razorpay/verify',
    ]);
    expect(methods).toEqual(['POST', 'PATCH', 'DELETE', 'POST', 'POST']);
  });
});

describe('formatters, redirect safety, and order state rules', () => {
  it('sanitizes redirect destinations to same-origin paths only', () => {
    expect(sanitizeRedirectPath('/products/nexora-k1')).toBe('/products/nexora-k1');
    expect(sanitizeRedirectPath('https://evil.example/phish')).toBe('/');
    expect(sanitizeRedirectPath('//evil.example')).toBe('/');
    expect(sanitizeRedirectPath(null)).toBe('/');
  });

  it('formats INR amounts and derives order payment & action eligibility strictly', () => {
    expect(formatCurrency('8499.00')).toContain('8,499.00');

    const now = Date.parse('2026-12-07T10:00:00.000Z');
    const pendingActive = describeOrderState(
      {
        status: 'PENDING_PAYMENT',
        cancellationReason: null,
        expiresAt: '2026-12-07T10:15:00.000Z',
      },
      now
    );
    expect(pendingActive).toMatchObject({
      label: 'Awaiting payment',
      canRetryPayment: true,
      canCancel: true,
    });

    const pendingExpired = describeOrderState(
      {
        status: 'PENDING_PAYMENT',
        cancellationReason: null,
        expiresAt: '2026-12-07T09:59:00.000Z',
      },
      now
    );
    expect(pendingExpired).toMatchObject({
      label: 'Payment window expired',
      canRetryPayment: false,
      canCancel: true,
    });

    const confirmed = describeOrderState(
      {
        status: 'CONFIRMED',
        cancellationReason: null,
        expiresAt: '2026-12-07T10:15:00.000Z',
      },
      now
    );
    expect(confirmed).toMatchObject({
      label: 'Payment verified',
      canRetryPayment: false,
      canCancel: false,
    });

    const failed = describeOrderState(
      {
        status: 'CANCELLED',
        cancellationReason: 'PAYMENT_FAILED',
        expiresAt: null,
      },
      now
    );
    expect(failed).toMatchObject({
      label: 'Payment failed',
      canRetryPayment: false,
      canCancel: false,
    });
  });

  it('exports ApiClientError cleanly', () => {
    const err = new ApiClientError(422, 'EMPTY_CART', 'Cart is empty');
    expect(err.statusCode).toBe(422);
    expect(err.code).toBe('EMPTY_CART');
  });
});
