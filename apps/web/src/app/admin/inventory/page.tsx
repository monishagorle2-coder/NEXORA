'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { ApiClientError, apiClient } from '@/lib/api-client';
import type {
  AdminStockReceiptResult,
  PublicProductSummaryView,
  PublicProductVariantSummary,
} from '@/lib/api-types';
import { formatCurrency } from '@/lib/format';

export default function AdminInventoryPage() {
  const [products, setProducts] = useState<PublicProductSummaryView[]>([]);
  const [expandedVariants, setExpandedVariants] = useState<
    Record<string, PublicProductVariantSummary[]>
  >({});
  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Stock receipt form state
  const [selectedVariantId, setSelectedVariantId] = useState('');
  const [selectedLabel, setSelectedLabel] = useState('');
  const [quantity, setQuantity] = useState('10');
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [receiptResult, setReceiptResult] = useState<AdminStockReceiptResult | null>(null);
  const [receiptError, setReceiptError] = useState<string | null>(null);

  const loadProducts = useCallback(async () => {
    const res = await apiClient.catalog.listProducts({ page: 1, limit: 50 });
    return res.items;
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadProducts()
      .then((items) => {
        if (cancelled) return;
        setProducts(items);
        if (items[0] && !selectedVariantId) {
          setSelectedVariantId(items[0].defaultVariant.id);
          setSelectedLabel(`${items[0].name} — ${items[0].defaultVariant.sku}`);
        }
        setErrorMessage(null);
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof ApiClientError ? err.message : 'Unable to fetch product inventory.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadProducts, selectedVariantId]);

  const handleLoadVariants = async (product: PublicProductSummaryView) => {
    try {
      const detail = await apiClient.catalog.getProductBySlug(product.slug);
      setExpandedVariants((prev) => ({ ...prev, [product.id]: detail.variants }));
    } catch {
      // Leave current default variant row intact
    }
  };

  const handleSelectForReceipt = (
    productName: string,
    variant: PublicProductVariantSummary
  ) => {
    setSelectedVariantId(variant.id);
    setSelectedLabel(`${productName} — ${variant.name} (${variant.sku})`);
    setReceiptError(null);
    setReceiptResult(null);
  };

  const handleSubmitReceipt = async (e: FormEvent) => {
    e.preventDefault();
    setReceiptError(null);
    setReceiptResult(null);

    const parsedQty = Number(quantity);
    if (!selectedVariantId.trim()) {
      setReceiptError('Select a variant or enter a variant UUID.');
      return;
    }
    if (!Number.isInteger(parsedQty) || parsedQty < 1) {
      setReceiptError('Receipt quantity must be an integer >= 1.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiClient.admin.recordStockReceipt(selectedVariantId.trim(), {
        quantity: parsedQty,
        note: note.trim() || undefined,
      });
      setReceiptResult(res);
      setNote('');

      const freshProducts = await loadProducts();
      setProducts(freshProducts);

      setExpandedVariants((prev) => {
        const next: Record<string, PublicProductVariantSummary[]> = {};
        for (const [pid, vars] of Object.entries(prev)) {
          next[pid] = vars.map((v) =>
            v.id === res.variantId ? { ...v, availableStock: res.availableStock } : v
          );
        }
        return next;
      });
    } catch (err) {
      setReceiptError(
        err instanceof ApiClientError ? err.message : 'Failed to record stock receipt.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-[var(--nexora-border)] pb-5 space-y-2">
        <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--nexora-fg-muted)]">
          Ledger-Backed Stock Control
        </p>
        <h1 className="font-serif text-3xl sm:text-4xl text-[var(--nexora-fg)]">
          Inventory &amp; Stock Receipts
        </h1>
        <p className="max-w-2xl text-xs leading-relaxed text-[var(--nexora-fg-muted)]">
          NEXORA never overwrites stock counts directly. Recording a stock receipt atomically increments{' '}
          <span className="font-mono">onHand</span> inventory and appends a{' '}
          <span className="font-mono">RECEIPT</span> movement in the stock ledger.
        </p>
      </div>

      {/* Record Stock Receipt Form */}
      <Card>
        <CardHeader>
          <CardTitle className="font-serif text-2xl font-normal">Record Stock Receipt</CardTitle>
          <CardDescription>
            Increases on-hand inventory (`POST /api/v1/admin/inventory/:variantId/receipt`).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmitReceipt} className="grid gap-4 sm:grid-cols-12">
            <div className="space-y-1 sm:col-span-5">
              <label htmlFor="receipt-variant-id" className="text-xs font-medium">
                Variant UUID {selectedLabel ? `(${selectedLabel})` : ''}
              </label>
              <Input
                id="receipt-variant-id"
                required
                value={selectedVariantId}
                onChange={(e) => {
                  setSelectedVariantId(e.target.value);
                  setSelectedLabel('');
                }}
                placeholder="Select from table below or paste Variant UUID"
              />
            </div>

            <div className="space-y-1 sm:col-span-2">
              <label htmlFor="receipt-qty" className="text-xs font-medium">
                Quantity (+)
              </label>
              <Input
                id="receipt-qty"
                type="number"
                step="1"
                min="1"
                required
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
              />
            </div>

            <div className="space-y-1 sm:col-span-5">
              <label htmlFor="receipt-note" className="text-xs font-medium">
                Reference / Reason (optional)
              </label>
              <Input
                id="receipt-note"
                maxLength={500}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="PO-2026-104 supplier restock"
              />
            </div>

            {receiptError && (
              <p
                role="alert"
                className="sm:col-span-12 rounded-lg border border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)] px-3.5 py-2.5 text-xs"
              >
                {receiptError}
              </p>
            )}

            {receiptResult && (
              <div
                role="status"
                className="sm:col-span-12 rounded-lg border border-[var(--nexora-accent-border)] bg-[var(--nexora-accent-soft)] px-4 py-3 text-xs space-y-1"
              >
                <p className="font-medium text-[var(--nexora-fg)]">
                  Stock receipt recorded (Movement{' '}
                  <span className="font-mono">{receiptResult.movementId}</span>).
                </p>
                <p className="font-mono text-[11px] text-[var(--nexora-fg-muted)]">
                  onHand: {receiptResult.onHand} · reserved: {receiptResult.reserved} · available:{' '}
                  {receiptResult.availableStock}
                </p>
              </div>
            )}

            <div className="sm:col-span-12">
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? 'Recording Receipt...' : 'Add Stock Receipt'}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* Active Products Stock Table */}
      <Card>
        <CardHeader>
          <CardTitle className="font-serif text-2xl font-normal">
            Current Active Inventory
          </CardTitle>
        </CardHeader>
        <CardContent>
          {errorMessage && (
            <p role="alert" className="mb-4 text-xs text-[var(--nexora-sand-ink)]">
              {errorMessage}
            </p>
          )}

          {loading ? (
            <p className="py-6 text-sm text-[var(--nexora-fg-muted)]">Loading inventory...</p>
          ) : products.length === 0 ? (
            <p className="py-6 text-sm text-[var(--nexora-fg-muted)]">
              No active products available.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--nexora-border)] font-mono uppercase tracking-wider text-[10px] text-[var(--nexora-fg-muted)]">
                    <th className="py-2.5 pr-3">Product / Variant</th>
                    <th className="py-2.5 pr-3">SKU</th>
                    <th className="py-2.5 pr-3">Price</th>
                    <th className="py-2.5 pr-3">Available Stock</th>
                    <th className="py-2.5">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--nexora-border)]">
                  {products.map((product) => {
                    const variants = expandedVariants[product.id] ?? [product.defaultVariant];
                    return variants.map((variant, idx) => (
                      <tr key={variant.id}>
                        <td className="py-3 pr-3">
                          <div className="font-medium text-[var(--nexora-fg)]">
                            {idx === 0 ? product.name : `↳ ${variant.name}`}
                          </div>
                          <div className="text-[11px] text-[var(--nexora-fg-muted)]">
                            {variant.name}
                            {variant.isDefault ? ' (Default)' : ''}
                          </div>
                        </td>
                        <td className="py-3 pr-3 font-mono">{variant.sku}</td>
                        <td className="py-3 pr-3 font-mono">{formatCurrency(variant.price)}</td>
                        <td className="py-3 pr-3">
                          <Badge variant={variant.availableStock > 5 ? 'teal' : 'sand'}>
                            {variant.availableStock} available
                          </Badge>
                        </td>
                        <td className="py-3">
                          <div className="flex flex-wrap gap-2">
                            <Button
                              variant={selectedVariantId === variant.id ? 'primary' : 'outline'}
                              size="sm"
                              onClick={() => handleSelectForReceipt(product.name, variant)}
                            >
                              Receive Stock
                            </Button>
                            {idx === 0 && !expandedVariants[product.id] && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => void handleLoadVariants(product)}
                              >
                                All Variants
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ));
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
