'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { RequireAuth } from '@/components/RequireAuth';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card';
import { ApiClientError, apiClient } from '@/lib/api-client';
import { formatCurrency } from '@/lib/format';

function CartContent() {
  const { cart, setCart, refreshCart } = useAuth();
  const [loading, setLoading] = useState(cart === null);
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadCart = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const latest = await refreshCart();
      if (!latest) {
        // Handled cleanly if empty or session expired
      }
    } catch (err) {
      setErrorMessage(
        err instanceof ApiClientError ? err.message : 'Unable to load shopping cart.'
      );
    } finally {
      setLoading(false);
    }
  }, [refreshCart]);

  useEffect(() => {
    let cancelled = false;
    refreshCart()
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof ApiClientError ? err.message : 'Unable to load shopping cart.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshCart]);

  const handleUpdateQty = async (itemId: string, nextQuantity: number) => {
    setMutatingId(itemId);
    setErrorMessage(null);
    try {
      const updated = await apiClient.cart.updateItemQuantity(itemId, nextQuantity);
      setCart(updated);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiClientError ? err.message : 'Could not update quantity.'
      );
    } finally {
      setMutatingId(null);
    }
  };

  const handleRemoveItem = async (itemId: string) => {
    setMutatingId(itemId);
    setErrorMessage(null);
    try {
      const updated = await apiClient.cart.removeItem(itemId);
      setCart(updated);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiClientError ? err.message : 'Could not remove item.'
      );
    } finally {
      setMutatingId(null);
    }
  };

  const handleClearCart = async () => {
    setClearing(true);
    setErrorMessage(null);
    try {
      const cleared = await apiClient.cart.clear();
      setCart(cleared);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiClientError ? err.message : 'Could not clear cart.'
      );
    } finally {
      setClearing(false);
    }
  };

  const items = cart?.items ?? [];
  const hasUnavailable = items.some((item) => !item.isAvailable);

  return (
    <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 sm:px-6 sm:py-14">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-[var(--nexora-border)] pb-6">
        <div className="space-y-1.5">
          <Badge variant="teal">Active Cart</Badge>
          <h1 className="font-serif text-3xl sm:text-4xl text-[var(--nexora-fg)]">
            Your Shopping Cart
          </h1>
        </div>
        {items.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void handleClearCart()}
            disabled={clearing || mutatingId !== null}
          >
            {clearing ? 'Clearing...' : 'Clear Cart'}
          </Button>
        )}
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="mb-6 flex items-center justify-between gap-3 rounded-lg border border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)] px-4 py-3 text-xs text-[var(--nexora-fg)]"
        >
          <span>{errorMessage}</span>
          <Button variant="outline" size="sm" onClick={() => void loadCart()}>
            Refresh
          </Button>
        </div>
      )}

      {loading ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-[var(--nexora-fg-muted)]">
            Loading cart items...
          </CardContent>
        </Card>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-14 text-center">
            <Badge variant="outline">Empty</Badge>
            <h2 className="font-serif text-2xl text-[var(--nexora-fg)]">Your cart is empty</h2>
            <p className="text-sm text-[var(--nexora-fg-muted)]">
              Explore the NEXORA catalog to select studio hardware and accessories.
            </p>
            <Link
              href="/"
              className="inline-flex h-10 items-center rounded-lg bg-[var(--nexora-accent)] px-5 text-sm font-medium text-[var(--nexora-accent-fg)] hover:bg-[var(--nexora-accent-hover)] transition-colors"
            >
              Browse Catalog
            </Link>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-8 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-8">
            {items.map((item) => {
              const busy = mutatingId === item.id || clearing;
              const maxQty = Math.min(99, Math.max(1, item.availableStock));
              return (
                <Card key={item.id}>
                  <CardContent className="flex flex-col gap-4 pt-6 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-serif text-xl text-[var(--nexora-fg)]">
                          {item.productName}
                        </h2>
                        {!item.isAvailable && (
                          <Badge variant="sand">
                            Only {item.availableStock} left
                          </Badge>
                        )}
                      </div>
                      <p className="text-xs text-[var(--nexora-fg-muted)]">
                        {item.variantName} ·{' '}
                        <span className="font-mono">{item.sku}</span>
                      </p>
                      <p className="font-mono text-xs text-[var(--nexora-fg-muted)]">
                        Unit: {formatCurrency(item.unitPrice)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-4 sm:justify-end">
                      <div className="inline-flex items-center rounded-lg border border-[var(--nexora-border-strong)] bg-[var(--nexora-surface)]">
                        <button
                          type="button"
                          onClick={() => void handleUpdateQty(item.id, item.quantity - 1)}
                          disabled={busy || item.quantity <= 1}
                          aria-label={`Decrease quantity for ${item.productName}`}
                          className="h-8 w-8 text-sm font-medium disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
                        >
                          −
                        </button>
                        <span className="w-9 text-center font-mono text-xs">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleUpdateQty(item.id, item.quantity + 1)}
                          disabled={busy || item.quantity >= maxQty}
                          aria-label={`Increase quantity for ${item.productName}`}
                          className="h-8 w-8 text-sm font-medium disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
                        >
                          +
                        </button>
                      </div>

                      <div className="text-right min-w-[90px]">
                        <p className="font-mono text-sm font-semibold text-[var(--nexora-fg)]">
                          {formatCurrency(item.lineTotal)}
                        </p>
                      </div>

                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void handleRemoveItem(item.id)}
                        disabled={busy}
                        aria-label={`Remove ${item.productName}`}
                      >
                        Remove
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="lg:col-span-4">
            <Card>
              <CardHeader>
                <CardTitle className="font-serif text-2xl font-normal">
                  Order Summary
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex justify-between text-sm">
                  <span className="text-[var(--nexora-fg-muted)]">
                    Items ({cart?.totalQuantity ?? 0})
                  </span>
                  <span className="font-mono font-semibold text-[var(--nexora-fg)]">
                    {formatCurrency(cart?.subtotal ?? '0.00')}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-[var(--nexora-fg-muted)]">
                  Shipping (₹99, waived at ₹999+) and 18% tax are computed authoritatively by the server at checkout.
                </p>

                {hasUnavailable && (
                  <p
                    role="alert"
                    className="rounded-lg border border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)] px-3 py-2 text-xs text-[var(--nexora-fg)]"
                  >
                    Adjust quantities of items marked with limited stock before proceeding to checkout.
                  </p>
                )}

                {hasUnavailable ? (
                  <Button variant="primary" size="lg" className="w-full" disabled>
                    Proceed to Checkout
                  </Button>
                ) : (
                  <Link
                    href="/checkout"
                    className="inline-flex h-11 w-full items-center justify-center rounded-lg bg-[var(--nexora-accent)] px-6 text-sm font-medium text-[var(--nexora-accent-fg)] shadow-xs transition-colors hover:bg-[var(--nexora-accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
                  >
                    Proceed to Checkout
                  </Link>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </main>
  );
}

export default function CartPage() {
  return (
    <RequireAuth>
      <CartContent />
    </RequireAuth>
  );
}
