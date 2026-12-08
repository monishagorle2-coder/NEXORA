'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { RequireAuth } from '@/components/RequireAuth';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { ApiClientError, apiClient } from '@/lib/api-client';
import type { OrderView } from '@/lib/api-types';
import { formatCurrency, formatDateTime } from '@/lib/format';
import { describeOrderState } from '@/lib/order-display';
import { loadRazorpayCheckoutSdk } from '@/lib/razorpay-sdk';

function OrderDetailContent({ orderId }: { orderId: string }) {
  const { user } = useAuth();
  const [order, setOrder] = useState<OrderView | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState<
    'none' | 'paying' | 'verifying' | 'cancelling'
  >('none');
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const loadOrder = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const data = await apiClient.orders.get(orderId);
      setOrder(data);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiClientError ? err.message : 'Unable to load order details.'
      );
    } finally {
      setLoading(false);
    }
  }, [orderId]);

  useEffect(() => {
    let cancelled = false;
    apiClient.orders
      .get(orderId)
      .then((data) => {
        if (!cancelled) {
          setOrder(data);
          setErrorMessage(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof ApiClientError ? err.message : 'Unable to load order details.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orderId]);

  const handleCancelOrder = async () => {
    if (!order) return;
    setActionBusy('cancelling');
    setActionNotice(null);
    try {
      const updated = await apiClient.orders.cancel(order.id);
      setOrder(updated);
      setActionNotice('Order cancelled and reserved inventory released.');
    } catch (err) {
      setActionNotice(
        err instanceof ApiClientError ? err.message : 'Could not cancel order.'
      );
    } finally {
      setActionBusy('none');
    }
  };

  const handleRetryPayment = async () => {
    if (!order) return;
    setActionBusy('paying');
    setActionNotice(null);
    try {
      const paymentOrder = await apiClient.payments.createRazorpayOrder(order.id);
      const Razorpay = await loadRazorpayCheckoutSdk();

      const rzp = new Razorpay({
        key: paymentOrder.keyId,
        amount: paymentOrder.amountPaise,
        currency: paymentOrder.currency,
        name: 'NEXORA',
        description: `Order ${order.orderNumber}`,
        order_id: paymentOrder.providerOrderId,
        prefill: {
          name: user?.name ?? order.shippingAddress.recipientName,
          email: user?.email,
          contact: order.shippingAddress.recipientPhone,
        },
        theme: { color: '#168875' },
        handler: (response) => {
          void (async () => {
            setActionBusy('verifying');
            try {
              await apiClient.payments.verifyRazorpayPayment({
                orderId: order.id,
                paymentId: paymentOrder.paymentId,
                razorpayOrderId: response.razorpay_order_id,
                razorpayPaymentId: response.razorpay_payment_id,
                razorpaySignature: response.razorpay_signature,
              });
              await loadOrder();
              setActionNotice('Payment verified and order confirmed.');
            } catch (verifyErr) {
              setActionNotice(
                verifyErr instanceof ApiClientError
                  ? verifyErr.message
                  : 'Payment verification failed on the server.'
              );
            } finally {
              setActionBusy('none');
            }
          })();
        },
        modal: {
          ondismiss: () => {
            setActionBusy((state) => (state === 'verifying' ? state : 'none'));
            setActionNotice('Payment checkout dismissed.');
          },
        },
      });

      rzp.on('payment.failed', (failure) => {
        setActionBusy('none');
        setActionNotice(failure.error?.description ?? 'Payment attempt failed.');
      });

      rzp.open();
    } catch (err) {
      setActionBusy('none');
      setActionNotice(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to initiate payment retry.'
      );
    }
  };

  if (loading) {
    return (
      <main id="main-content" className="mx-auto w-full max-w-5xl flex-1 px-4 py-12 sm:px-6">
        <Card>
          <CardContent className="py-12 text-center text-sm text-[var(--nexora-fg-muted)]">
            Loading order details...
          </CardContent>
        </Card>
      </main>
    );
  }

  if (errorMessage || !order) {
    return (
      <main id="main-content" className="mx-auto w-full max-w-3xl flex-1 px-4 py-14 sm:px-6">
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
            <Badge variant="sand">Order Unavailable</Badge>
            <p className="text-sm text-[var(--nexora-fg)]">
              {errorMessage ?? 'Order not found.'}
            </p>
            <Link
              href="/orders"
              className="inline-flex h-10 items-center rounded-lg border border-[var(--nexora-border-strong)] px-5 text-sm font-medium"
            >
              Back to Orders
            </Link>
          </CardContent>
        </Card>
      </main>
    );
  }

  const stateDisplay = describeOrderState(order);

  return (
    <main id="main-content" className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-6 sm:py-14 space-y-8">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--nexora-border)] pb-6">
        <div className="space-y-2">
          <Link
            href="/orders"
            className="text-xs font-medium text-[var(--nexora-fg-muted)] hover:text-[var(--nexora-fg)]"
          >
            ← All Orders
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-serif text-3xl sm:text-4xl text-[var(--nexora-fg)]">
              {order.orderNumber}
            </h1>
            <Badge variant={stateDisplay.variant}>{order.status}</Badge>
            <Badge variant="outline">{stateDisplay.label}</Badge>
          </div>
          <div className="flex flex-wrap gap-4 font-mono text-xs text-[var(--nexora-fg-muted)]">
            {order.confirmedAt && <span>Confirmed: {formatDateTime(order.confirmedAt)}</span>}
            {order.cancelledAt && <span>Cancelled: {formatDateTime(order.cancelledAt)}</span>}
            {order.status === 'PENDING_PAYMENT' && order.expiresAt && (
              <span>Payment window ends: {formatDateTime(order.expiresAt)}</span>
            )}
          </div>
        </div>

        {(stateDisplay.canRetryPayment || stateDisplay.canCancel) && (
          <div className="flex flex-wrap gap-2.5">
            {stateDisplay.canRetryPayment && (
              <Button
                variant="primary"
                size="md"
                onClick={() => void handleRetryPayment()}
                disabled={actionBusy !== 'none'}
              >
                {actionBusy === 'verifying'
                  ? 'Verifying Payment...'
                  : actionBusy === 'paying'
                    ? 'Opening Razorpay...'
                    : 'Complete Payment'}
              </Button>
            )}
            {stateDisplay.canCancel && (
              <Button
                variant="outline"
                size="md"
                onClick={() => void handleCancelOrder()}
                disabled={actionBusy !== 'none'}
              >
                {actionBusy === 'cancelling' ? 'Cancelling...' : 'Cancel Order'}
              </Button>
            )}
          </div>
        )}
      </div>

      {actionNotice && (
        <p
          role="status"
          className="rounded-lg border border-[var(--nexora-accent-border)] bg-[var(--nexora-accent-soft)] px-4 py-3 text-xs text-[var(--nexora-fg)]"
        >
          {actionNotice}
        </p>
      )}

      <div className="grid gap-8 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <Card>
            <CardHeader>
              <CardTitle className="font-serif text-2xl font-normal">Items</CardTitle>
            </CardHeader>
            <CardContent className="divide-y divide-[var(--nexora-border)]">
              {order.items.map((item) => (
                <div key={item.id} className="flex items-start justify-between gap-4 py-3.5 first:pt-0 last:pb-0">
                  <div className="space-y-1">
                    <p className="font-medium text-sm text-[var(--nexora-fg)]">
                      {item.productName}
                    </p>
                    <p className="text-xs text-[var(--nexora-fg-muted)]">
                      {item.variantName} · <span className="font-mono">{item.sku}</span>
                    </p>
                    <p className="font-mono text-xs text-[var(--nexora-fg-muted)]">
                      {formatCurrency(item.unitPrice, order.currency)} × {item.quantity}
                    </p>
                  </div>
                  <span className="font-mono text-sm font-semibold text-[var(--nexora-fg)]">
                    {formatCurrency(item.lineTotal, order.currency)}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>

        <div className="space-y-6 lg:col-span-5">
          <Card>
            <CardHeader>
              <CardTitle className="font-serif text-2xl font-normal">Totals</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-[var(--nexora-fg-muted)]">Subtotal</span>
                <span className="font-mono">{formatCurrency(order.subtotal, order.currency)}</span>
              </div>
              {Number(order.discountTotal) > 0 && (
                <div className="flex justify-between">
                  <span className="text-[var(--nexora-fg-muted)]">Discount</span>
                  <span className="font-mono">-{formatCurrency(order.discountTotal, order.currency)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-[var(--nexora-fg-muted)]">Shipping</span>
                <span className="font-mono">{formatCurrency(order.shippingTotal, order.currency)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--nexora-fg-muted)]">Tax</span>
                <span className="font-mono">{formatCurrency(order.taxTotal, order.currency)}</span>
              </div>
              <div className="flex justify-between border-t border-[var(--nexora-border)] pt-3 text-base font-semibold">
                <span>Grand Total</span>
                <span className="font-mono">{formatCurrency(order.grandTotal, order.currency)}</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="font-serif text-2xl font-normal">
                Delivery Snapshot
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-xs text-[var(--nexora-fg-muted)]">
              <p className="text-sm font-medium text-[var(--nexora-fg)]">
                {order.shippingAddress.recipientName}
              </p>
              <p>{order.shippingAddress.addressLine1}</p>
              {order.shippingAddress.addressLine2 && (
                <p>{order.shippingAddress.addressLine2}</p>
              )}
              <p>
                {order.shippingAddress.city}, {order.shippingAddress.state}{' '}
                {order.shippingAddress.postalCode} ({order.shippingAddress.country})
              </p>
              <p className="font-mono pt-1">{order.shippingAddress.recipientPhone}</p>
            </CardContent>
          </Card>
        </div>
      </div>
    </main>
  );
}

export function OrderDetailClient({ orderId }: { orderId: string }) {
  return (
    <RequireAuth>
      <OrderDetailContent orderId={orderId} />
    </RequireAuth>
  );
}
