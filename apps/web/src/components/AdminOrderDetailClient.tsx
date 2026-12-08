'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { getAllowedAdminOrderTransitions } from '@/lib/admin-order-rules';
import { ApiClientError, apiClient } from '@/lib/api-client';
import type { AdminOrderDetailView, AdminOrderTargetStatus } from '@/lib/api-types';
import { formatCurrency, formatDateTime } from '@/lib/format';

export function AdminOrderDetailClient({ orderId }: { orderId: string }) {
  const [order, setOrder] = useState<AdminOrderDetailView | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [updating, setUpdating] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiClient.admin
      .getOrder(orderId)
      .then((res) => {
        if (!cancelled) {
          setOrder(res);
          setErrorMessage(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof ApiClientError ? err.message : 'Unable to fetch order details.'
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

  const handleStatusUpdate = async (targetStatus: AdminOrderTargetStatus) => {
    if (!order) return;
    setUpdating(true);
    setFeedback(null);
    try {
      const updated = await apiClient.admin.updateOrderStatus(order.id, {
        status: targetStatus,
        note: note.trim() || undefined,
      });
      const refreshed = await apiClient.admin.getOrder(order.id);
      setOrder(refreshed);
      setNote('');
      setFeedback({
        kind: 'ok',
        text: `Order ${updated.orderNumber} transitioned to ${updated.status}.`,
      });
    } catch (err) {
      setFeedback({
        kind: 'err',
        text: err instanceof ApiClientError ? err.message : 'Status update failed.',
      });
    } finally {
      setUpdating(false);
    }
  };

  if (loading) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-[var(--nexora-fg-muted)]">
          Loading order details...
        </CardContent>
      </Card>
    );
  }

  if (errorMessage || !order) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
          <Badge variant="sand">Unavailable</Badge>
          <p className="text-sm">{errorMessage ?? 'Order not found.'}</p>
          <Link
            href="/admin/orders"
            className="inline-flex h-9 items-center rounded-lg border border-[var(--nexora-border-strong)] px-4 text-xs font-medium"
          >
            ← Back to Orders
          </Link>
        </CardContent>
      </Card>
    );
  }

  const allowedTransitions = getAllowedAdminOrderTransitions(order.status);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--nexora-border)] pb-5">
        <div className="space-y-1.5">
          <Link
            href="/admin/orders"
            className="text-xs font-medium text-[var(--nexora-fg-muted)] hover:text-[var(--nexora-fg)]"
          >
            ← All Admin Orders
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-serif text-3xl text-[var(--nexora-fg)]">{order.orderNumber}</h1>
            <Badge
              variant={
                order.status === 'CONFIRMED' || order.status === 'DELIVERED'
                  ? 'teal'
                  : order.status === 'PENDING_PAYMENT'
                    ? 'sand'
                    : 'outline'
              }
            >
              {order.status}
            </Badge>
            {order.cancellationReason && (
              <Badge variant="outline">{order.cancellationReason}</Badge>
            )}
          </div>
          <p className="font-mono text-xs text-[var(--nexora-fg-muted)]">
            Created {formatDateTime(order.createdAt)}
            {order.confirmedAt ? ` · Confirmed ${formatDateTime(order.confirmedAt)}` : ''}
            {order.cancelledAt ? ` · Cancelled ${formatDateTime(order.cancelledAt)}` : ''}
          </p>
        </div>
      </div>

      {/* Transition Panel */}
      <Card>
        <CardHeader>
          <CardTitle className="font-serif text-xl font-normal">Status Transitions</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {allowedTransitions.length === 0 ? (
            <p className="text-xs text-[var(--nexora-fg-muted)]">
              Order is in terminal state <span className="font-mono">{order.status}</span>; no further transitions are permitted.
            </p>
          ) : (
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <div className="flex-1 space-y-1">
                <label htmlFor="admin-order-note" className="text-xs font-medium">
                  Audit note (optional)
                </label>
                <Input
                  id="admin-order-note"
                  maxLength={500}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Warehouse dispatch reference or cancellation reason"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                {allowedTransitions.map((target) => (
                  <Button
                    key={target}
                    variant={target === 'CANCELLED' ? 'outline' : 'primary'}
                    disabled={updating}
                    onClick={() => void handleStatusUpdate(target)}
                  >
                    {updating
                      ? 'Updating...'
                      : target === 'CANCELLED'
                        ? 'Cancel Order'
                        : `Advance to ${target}`}
                  </Button>
                ))}
              </div>
            </div>
          )}

          {feedback && (
            <p
              role="status"
              className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                feedback.kind === 'ok'
                  ? 'border-[var(--nexora-accent-border)] bg-[var(--nexora-accent-soft)]'
                  : 'border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)]'
              }`}
            >
              {feedback.text}
            </p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="min-w-0 space-y-6 lg:col-span-7">
          {/* Items */}
          <Card>
            <CardHeader>
              <CardTitle className="font-serif text-xl font-normal">Line Items</CardTitle>
            </CardHeader>
            <CardContent className="divide-y divide-[var(--nexora-border)]">
              {order.items.map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0 text-sm"
                >
                  <div>
                    <p className="font-medium text-[var(--nexora-fg)]">{item.productName}</p>
                    <p className="text-xs text-[var(--nexora-fg-muted)]">
                      {item.variantName} · <span className="font-mono">{item.sku}</span>
                    </p>
                    <p className="font-mono text-xs text-[var(--nexora-fg-muted)]">
                      {formatCurrency(item.unitPrice, order.currency)} × {item.quantity}
                    </p>
                  </div>
                  <span className="font-mono font-semibold">
                    {formatCurrency(item.lineTotal, order.currency)}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>

          {/* Payments */}
          <Card>
            <CardHeader>
              <CardTitle className="font-serif text-xl font-normal">Payment Records</CardTitle>
            </CardHeader>
            <CardContent>
              {order.payments.length === 0 ? (
                <p className="text-xs text-[var(--nexora-fg-muted)]">
                  No payment gateway orders initialized for this order yet.
                </p>
              ) : (
                <div className="space-y-3">
                  {order.payments.map((pay) => (
                    <div
                      key={pay.id}
                      className="rounded-lg border border-[var(--nexora-border)] bg-[var(--nexora-surface-muted)] p-3.5 text-xs space-y-1.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge variant={pay.status === 'SUCCEEDED' ? 'teal' : 'sand'}>
                            {pay.status}
                          </Badge>
                          <Badge variant="outline">{pay.settlementRole}</Badge>
                        </div>
                        <span className="font-mono font-semibold">
                          {formatCurrency(pay.amount, pay.currency)}
                        </span>
                      </div>
                      <p className="font-mono text-[11px] text-[var(--nexora-fg-muted)]">
                        Provider: {pay.provider} · Order ID: {pay.providerOrderId ?? '—'} · Payment ID:{' '}
                        {pay.providerPaymentId ?? '—'}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-6 lg:col-span-5">
          {/* Totals */}
          <Card>
            <CardHeader>
              <CardTitle className="font-serif text-xl font-normal">Order Totals</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-[var(--nexora-fg-muted)]">Subtotal</span>
                <span className="font-mono">{formatCurrency(order.subtotal, order.currency)}</span>
              </div>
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

          {/* Customer */}
          <Card>
            <CardHeader>
              <CardTitle className="font-serif text-xl font-normal">Customer</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-xs">
              <p className="text-sm font-medium text-[var(--nexora-fg)]">{order.customer.name}</p>
              <p className="text-[var(--nexora-fg-muted)]">{order.customer.email}</p>
              <p className="font-mono text-[11px] text-[var(--nexora-fg-muted)]">
                ID: {order.customer.id}
              </p>
            </CardContent>
          </Card>

          {/* Delivery Snapshot */}
          <Card>
            <CardHeader>
              <CardTitle className="font-serif text-xl font-normal">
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
    </div>
  );
}
