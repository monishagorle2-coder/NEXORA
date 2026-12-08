'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { RequireAuth } from '@/components/RequireAuth';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent } from '@/components/ui/Card';
import { ApiClientError, apiClient } from '@/lib/api-client';
import type { OrderView } from '@/lib/api-types';
import { formatCurrency, formatDateTime } from '@/lib/format';
import { describeOrderState } from '@/lib/order-display';

function OrdersListContent() {
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const list = await apiClient.orders.list();
      setOrders(list);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiClientError ? err.message : 'Unable to fetch order history.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    apiClient.orders
      .list()
      .then((list) => {
        if (!cancelled) {
          setOrders(list);
          setErrorMessage(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof ApiClientError ? err.message : 'Unable to fetch order history.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <main id="main-content" className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-6 sm:py-14">
      <div className="mb-8 border-b border-[var(--nexora-border)] pb-6 space-y-1.5">
        <Badge variant="teal">Customer Orders</Badge>
        <h1 className="font-serif text-3xl sm:text-4xl text-[var(--nexora-fg)]">
          Order History
        </h1>
      </div>

      {errorMessage && (
        <Card className="mb-6 border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)]">
          <CardContent className="flex items-center justify-between gap-3 pt-6">
            <p className="text-xs text-[var(--nexora-fg)]">{errorMessage}</p>
            <Button variant="outline" size="sm" onClick={() => void loadOrders()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-[var(--nexora-fg-muted)]">
            Loading orders...
          </CardContent>
        </Card>
      ) : orders.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-14 text-center">
            <Badge variant="outline">No Orders Yet</Badge>
            <h2 className="font-serif text-2xl text-[var(--nexora-fg)]">
              You have not placed an order yet
            </h2>
            <Link
              href="/"
              className="inline-flex h-10 items-center rounded-lg bg-[var(--nexora-accent)] px-5 text-sm font-medium text-[var(--nexora-accent-fg)]"
            >
              Explore Storefront
            </Link>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const paymentInfo = describeOrderState(order);
            const itemCount = order.items.reduce((sum, item) => sum + item.quantity, 0);
            return (
              <Link
                key={order.id}
                href={`/orders/${encodeURIComponent(order.id)}`}
                className="block rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
              >
                <Card className="hover:border-[var(--nexora-accent-border)] transition-colors">
                  <CardContent className="flex flex-col gap-4 pt-6 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-semibold text-[var(--nexora-fg)]">
                          {order.orderNumber}
                        </span>
                        <Badge variant={paymentInfo.variant}>{order.status}</Badge>
                        <Badge variant="outline">{paymentInfo.label}</Badge>
                      </div>
                      <p className="text-xs text-[var(--nexora-fg-muted)]">
                        {itemCount} {itemCount === 1 ? 'item' : 'items'} · Ship to{' '}
                        {order.shippingAddress.recipientName} ({order.shippingAddress.city})
                      </p>
                      {order.confirmedAt && (
                        <p className="font-mono text-[11px] text-[var(--nexora-fg-muted)]">
                          Confirmed {formatDateTime(order.confirmedAt)}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-4 sm:justify-end">
                      <span className="font-mono text-base font-semibold text-[var(--nexora-fg)]">
                        {formatCurrency(order.grandTotal, order.currency)}
                      </span>
                      <span className="text-xs font-medium text-[var(--nexora-accent-ink)]">
                        Details →
                      </span>
                    </div>
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      )}
    </main>
  );
}

export default function OrdersPage() {
  return (
    <RequireAuth>
      <OrdersListContent />
    </RequireAuth>
  );
}
