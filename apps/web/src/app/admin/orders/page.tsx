'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent } from '@/components/ui/Card';
import { Select } from '@/components/ui/Input';
import { getAllowedAdminOrderTransitions } from '@/lib/admin-order-rules';
import { ApiClientError, apiClient } from '@/lib/api-client';
import type { AdminOrderListResult, AdminOrderTargetStatus } from '@/lib/api-types';
import { formatCurrency, formatDateTime } from '@/lib/format';

const ORDER_STATUS_FILTERS = [
  '',
  'PENDING_PAYMENT',
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
  'REFUNDED',
] as const;

export default function AdminOrdersPage() {
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<AdminOrderListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null
  );

  const loadOrders = useCallback(async (status: string, targetPage: number) => {
    return apiClient.admin.listOrders({
      status: status || undefined,
      page: targetPage,
      limit: 15,
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadOrders(statusFilter, page)
      .then((res) => {
        if (!cancelled) {
          setResult(res);
          setErrorMessage(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof ApiClientError ? err.message : 'Unable to load admin orders.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [statusFilter, page, loadOrders]);

  const handleTransition = async (orderId: string, nextStatus: AdminOrderTargetStatus) => {
    setUpdatingId(orderId);
    setActionFeedback(null);
    try {
      const updated = await apiClient.admin.updateOrderStatus(orderId, { status: nextStatus });
      setActionFeedback({
        kind: 'ok',
        text: `Order ${updated.orderNumber} transitioned to ${updated.status}.`,
      });
      const refreshed = await loadOrders(statusFilter, page);
      setResult(refreshed);
    } catch (err) {
      setActionFeedback({
        kind: 'err',
        text: err instanceof ApiClientError ? err.message : 'Order transition failed.',
      });
    } finally {
      setUpdatingId(null);
    }
  };

  const items = result?.items ?? [];
  const pagination = result?.pagination;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--nexora-border)] pb-5">
        <div className="space-y-1">
          <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--nexora-fg-muted)]">
            Fulfillment Pipeline
          </p>
          <h1 className="font-serif text-3xl sm:text-4xl text-[var(--nexora-fg)]">
            Order Management
          </h1>
        </div>

        <div className="flex items-center gap-3">
          <label
            htmlFor="admin-order-status-filter"
            className="font-mono text-xs uppercase tracking-wider text-[var(--nexora-fg-muted)]"
          >
            Status
          </label>
          <Select
            id="admin-order-status-filter"
            value={statusFilter}
            onChange={(e) => {
              setPage(1);
              setStatusFilter(e.target.value);
            }}
            className="w-48"
          >
            {ORDER_STATUS_FILTERS.map((st) => (
              <option key={st || 'ALL'} value={st}>
                {st || 'All statuses'}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {actionFeedback && (
        <p
          role="status"
          className={`rounded-lg border px-4 py-3 text-xs ${
            actionFeedback.kind === 'ok'
              ? 'border-[var(--nexora-accent-border)] bg-[var(--nexora-accent-soft)]'
              : 'border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)]'
          }`}
        >
          {actionFeedback.text}
        </p>
      )}

      {errorMessage && (
        <Card className="border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)]">
          <CardContent className="pt-6 text-xs text-[var(--nexora-fg)]">
            {errorMessage}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardContent className="pt-6 space-y-5">
          {loading ? (
            <p className="py-8 text-center text-sm text-[var(--nexora-fg-muted)]">
              Loading orders...
            </p>
          ) : items.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--nexora-fg-muted)]">
              No orders match the selected filter.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--nexora-border)] font-mono uppercase tracking-wider text-[10px] text-[var(--nexora-fg-muted)]">
                    <th className="py-2.5 pr-3">Order</th>
                    <th className="py-2.5 pr-3">Customer</th>
                    <th className="py-2.5 pr-3">Items</th>
                    <th className="py-2.5 pr-3">Total</th>
                    <th className="py-2.5 pr-3">Status</th>
                    <th className="py-2.5 pr-3">Created</th>
                    <th className="py-2.5">Allowed Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--nexora-border)]">
                  {items.map((order) => {
                    const allowed = getAllowedAdminOrderTransitions(order.status);
                    const busy = updatingId === order.id;
                    return (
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
                        <td className="py-3 pr-3 font-mono">{order.itemCount}</td>
                        <td className="py-3 pr-3 font-mono font-medium">
                          {formatCurrency(order.grandTotal, order.currency)}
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
                        <td className="py-3 pr-3 font-mono text-[var(--nexora-fg-muted)]">
                          {formatDateTime(order.createdAt)}
                        </td>
                        <td className="py-3">
                          <div className="flex flex-wrap gap-1.5">
                            <Link
                              href={`/admin/orders/${encodeURIComponent(order.id)}`}
                              className="inline-flex h-8 items-center rounded-md border border-[var(--nexora-border-strong)] px-2.5 text-xs font-medium hover:border-[var(--nexora-accent-ink)]"
                            >
                              Inspect
                            </Link>
                            {allowed.map((nextStatus) => (
                              <Button
                                key={nextStatus}
                                variant={nextStatus === 'CANCELLED' ? 'outline' : 'primary'}
                                size="sm"
                                disabled={busy}
                                onClick={() => void handleTransition(order.id, nextStatus)}
                              >
                                {nextStatus === 'CANCELLED' ? 'Cancel' : `→ ${nextStatus}`}
                              </Button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {pagination && pagination.totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-[var(--nexora-border)] pt-4">
              <span className="font-mono text-xs text-[var(--nexora-fg-muted)]">
                Page {pagination.page} of {pagination.totalPages} · {pagination.total} orders
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={pagination.page <= 1}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                  disabled={pagination.page >= pagination.totalPages}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
