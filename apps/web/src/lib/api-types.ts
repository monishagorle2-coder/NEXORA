export interface ApiErrorPayload {
  error?: {
    code?: string;
    message?: string;
  };
}

export interface ApiSuccessPayload<T> {
  data: T;
}

export interface SafeUserView {
  id: string;
  name: string;
  email: string;
  role: 'CUSTOMER' | 'ADMIN';
  status: 'ACTIVE' | 'SUSPENDED' | 'DISABLED';
  emailVerifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PublicCategoryView {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  description: string | null;
  productCount: number;
}

export interface PublicProductVariantSummary {
  id: string;
  sku: string;
  name: string;
  attributes: Record<string, unknown>;
  price: string;
  compareAtPrice: string | null;
  isDefault: boolean;
  availableStock: number;
}

export interface PublicProductImageView {
  id: string;
  imageUrl: string;
  altText: string | null;
  sortOrder: number;
}

export interface PublicProductSummaryView {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  brand: string | null;
  category: {
    id: string;
    name: string;
    slug: string;
  };
  primaryImage: {
    imageUrl: string;
    altText: string | null;
  } | null;
  defaultVariant: PublicProductVariantSummary;
  createdAt: string;
}

export interface PublicProductListResult {
  items: PublicProductSummaryView[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface PublicProductDetailView extends PublicProductSummaryView {
  images: PublicProductImageView[];
  variants: PublicProductVariantSummary[];
}

export type CatalogSortOption = 'newest' | 'price_asc' | 'price_desc' | 'name_asc';

export interface CatalogQueryParams {
  q?: string;
  category?: string;
  sort?: CatalogSortOption;
  page?: number;
  limit?: number;
}

export interface AddressView {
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
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAddressInput {
  recipientName: string;
  phone: string;
  addressLine1: string;
  addressLine2?: string | null;
  city: string;
  state: string;
  postalCode: string;
  country?: string;
  isDefault?: boolean;
}

export interface CartItemView {
  id: string;
  variantId: string;
  productId: string;
  productName: string;
  variantName: string;
  sku: string;
  quantity: number;
  unitPrice: string;
  lineTotal: string;
  availableStock: number;
  isAvailable: boolean;
}

export interface CartView {
  id: string | null;
  userId: string;
  currency: string;
  itemCount: number;
  totalQuantity: number;
  subtotal: string;
  items: CartItemView[];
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
  confirmation: {
    orderId: string;
    orderStatus: string;
  };
}

export type AdminProductStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
export type AdminOrderTargetStatus = 'PROCESSING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED';

export interface AdminCategoryView {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  description: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateAdminCategoryInput {
  name: string;
  slug: string;
  description?: string | null;
  parentId?: string | null;
  isActive?: boolean;
}

export interface CreateAdminProductInput {
  categoryId: string;
  name: string;
  slug: string;
  description?: string | null;
  brand?: string | null;
  status?: 'DRAFT' | 'ACTIVE';
  images?: Array<{ imageUrl: string; altText?: string | null; sortOrder?: number }>;
  defaultVariant: {
    sku: string;
    name: string;
    price: string | number;
    compareAtPrice?: string | number | null;
    attributes?: Record<string, unknown>;
    initialStock?: number;
  };
}

export interface AdminProductCreatedView {
  id: string;
  categoryId: string;
  name: string;
  slug: string;
  description: string | null;
  brand: string | null;
  status: AdminProductStatus;
  defaultVariant: {
    id: string;
    sku: string;
    name: string;
    price: string;
    compareAtPrice: string | null;
    onHand: number;
    reserved: number;
    availableStock: number;
  };
  images: Array<{
    id: string;
    imageUrl: string;
    altText: string | null;
    sortOrder: number;
  }>;
  createdAt: string;
}

export interface AdminProductStatusResult {
  id: string;
  status: AdminProductStatus;
  archivedAt: string | null;
}

export interface AdminStockReceiptResult {
  variantId: string;
  onHand: number;
  reserved: number;
  availableStock: number;
  movementId: string;
}

export interface AdminOrderSummaryView {
  id: string;
  orderNumber: string;
  userId: string;
  customerName: string;
  customerEmail: string;
  status: string;
  cancellationReason: string | null;
  currency: string;
  grandTotal: string;
  itemCount: number;
  createdAt: string;
  confirmedAt: string | null;
  cancelledAt: string | null;
}

export interface AdminOrderListResult {
  items: AdminOrderSummaryView[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface AdminOrderDetailView {
  id: string;
  orderNumber: string;
  status: string;
  cancellationReason: string | null;
  expiresAt: string | null;
  confirmedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  currency: string;
  subtotal: string;
  discountTotal: string;
  shippingTotal: string;
  taxTotal: string;
  grandTotal: string;
  customer: {
    id: string;
    name: string;
    email: string;
  };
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
  payments: Array<{
    id: string;
    provider: string;
    providerOrderId: string | null;
    providerPaymentId: string | null;
    amount: string;
    currency: string;
    status: string;
    settlementRole: string;
    createdAt: string;
  }>;
}

export interface AdminOrderStatusUpdateResult {
  id: string;
  orderNumber: string;
  status: string;
  cancellationReason: string | null;
  confirmedAt: string | null;
  cancelledAt: string | null;
}
