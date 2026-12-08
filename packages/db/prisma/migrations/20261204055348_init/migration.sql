-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('CUSTOMER', 'ADMIN');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'DISABLED');

-- CreateEnum
CREATE TYPE "ProductStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING_PAYMENT', 'CONFIRMED', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "OrderCancellationReason" AS ENUM ('RESERVATION_EXPIRED', 'CUSTOMER_CANCELLED', 'ADMIN_CANCELLED', 'PAYMENT_FAILED', 'INSUFFICIENT_STOCK_ON_RECOVERY');

-- CreateEnum
CREATE TYPE "PaymentProvider" AS ENUM ('RAZORPAY');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('CREATED', 'PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'OVER_REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentSettlementRole" AS ENUM ('UNASSIGNED', 'PRIMARY', 'DUPLICATE_CAPTURE', 'CANCELLED_ORDER_CAPTURE');

-- CreateEnum
CREATE TYPE "RefundStatus" AS ENUM ('INITIATED', 'PROCESSING', 'RECONCILIATION_REQUIRED', 'SUCCEEDED', 'FAILED', 'ESCALATED');

-- CreateEnum
CREATE TYPE "RefundKind" AS ENUM ('AUTOMATIC_FULL', 'MANUAL');

-- CreateEnum
CREATE TYPE "ReservationStatus" AS ENUM ('ACTIVE', 'CONFIRMED', 'RELEASED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "StockMovementType" AS ENUM ('RECEIPT', 'ADJUSTMENT', 'SALE', 'RETURN');

-- CreateEnum
CREATE TYPE "IdempotencyStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED', 'FAILED');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "passwordHash" VARCHAR(255) NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'CUSTOMER',
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "emailVerifiedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenHash" VARCHAR(255) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "revokedAt" TIMESTAMPTZ(3),
    "lastUsedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Address" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "recipientName" VARCHAR(120) NOT NULL,
    "phone" VARCHAR(30) NOT NULL,
    "addressLine1" VARCHAR(255) NOT NULL,
    "addressLine2" VARCHAR(255),
    "city" VARCHAR(100) NOT NULL,
    "state" VARCHAR(100) NOT NULL,
    "postalCode" VARCHAR(20) NOT NULL,
    "country" VARCHAR(2) NOT NULL DEFAULT 'IN',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Address_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Category" (
    "id" UUID NOT NULL,
    "parentId" UUID,
    "name" VARCHAR(120) NOT NULL,
    "slug" VARCHAR(160) NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Product" (
    "id" UUID NOT NULL,
    "categoryId" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "slug" VARCHAR(220) NOT NULL,
    "description" TEXT,
    "brand" VARCHAR(120),
    "status" "ProductStatus" NOT NULL DEFAULT 'DRAFT',
    "archivedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Product_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductImage" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "imageUrl" VARCHAR(2048) NOT NULL,
    "altText" VARCHAR(255),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductImage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProductVariant" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "sku" VARCHAR(100) NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "price" DECIMAL(12,2) NOT NULL,
    "compareAtPrice" DECIMAL(12,2),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Cart" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Cart_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CartItem" (
    "id" UUID NOT NULL,
    "cartId" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CartItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "addressId" UUID,
    "orderNumber" VARCHAR(40) NOT NULL,
    "status" "OrderStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "cancellationReason" "OrderCancellationReason",
    "expiresAt" TIMESTAMPTZ(3),
    "confirmedAt" TIMESTAMPTZ(3),
    "cancelledAt" TIMESTAMPTZ(3),
    "subtotal" DECIMAL(12,2) NOT NULL,
    "discountTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "shippingTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "taxTotal" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "grandTotal" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "recipientName" VARCHAR(120) NOT NULL,
    "recipientPhone" VARCHAR(30) NOT NULL,
    "addressLine1" VARCHAR(255) NOT NULL,
    "addressLine2" VARCHAR(255),
    "city" VARCHAR(100) NOT NULL,
    "state" VARCHAR(100) NOT NULL,
    "postalCode" VARCHAR(20) NOT NULL,
    "country" VARCHAR(2) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderItem" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "variantId" UUID,
    "productNameSnapshot" VARCHAR(200) NOT NULL,
    "variantNameSnapshot" VARCHAR(160) NOT NULL,
    "skuSnapshot" VARCHAR(100) NOT NULL,
    "unitPrice" DECIMAL(12,2) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "lineTotal" DECIMAL(12,2) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Inventory" (
    "id" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "onHand" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Inventory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InventoryReservation" (
    "id" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "orderItemId" UUID NOT NULL,
    "quantity" INTEGER NOT NULL,
    "status" "ReservationStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "InventoryReservation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StockMovement" (
    "id" UUID NOT NULL,
    "variantId" UUID NOT NULL,
    "type" "StockMovementType" NOT NULL,
    "quantity" INTEGER NOT NULL,
    "referenceType" VARCHAR(60),
    "referenceId" VARCHAR(100),
    "note" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "provider" "PaymentProvider" NOT NULL DEFAULT 'RAZORPAY',
    "providerOrderId" VARCHAR(120),
    "providerPaymentId" VARCHAR(120),
    "amount" DECIMAL(12,2) NOT NULL,
    "refundedAmount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "status" "PaymentStatus" NOT NULL DEFAULT 'CREATED',
    "settlementRole" "PaymentSettlementRole" NOT NULL DEFAULT 'UNASSIGNED',
    "failureCode" VARCHAR(100),
    "failureReason" VARCHAR(500),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Refund" (
    "id" UUID NOT NULL,
    "paymentId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "kind" "RefundKind" NOT NULL DEFAULT 'MANUAL',
    "internalRef" VARCHAR(80) NOT NULL,
    "currentAttemptId" UUID,
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "status" "RefundStatus" NOT NULL DEFAULT 'INITIATED',
    "reason" VARCHAR(500),
    "failureCode" VARCHAR(100),
    "failureReason" VARCHAR(500),
    "processedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefundAttempt" (
    "id" UUID NOT NULL,
    "refundId" UUID NOT NULL,
    "attemptSeq" INTEGER NOT NULL,
    "providerReceipt" VARCHAR(40) NOT NULL,
    "providerRefundId" VARCHAR(120),
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL DEFAULT 'INR',
    "status" "RefundStatus" NOT NULL DEFAULT 'INITIATED',
    "failureCode" VARCHAR(100),
    "failureReason" VARCHAR(500),
    "pollAttempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMPTZ(3),
    "leaseToken" UUID,
    "lastError" TEXT,
    "processedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "RefundAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentWebhookEvent" (
    "id" UUID NOT NULL,
    "provider" "PaymentProvider" NOT NULL,
    "providerEventId" VARCHAR(160) NOT NULL,
    "paymentId" UUID,
    "refundAttemptId" UUID,
    "eventType" VARCHAR(120) NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMPTZ(3),
    "leaseToken" UUID,
    "lastError" TEXT,
    "failedAt" TIMESTAMPTZ(3),
    "processedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IdempotencyKey" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "scope" VARCHAR(120) NOT NULL,
    "key" VARCHAR(255) NOT NULL,
    "requestHash" VARCHAR(64) NOT NULL,
    "status" "IdempotencyStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "statusCode" INTEGER,
    "response" JSONB,
    "lockedUntil" TIMESTAMPTZ(3),
    "leaseToken" UUID,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "IdempotencyKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "actorId" UUID,
    "action" VARCHAR(120) NOT NULL,
    "entityType" VARCHAR(120) NOT NULL,
    "entityId" VARCHAR(100) NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OutboxEvent" (
    "id" UUID NOT NULL,
    "eventType" VARCHAR(160) NOT NULL,
    "aggregateType" VARCHAR(120) NOT NULL,
    "aggregateId" VARCHAR(100) NOT NULL,
    "payload" JSONB NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMPTZ(3),
    "leaseToken" UUID,
    "lastError" TEXT,
    "failedAt" TIMESTAMPTZ(3),
    "publishedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OutboxEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_status_createdAt_idx" ON "User"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_expiresAt_idx" ON "Session"("userId", "expiresAt");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE INDEX "Address_userId_isDefault_idx" ON "Address"("userId", "isDefault");

-- CreateIndex
CREATE UNIQUE INDEX "Category_slug_key" ON "Category"("slug");

-- CreateIndex
CREATE INDEX "Category_parentId_isActive_idx" ON "Category"("parentId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Product_slug_key" ON "Product"("slug");

-- CreateIndex
CREATE INDEX "Product_categoryId_status_idx" ON "Product"("categoryId", "status");

-- CreateIndex
CREATE INDEX "Product_status_createdAt_idx" ON "Product"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ProductImage_productId_sortOrder_idx" ON "ProductImage"("productId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "ProductVariant_sku_key" ON "ProductVariant"("sku");

-- CreateIndex
CREATE INDEX "ProductVariant_productId_isActive_idx" ON "ProductVariant"("productId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "Cart_userId_key" ON "Cart"("userId");

-- CreateIndex
CREATE INDEX "CartItem_variantId_idx" ON "CartItem"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "CartItem_cartId_variantId_key" ON "CartItem"("cartId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_orderNumber_key" ON "Order"("orderNumber");

-- CreateIndex
CREATE INDEX "Order_userId_createdAt_idx" ON "Order"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Order_status_createdAt_idx" ON "Order"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Order_status_expiresAt_idx" ON "Order"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");

-- CreateIndex
CREATE INDEX "OrderItem_variantId_idx" ON "OrderItem"("variantId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderItem_orderId_variantId_key" ON "OrderItem"("orderId", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "Inventory_variantId_key" ON "Inventory"("variantId");

-- CreateIndex
CREATE INDEX "InventoryReservation_orderItemId_idx" ON "InventoryReservation"("orderItemId");

-- CreateIndex
CREATE INDEX "InventoryReservation_status_expiresAt_idx" ON "InventoryReservation"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "InventoryReservation_variantId_status_idx" ON "InventoryReservation"("variantId", "status");

-- CreateIndex
CREATE INDEX "StockMovement_variantId_createdAt_idx" ON "StockMovement"("variantId", "createdAt");

-- CreateIndex
CREATE INDEX "StockMovement_referenceType_referenceId_idx" ON "StockMovement"("referenceType", "referenceId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_providerOrderId_key" ON "Payment"("providerOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_providerPaymentId_key" ON "Payment"("providerPaymentId");

-- CreateIndex
CREATE INDEX "Payment_orderId_createdAt_idx" ON "Payment"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "Payment_orderId_settlementRole_idx" ON "Payment"("orderId", "settlementRole");

-- CreateIndex
CREATE INDEX "Payment_status_createdAt_idx" ON "Payment"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_internalRef_key" ON "Refund"("internalRef");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_currentAttemptId_key" ON "Refund"("currentAttemptId");

-- CreateIndex
CREATE INDEX "Refund_paymentId_createdAt_idx" ON "Refund"("paymentId", "createdAt");

-- CreateIndex
CREATE INDEX "Refund_orderId_createdAt_idx" ON "Refund"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "Refund_status_createdAt_idx" ON "Refund"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "RefundAttempt_providerReceipt_key" ON "RefundAttempt"("providerReceipt");

-- CreateIndex
CREATE UNIQUE INDEX "RefundAttempt_providerRefundId_key" ON "RefundAttempt"("providerRefundId");

-- CreateIndex
CREATE INDEX "RefundAttempt_status_nextAttemptAt_idx" ON "RefundAttempt"("status", "nextAttemptAt");

-- CreateIndex
CREATE UNIQUE INDEX "RefundAttempt_refundId_attemptSeq_key" ON "RefundAttempt"("refundId", "attemptSeq");

-- CreateIndex
CREATE INDEX "PaymentWebhookEvent_paymentId_idx" ON "PaymentWebhookEvent"("paymentId");

-- CreateIndex
CREATE INDEX "PaymentWebhookEvent_refundAttemptId_idx" ON "PaymentWebhookEvent"("refundAttemptId");

-- CreateIndex
CREATE INDEX "PaymentWebhookEvent_processedAt_createdAt_idx" ON "PaymentWebhookEvent"("processedAt", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentWebhookEvent_nextAttemptAt_createdAt_idx" ON "PaymentWebhookEvent"("nextAttemptAt", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentWebhookEvent_provider_providerEventId_key" ON "PaymentWebhookEvent"("provider", "providerEventId");

-- CreateIndex
CREATE INDEX "IdempotencyKey_expiresAt_idx" ON "IdempotencyKey"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "IdempotencyKey_userId_scope_key_key" ON "IdempotencyKey"("userId", "scope", "key");

-- CreateIndex
CREATE INDEX "AuditLog_actorId_createdAt_idx" ON "AuditLog"("actorId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_entityType_entityId_createdAt_idx" ON "AuditLog"("entityType", "entityId", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_nextAttemptAt_createdAt_idx" ON "OutboxEvent"("nextAttemptAt", "createdAt");

-- CreateIndex
CREATE INDEX "OutboxEvent_aggregateType_aggregateId_idx" ON "OutboxEvent"("aggregateType", "aggregateId");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Address" ADD CONSTRAINT "Address_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProductVariant" ADD CONSTRAINT "ProductVariant_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_cartId_fkey" FOREIGN KEY ("cartId") REFERENCES "Cart"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CartItem" ADD CONSTRAINT "CartItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_addressId_fkey" FOREIGN KEY ("addressId") REFERENCES "Address"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Inventory" ADD CONSTRAINT "Inventory_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InventoryReservation" ADD CONSTRAINT "InventoryReservation_orderItemId_fkey" FOREIGN KEY ("orderItemId") REFERENCES "OrderItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_currentAttemptId_fkey" FOREIGN KEY ("currentAttemptId") REFERENCES "RefundAttempt"("id") ON DELETE SET NULL ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "RefundAttempt" ADD CONSTRAINT "RefundAttempt_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentWebhookEvent" ADD CONSTRAINT "PaymentWebhookEvent_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentWebhookEvent" ADD CONSTRAINT "PaymentWebhookEvent_refundAttemptId_fkey" FOREIGN KEY ("refundAttemptId") REFERENCES "RefundAttempt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IdempotencyKey" ADD CONSTRAINT "IdempotencyKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─────────────────────────────────────────────────────────────────────────────
-- 1. CHECK CONSTRAINTS (30)
-- ─────────────────────────────────────────────────────────────────────────────

-- 1
ALTER TABLE "User"
  ADD CONSTRAINT "chk_user_email_lowercase"
  CHECK ("email" = LOWER("email"));

-- 2
ALTER TABLE "Category"
  ADD CONSTRAINT "chk_category_not_self_parent"
  CHECK ("parentId" IS NULL OR "parentId" <> "id");

-- 3
ALTER TABLE "Product"
  ADD CONSTRAINT "chk_product_archived_timestamp"
  CHECK ("status" <> 'ARCHIVED'::"ProductStatus" OR "archivedAt" IS NOT NULL);

-- 4
ALTER TABLE "ProductImage"
  ADD CONSTRAINT "chk_product_image_sort_order_non_neg"
  CHECK ("sortOrder" >= 0);

-- 5 & 6
ALTER TABLE "ProductVariant"
  ADD CONSTRAINT "chk_variant_default_must_be_active"
  CHECK ("isDefault" = false OR "isActive" = true),
  ADD CONSTRAINT "chk_variant_prices_non_neg"
  CHECK ("price" >= 0 AND ("compareAtPrice" IS NULL OR "compareAtPrice" >= 0));

-- 7
ALTER TABLE "CartItem"
  ADD CONSTRAINT "chk_cart_item_qty_positive"
  CHECK ("quantity" > 0);

-- 8, 9, 10 & 11
ALTER TABLE "Order"
  ADD CONSTRAINT "chk_order_pending_has_expiry"
  CHECK ("status" <> 'PENDING_PAYMENT'::"OrderStatus" OR "expiresAt" IS NOT NULL),
  ADD CONSTRAINT "chk_order_cancelled_reason_required"
  CHECK ("status" <> 'CANCELLED'::"OrderStatus" OR ("cancellationReason" IS NOT NULL AND "cancelledAt" IS NOT NULL)),
  ADD CONSTRAINT "chk_order_confirmed_timestamp"
  CHECK (
    "status" NOT IN (
      'CONFIRMED'::"OrderStatus",
      'PROCESSING'::"OrderStatus",
      'SHIPPED'::"OrderStatus",
      'DELIVERED'::"OrderStatus"
    )
    OR "confirmedAt" IS NOT NULL
  ),
  ADD CONSTRAINT "chk_order_totals_valid"
  CHECK (
    "subtotal" >= 0 AND
    "discountTotal" >= 0 AND
    "shippingTotal" >= 0 AND
    "taxTotal" >= 0 AND
    "grandTotal" >= 0 AND
    "discountTotal" <= "subtotal" AND
    "grandTotal" = ("subtotal" - "discountTotal" + "shippingTotal" + "taxTotal")
  );

-- 12
ALTER TABLE "OrderItem"
  ADD CONSTRAINT "chk_order_item_valid"
  CHECK (
    "quantity" > 0 AND
    "unitPrice" >= 0 AND
    "lineTotal" >= 0 AND
    "lineTotal" = ("unitPrice" * "quantity")
  );

-- 13
ALTER TABLE "Inventory"
  ADD CONSTRAINT "chk_inventory_bounds"
  CHECK ("onHand" >= 0 AND "reserved" >= 0 AND "reserved" <= "onHand");

-- 14
ALTER TABLE "InventoryReservation"
  ADD CONSTRAINT "chk_reservation_qty_positive"
  CHECK ("quantity" > 0);

-- 15 & 16
ALTER TABLE "StockMovement"
  ADD CONSTRAINT "chk_stock_movement_signed_qty"
  CHECK (
    ("type" IN ('RECEIPT'::"StockMovementType", 'RETURN'::"StockMovementType") AND "quantity" > 0) OR
    ("type" = 'SALE'::"StockMovementType" AND "quantity" < 0) OR
    ("type" = 'ADJUSTMENT'::"StockMovementType" AND "quantity" <> 0)
  ),
  ADD CONSTRAINT "chk_stock_movement_sale_ref"
  CHECK (
    "type" <> 'SALE'::"StockMovementType"
    OR (
      "referenceType" IS NOT NULL
      AND "referenceType" = 'ORDER_ITEM'
      AND "referenceId" IS NOT NULL
      AND "referenceId" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    )
  );

-- 17, 18 & 19
ALTER TABLE "Payment"
  ADD CONSTRAINT "chk_payment_amounts_valid"
  CHECK ("amount" > 0 AND "refundedAmount" >= 0),
  ADD CONSTRAINT "chk_payment_settlement_role_consistency"
  CHECK (
    (
      "status" IN ('CREATED'::"PaymentStatus", 'PENDING'::"PaymentStatus", 'FAILED'::"PaymentStatus")
      AND "settlementRole" = 'UNASSIGNED'::"PaymentSettlementRole"
    )
    OR
    (
      "status" IN (
        'SUCCEEDED'::"PaymentStatus",
        'PARTIALLY_REFUNDED'::"PaymentStatus",
        'REFUNDED'::"PaymentStatus",
        'OVER_REFUNDED'::"PaymentStatus"
      )
      AND "settlementRole" <> 'UNASSIGNED'::"PaymentSettlementRole"
    )
  ),
  ADD CONSTRAINT "chk_payment_refunded_amount_status"
  CHECK (
    (
      "status" IN ('CREATED'::"PaymentStatus", 'PENDING'::"PaymentStatus", 'FAILED'::"PaymentStatus", 'SUCCEEDED'::"PaymentStatus")
      AND "refundedAmount" = 0
    )
    OR ("status" = 'PARTIALLY_REFUNDED'::"PaymentStatus" AND "refundedAmount" > 0 AND "refundedAmount" < "amount")
    OR ("status" = 'REFUNDED'::"PaymentStatus" AND "refundedAmount" = "amount")
    OR ("status" = 'OVER_REFUNDED'::"PaymentStatus" AND "refundedAmount" > "amount")
  );

-- 20 & 21
ALTER TABLE "Refund"
  ADD CONSTRAINT "chk_refund_amount_positive" CHECK ("amount" > 0),
  ADD CONSTRAINT "chk_refund_internal_ref_len" CHECK (char_length("internalRef") <= 32);

-- 22, 23, 24 & 25
ALTER TABLE "RefundAttempt"
  ADD CONSTRAINT "chk_refund_attempt_amount_positive" CHECK ("amount" > 0),
  ADD CONSTRAINT "chk_refund_attempt_receipt_len" CHECK (char_length("providerReceipt") <= 40),
  ADD CONSTRAINT "chk_refund_attempt_seq_positive" CHECK ("attemptSeq" >= 1),
  ADD CONSTRAINT "chk_refund_attempt_poll_non_neg" CHECK ("pollAttempts" >= 0);

-- 26 & 27
ALTER TABLE "PaymentWebhookEvent"
  ADD CONSTRAINT "chk_webhook_attempts_non_neg" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "chk_webhook_terminal_exclusive"
  CHECK (NOT ("processedAt" IS NOT NULL AND "failedAt" IS NOT NULL));

-- 28
ALTER TABLE "IdempotencyKey"
  ADD CONSTRAINT "chk_idempotency_status_code_valid"
  CHECK ("statusCode" IS NULL OR ("statusCode" >= 100 AND "statusCode" <= 599));

-- 29 & 30
ALTER TABLE "OutboxEvent"
  ADD CONSTRAINT "chk_outbox_attempts_non_neg" CHECK ("attempts" >= 0),
  ADD CONSTRAINT "chk_outbox_terminal_exclusive"
  CHECK (NOT ("publishedAt" IS NOT NULL AND "failedAt" IS NOT NULL));

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. CUSTOM PARTIAL UNIQUE & POLLING INDEXES (12)
-- ─────────────────────────────────────────────────────────────────────────────

-- 1
CREATE INDEX "idx_session_active_user"
  ON "Session" ("userId", "expiresAt")
  WHERE "revokedAt" IS NULL;

-- 2
CREATE UNIQUE INDEX "uq_address_default_per_user"
  ON "Address" ("userId")
  WHERE "isDefault" = true;

-- 3
CREATE UNIQUE INDEX "uq_variant_default_per_product"
  ON "ProductVariant" ("productId")
  WHERE "isDefault" = true;

-- 4
CREATE UNIQUE INDEX "uq_active_reservation_per_order_item"
  ON "InventoryReservation" ("orderItemId")
  WHERE "status" = 'ACTIVE'::"ReservationStatus";

-- 5
CREATE UNIQUE INDEX "uq_stock_movement_sale_per_order_item"
  ON "StockMovement" ("referenceType", "referenceId")
  WHERE "type" = 'SALE'::"StockMovementType";

-- 6
CREATE UNIQUE INDEX "uq_payment_primary_per_order"
  ON "Payment" ("orderId")
  WHERE "settlementRole" = 'PRIMARY'::"PaymentSettlementRole";

-- 7
CREATE UNIQUE INDEX "uq_payment_open_per_order"
  ON "Payment" ("orderId")
  WHERE "status" IN ('CREATED'::"PaymentStatus", 'PENDING'::"PaymentStatus");

-- 8
CREATE UNIQUE INDEX "uq_refund_single_automatic_per_payment"
  ON "Refund" ("paymentId")
  WHERE "kind" = 'AUTOMATIC_FULL'::"RefundKind";

-- 9
CREATE UNIQUE INDEX "uq_refund_attempt_open"
  ON "RefundAttempt" ("refundId")
  WHERE "status" IN (
    'INITIATED'::"RefundStatus",
    'PROCESSING'::"RefundStatus",
    'RECONCILIATION_REQUIRED'::"RefundStatus",
    'ESCALATED'::"RefundStatus"
  );

-- 10
CREATE INDEX "idx_refund_attempt_pending_poll"
  ON "RefundAttempt" ("nextAttemptAt", "createdAt")
  WHERE "status" IN (
    'INITIATED'::"RefundStatus",
    'PROCESSING'::"RefundStatus",
    'RECONCILIATION_REQUIRED'::"RefundStatus"
  );

-- 11
CREATE INDEX "idx_webhook_unprocessed_poll"
  ON "PaymentWebhookEvent" ("nextAttemptAt", "createdAt")
  WHERE "processedAt" IS NULL AND "failedAt" IS NULL;

-- 12
CREATE INDEX "idx_outbox_pending_poll"
  ON "OutboxEvent" ("nextAttemptAt", "createdAt")
  WHERE "publishedAt" IS NULL AND "failedAt" IS NULL;

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. FUNCTIONS (2) & TRIGGERS (3)
-- ─────────────────────────────────────────────────────────────────────────────

-- Function 1 & Trigger 1: Category Hierarchy Cycle Prevention
CREATE OR REPLACE FUNCTION "prevent_category_cycle"()
RETURNS TRIGGER AS $$
DECLARE
  has_cycle BOOLEAN;
BEGIN
  IF current_setting('transaction_isolation') NOT IN ('read committed', 'serializable') THEN
    RAISE EXCEPTION 'Category hierarchy mutations require READ COMMITTED or SERIALIZABLE isolation (current: %).',
      current_setting('transaction_isolation');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('nexora'), hashtext('category_hierarchy'));

  IF NEW."parentId" IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW."parentId" = NEW."id" THEN
    RAISE EXCEPTION 'Category cannot be its own parent (%).', NEW."id";
  END IF;

  WITH RECURSIVE ancestors AS (
    SELECT c."id", c."parentId"
    FROM "Category" c
    WHERE c."id" = NEW."parentId"
    UNION ALL
    SELECT p."id", p."parentId"
    FROM "Category" p
    INNER JOIN ancestors a ON a."parentId" = p."id"
  )
  CYCLE "id" SET "is_cycle" USING "path"
  SELECT EXISTS (
    SELECT 1 FROM ancestors WHERE "id" = NEW."id" OR "is_cycle"
  ) INTO has_cycle;

  IF has_cycle THEN
    RAISE EXCEPTION 'Cycle detected in Category hierarchy for category %.', NEW."id";
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "trg_category_prevent_cycle"
  BEFORE INSERT OR UPDATE OF "id", "parentId" ON "Category"
  FOR EACH ROW
  EXECUTE FUNCTION "prevent_category_cycle"();

-- Function 2 & Triggers 2-3: ProductVariant Immutability & Exactly One Default Active Variant
CREATE OR REPLACE FUNCTION "enforce_product_default_variant"()
RETURNS TRIGGER AS $$
DECLARE
  target_product_id UUID;
  product_status "ProductStatus";
  default_count INTEGER;
BEGIN
  IF TG_TABLE_NAME = 'ProductVariant' THEN
    IF TG_OP = 'UPDATE' THEN
      IF OLD."productId" IS DISTINCT FROM NEW."productId" THEN
        RAISE EXCEPTION 'ProductVariant.productId is immutable after creation (%).', OLD."id";
      END IF;
    END IF;
  END IF;

  IF TG_TABLE_NAME = 'Product' THEN
    target_product_id := NEW."id";
  ELSIF TG_OP = 'DELETE' THEN
    target_product_id := OLD."productId";
  ELSE
    target_product_id := NEW."productId";
  END IF;

  SELECT "status"
  INTO product_status
  FROM "Product"
  WHERE "id" = target_product_id
  FOR UPDATE;

  IF NOT FOUND OR product_status = 'ARCHIVED'::"ProductStatus" THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(*)
  INTO default_count
  FROM "ProductVariant"
  WHERE "productId" = target_product_id
    AND "isDefault" = true
    AND "isActive" = true;

  IF default_count <> 1 THEN
    RAISE EXCEPTION 'Product % (status %) must have exactly 1 active default variant at commit (found %).',
      target_product_id, product_status, default_count;
  END IF;

  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER "trg_product_require_default_variant"
  AFTER INSERT OR UPDATE OF "status" ON "Product"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "enforce_product_default_variant"();

CREATE CONSTRAINT TRIGGER "trg_variant_require_default_variant"
  AFTER INSERT OR UPDATE OF "productId", "isDefault", "isActive" OR DELETE ON "ProductVariant"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION "enforce_product_default_variant"();
