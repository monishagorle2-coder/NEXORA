import type {
  AddressView,
  AdminCategoryView,
  AdminOrderDetailView,
  AdminOrderListResult,
  AdminOrderStatusUpdateResult,
  AdminOrderTargetStatus,
  AdminProductCreatedView,
  AdminProductStatus,
  AdminProductStatusResult,
  AdminStockReceiptResult,
  ApiErrorPayload,
  ApiSuccessPayload,
  CartView,
  CatalogQueryParams,
  CreateAddressInput,
  CreateAdminCategoryInput,
  CreateAdminProductInput,
  CreateRazorpayPaymentOrderResult,
  OrderView,
  PublicCategoryView,
  PublicProductDetailView,
  PublicProductListResult,
  SafeUserView,
  VerifyRazorpayPaymentResult,
} from './api-types';

export class ApiClientError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.name = 'ApiClientError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

export interface ApiClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
}

export function createApiClient(options: ApiClientOptions = {}) {
  const baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '');
  const fetchFn = options.fetchImpl ?? fetch;

  async function request<T>(
    path: string,
    init: RequestInit & { json?: unknown } = {}
  ): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'application/json');

    let body = init.body;
    if (init.json !== undefined) {
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(init.json);
    }

    const response = await fetchFn(`${baseUrl}${path}`, {
      ...init,
      headers,
      body,
      credentials: 'include',
    });

    const contentType = response.headers.get('content-type') ?? '';
    let payload: unknown = null;
    if (contentType.includes('application/json')) {
      payload = await response.json().catch(() => null);
    } else {
      const text = await response.text().catch(() => '');
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = null;
        }
      }
    }

    if (!response.ok) {
      const errPayload = (payload ?? {}) as ApiErrorPayload;
      throw new ApiClientError(
        response.status,
        errPayload.error?.code ?? 'API_ERROR',
        errPayload.error?.message ?? `Request failed with status ${response.status}`
      );
    }

    const successPayload = payload as ApiSuccessPayload<T> | null;
    if (!successPayload || !('data' in successPayload)) {
      throw new ApiClientError(
        response.status,
        'MALFORMED_API_RESPONSE',
        'Server returned an unexpected response shape'
      );
    }
    return successPayload.data;
  }

  return {
    auth: {
      me: () => request<{ user: SafeUserView }>('/api/v1/auth/me', { method: 'GET' }),
      register: (input: { name: string; email: string; password: string }) =>
        request<{ user: SafeUserView }>('/api/v1/auth/register', {
          method: 'POST',
          json: input,
        }),
      login: (input: { email: string; password: string }) =>
        request<{ user: SafeUserView }>('/api/v1/auth/login', {
          method: 'POST',
          json: input,
        }),
      logout: () =>
        request<{ loggedOut: boolean }>('/api/v1/auth/logout', {
          method: 'POST',
        }),
    },

    catalog: {
      listCategories: () =>
        request<PublicCategoryView[]>('/api/v1/categories', { method: 'GET' }),
      listProducts: (params: CatalogQueryParams = {}) => {
        const search = new URLSearchParams();
        if (params.q && params.q.trim()) search.set('q', params.q.trim());
        if (params.category && params.category.trim()) search.set('category', params.category.trim());
        if (params.sort) search.set('sort', params.sort);
        if (params.page !== undefined) search.set('page', String(params.page));
        if (params.limit !== undefined) search.set('limit', String(params.limit));
        const qs = search.toString();
        return request<PublicProductListResult>(
          qs ? `/api/v1/products?${qs}` : '/api/v1/products',
          { method: 'GET' }
        );
      },
      getProductBySlug: (slug: string) =>
        request<PublicProductDetailView>(
          `/api/v1/products/${encodeURIComponent(slug)}`,
          { method: 'GET' }
        ),
    },

    addresses: {
      list: () => request<AddressView[]>('/api/v1/addresses', { method: 'GET' }),
      create: (input: CreateAddressInput) =>
        request<AddressView>('/api/v1/addresses', {
          method: 'POST',
          json: input,
        }),
      update: (addressId: string, input: Partial<CreateAddressInput>) =>
        request<AddressView>(`/api/v1/addresses/${encodeURIComponent(addressId)}`, {
          method: 'PATCH',
          json: input,
        }),
      remove: (addressId: string) =>
        request<{ deletedId: string }>(`/api/v1/addresses/${encodeURIComponent(addressId)}`, {
          method: 'DELETE',
        }),
    },

    cart: {
      get: () => request<CartView>('/api/v1/cart', { method: 'GET' }),
      addItem: (variantId: string, quantity: number) =>
        request<CartView>('/api/v1/cart/items', {
          method: 'POST',
          json: { variantId, quantity },
        }),
      updateItemQuantity: (cartItemId: string, quantity: number) =>
        request<CartView>(`/api/v1/cart/items/${encodeURIComponent(cartItemId)}`, {
          method: 'PATCH',
          json: { quantity },
        }),
      removeItem: (cartItemId: string) =>
        request<CartView>(`/api/v1/cart/items/${encodeURIComponent(cartItemId)}`, {
          method: 'DELETE',
        }),
      clear: () => request<CartView>('/api/v1/cart', { method: 'DELETE' }),
    },

    orders: {
      checkout: (input: { addressId: string; idempotencyKey?: string }) =>
        request<OrderView>('/api/v1/checkout', {
          method: 'POST',
          headers: input.idempotencyKey ? { 'Idempotency-Key': input.idempotencyKey } : undefined,
          json: input,
        }),
      list: () => request<OrderView[]>('/api/v1/orders', { method: 'GET' }),
      get: (orderId: string) =>
        request<OrderView>(`/api/v1/orders/${encodeURIComponent(orderId)}`, {
          method: 'GET',
        }),
      cancel: (orderId: string) =>
        request<OrderView>(`/api/v1/orders/${encodeURIComponent(orderId)}/cancel`, {
          method: 'POST',
        }),
    },

    payments: {
      createRazorpayOrder: (orderId: string) =>
        request<CreateRazorpayPaymentOrderResult>('/api/v1/payments/razorpay/order', {
          method: 'POST',
          json: { orderId },
        }),
      verifyRazorpayPayment: (input: {
        orderId: string;
        paymentId: string;
        razorpayOrderId: string;
        razorpayPaymentId: string;
        razorpaySignature: string;
      }) =>
        request<VerifyRazorpayPaymentResult>('/api/v1/payments/razorpay/verify', {
          method: 'POST',
          json: input,
        }),
    },

    admin: {
      createCategory: (input: CreateAdminCategoryInput) =>
        request<AdminCategoryView>('/api/v1/admin/categories', {
          method: 'POST',
          json: input,
        }),
      createProduct: (input: CreateAdminProductInput) =>
        request<AdminProductCreatedView>('/api/v1/admin/products', {
          method: 'POST',
          json: input,
        }),
      updateProductStatus: (productId: string, status: AdminProductStatus) =>
        request<AdminProductStatusResult>(
          `/api/v1/admin/products/${encodeURIComponent(productId)}/status`,
          {
            method: 'PATCH',
            json: { status },
          }
        ),
      recordStockReceipt: (
        variantId: string,
        input: { quantity: number; note?: string }
      ) =>
        request<AdminStockReceiptResult>(
          `/api/v1/admin/inventory/${encodeURIComponent(variantId)}/receipt`,
          {
            method: 'POST',
            json: input,
          }
        ),
      listOrders: (params: { status?: string; page?: number; limit?: number } = {}) => {
        const search = new URLSearchParams();
        if (params.status) search.set('status', params.status);
        if (params.page !== undefined) search.set('page', String(params.page));
        if (params.limit !== undefined) search.set('limit', String(params.limit));
        const qs = search.toString();
        return request<AdminOrderListResult>(
          qs ? `/api/v1/admin/orders?${qs}` : '/api/v1/admin/orders',
          { method: 'GET' }
        );
      },
      getOrder: (orderId: string) =>
        request<AdminOrderDetailView>(
          `/api/v1/admin/orders/${encodeURIComponent(orderId)}`,
          { method: 'GET' }
        ),
      updateOrderStatus: (
        orderId: string,
        input: { status: AdminOrderTargetStatus; note?: string }
      ) =>
        request<AdminOrderStatusUpdateResult>(
          `/api/v1/admin/orders/${encodeURIComponent(orderId)}/status`,
          {
            method: 'PATCH',
            json: input,
          }
        ),
    },
  };
}

export const apiClient = createApiClient();
