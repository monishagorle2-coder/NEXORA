'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardEyebrow, CardHeader, CardTitle } from '@/components/ui/Card';
import { ApiClientError, apiClient } from '@/lib/api-client';
import type { AdminOrderSummaryView, PublicProductSummaryView } from '@/lib/api-types';
import { formatCurrency, formatDateTime } from '@/lib/format';

interface OverviewData {
  totalOrders: number;
  confirmedOrders: number;
  pendingOrders: number;
  activeProductsCount: number;
  activeCategoriesCount: number;
  recentOrders: AdminOrderSummaryView[];
  lowStockProducts: PublicProductSummaryView[];
}

export default function AdminOverviewPage() {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fetchOverview = useCallback(async () => {
    const [recentOrdersRes, confirmedRes, pendingRes, productsRes, categoriesRes] =
      await Promise.all([
        apiClient.admin.listOrders({ page: 1, limit: 8 }),
        apiClient.admin.listOrders({ status: 'CONFIRMED', page: 1, limit: 1 }),
        apiClient.admin.listOrders({ status: 'PENDING_PAYMENT', page: 1, limit: 1 }),
        apiClient.catalog.listProducts({ page: 1, limit: 50 }),
        apiClient.catalog.listCategories(),
      ]);

    const lowStockProducts = productsRes.items
      .filter((item) => item.defaultVariant.availableStock <= 5)
      .slice(0, 6);

    return {
      totalOrders: recentOrdersRes.pagination.total,
      confirmedOrders: confirmedRes.pagination.total,
      pendingOrders: pendingRes.pagination.total,
      activeProductsCount: productsRes.pagination.total,
      activeCategoriesCount: categoriesRes.length,
      recentOrders: recentOrdersRes.items,
      lowStockProducts,
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchOverview()
      .then((res) => {
        if (!cancelled) {
          setData(res);
          setErrorMessage(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof ApiClientError ? err.message : 'Unable to load admin overview.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [fetchOverview]);

  const handleRetry = () => {
    setLoading(true);
    setErrorMessage(null);
    fetchOverview()
      .then((res) => setData(res))
      .catch((err) =>
        setErrorMessage(
          err instanceof ApiClientError ? err.message : 'Unable to load admin overview.'
        )
      )
      .finally(() => setLoading(false));
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--nexora-border)] pb-5">
        <div className="space-y-1">
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--nexora-fg-muted)]">
            Live Operations Snapshot
          </p>
          <h1 className="font-serif text-3xl sm:text-4xl text-[var(--nexora-fg)]">
            Dashboard Overview
          </h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/admin/products"
            className="inline-flex h-9 items-center rounded-lg bg-[var(--nexora-accent)] px-4 text-xs font-medium text-[var(--nexora-accent-fg)] hover:bg-[var(--nexora-accent-hover)] transition-colors"
          >
            + Add Product
          </Link>
          <Link
            href="/admin/inventory"
            className="inline-flex h-9 items-center rounded-lg border border-[var(--nexora-border-strong)] px-4 text-xs font-medium text-[var(--nexora-fg)] hover:border-[var(--nexora-accent-ink)] transition-colors"
          >
            Receive Stock
          </Link>
        </div>
      </div>

      {errorMessage && (
        <Card className="border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)]">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 pt-6">
            <p className="text-xs text-[var(--nexora-fg)]">{errorMessage}</p>
            <Button variant="outline" size="sm" onClick={handleRetry}>
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Card key={i} className="animate-pulse">
              <CardContent className="pt-6 space-y-2">
                <div className="h-3 w-20 rounded bg-[var(--nexora-surface-muted)]" />
                <div className="h-8 w-16 rounded bg-[var(--nexora-surface-muted)]" />
              </CardContent>
            </Card>
          ))}
        </div>
      ) : (
        data && (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Card>
                <CardHeader className="pb-1">
                  <CardEyebrow>Total Orders</CardEyebrow>
                </CardHeader>
                <CardContent>
                  <p className="font-mono text-3xl font-semibold text-[var(--nexora-fg)]">
                    {data.totalOrders}
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-1">
                  <CardEyebrow>Confirmed Orders</CardEyebrow>
                </CardHeader>
                <CardContent>
                  <p className="font-mono text-3xl font-semibold text-[var(--nexora-accent-ink)]">
                    {data.confirmedOrders}
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-1">
                  <CardEyebrow>Awaiting Payment</CardEyebrow>
                </CardHeader>
                <CardContent>
                  <p className="font-mono text-3xl font-semibold text-[var(--nexora-sand-ink)]">
                    {data.pendingOrders}
                  </p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-1">
                  <CardEyebrow>Active Catalog</CardEyebrow>
                </CardHeader>
                <CardContent>
                  <p className="font-mono text-3xl font-semibold text-[var(--nexora-fg)]">
                    {data.activeProductsCount}
                  </p>
                  <p className="mt-1 text-xs text-[var(--nexora-fg-muted)]">
                    Across {data.activeCategoriesCount} active categories
                  </p>
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-6 lg:grid-cols-12">
              <Card className="min-w-0 lg:col-span-8">
                <CardHeader className="flex-row items-center justify-between">
                  <CardTitle className="font-serif text-2xl font-normal">
                    Recent Orders
                  </CardTitle>
                  <Link
                    href="/admin/orders"
                    className="text-xs font-medium text-[var(--nexora-accent-ink)] hover:underline"
                  >
                    View all →
                  </Link>
                </CardHeader>
                <CardContent>
                  {data.recentOrders.length === 0 ? (
                    <p className="py-6 text-sm text-[var(--nexora-fg-muted)]">
                      No orders have been placed yet.
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs">
                        <thead>
                          <tr className="border-b border-[var(--nexora-border)] font-mono uppercase tracking-wider text-[10px] text-[var(--nexora-fg-muted)]">
                            <th className="py-2.5 pr-3">Order</th>
                            <th className="py-2.5 pr-3">Customer</th>
                            <th className="py-2.5 pr-3">Status</th>
                            <th className="py-2.5 pr-3">Total</th>
                            <th className="py-2.5">Created</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--nexora-border)]">
                          {data.recentOrders.map((order) => (
                            <tr key={order.id}>
                              <td className="py-3 pr-3 font-mono font-medium">
                                <Link
                                  href={`/admin/orders/${encodeURIComponent(order.id)}`}
                                  className="text-[var(--nexora-accent-ink)] hover:underline"
                                >
                                  {order.orderNumber}
                                </Link>
                              </td>
                              <td className="py-3 pr-3">
                                <div className="font-medium text-[var(--nexora-fg)]">
                                  {order.customerName}
                                </div>
                                <div className="text-[var(--nexora-fg-muted)]">
                                  {order.customerEmail}
                                </div>
                              </td>
                              <td className="py-3 pr-3">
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
                              </td>
                              <td className="py-3 pr-3 font-mono font-medium">
                                {formatCurrency(order.grandTotal, order.currency)}
                              </td>
                              <td className="py-3 font-mono text-[var(--nexora-fg-muted)]">
                                {formatDateTime(order.createdAt)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </CardContent>
              </Card>

              <Card className="min-w-0 lg:col-span-4">
                <CardHeader className="flex-row items-center justify-between">
                  <CardTitle className="font-serif text-2xl font-normal">
                    Low Stock Alerts
                  </CardTitle>
                  <Link
                    href="/admin/inventory"
                    className="text-xs font-medium text-[var(--nexora-accent-ink)] hover:underline"
                  >
                    Manage →
                  </Link>
                </CardHeader>
                <CardContent>
                  {data.lowStockProducts.length === 0 ? (
                    <p className="py-4 text-xs text-[var(--nexora-fg-muted)]">
                      All active default variants have more than 5 units available.
                    </p>
                  ) : (
                    <ul className="divide-y divide-[var(--nexora-border)] text-xs">
                      {data.lowStockProducts.map((item) => (
                        <li key={item.id} className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                          <div className="min-w-0">
                            <p className="truncate font-medium text-[var(--nexora-fg)]">
                              {item.name}
                            </p>
                            <p className="font-mono text-[10px] text-[var(--nexora-fg-muted)]">
                              {item.defaultVariant.sku}
                            </p>
                          </div>
                          <Badge variant="sand">
                            {item.defaultVariant.availableStock} left
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
            </div>
          </>
        )
      )}
    </div>
  );
}
