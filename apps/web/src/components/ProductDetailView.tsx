'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { ProductVisual } from '@/components/ProductVisual';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent } from '@/components/ui/Card';
import { ApiClientError, apiClient } from '@/lib/api-client';
import type { PublicProductDetailView, PublicProductVariantSummary } from '@/lib/api-types';
import { formatCurrency } from '@/lib/format';

export function ProductDetailView({ slug }: { slug: string }) {
  const router = useRouter();
  const { user, setCart } = useAuth();

  const [product, setProduct] = useState<PublicProductDetailView | null>(null);
  const [selectedVariantId, setSelectedVariantId] = useState<string>('');
  const [selectedImageIdx, setSelectedImageIdx] = useState(0);
  const [quantity, setQuantity] = useState(1);

  const [loading, setLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const [adding, setAdding] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [addedSuccess, setAddedSuccess] = useState(false);

  const loadProduct = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    setNotFound(false);
    try {
      const data = await apiClient.catalog.getProductBySlug(slug);
      setProduct(data);
      setSelectedVariantId(data.defaultVariant.id);
      setSelectedImageIdx(0);
      setQuantity(1);
    } catch (err) {
      if (err instanceof ApiClientError && err.statusCode === 404) {
        setNotFound(true);
      } else if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Failed to load product details.');
      }
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    let cancelled = false;
    apiClient.catalog
      .getProductBySlug(slug)
      .then((data) => {
        if (cancelled) return;
        setProduct(data);
        setSelectedVariantId(data.defaultVariant.id);
        setSelectedImageIdx(0);
        setQuantity(1);
        setErrorMessage(null);
        setNotFound(false);
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiClientError && err.statusCode === 404) {
          setNotFound(true);
        } else if (err instanceof ApiClientError) {
          setErrorMessage(err.message);
        } else {
          setErrorMessage('Failed to load product details.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  const selectedVariant: PublicProductVariantSummary | null =
    product?.variants.find((v) => v.id === selectedVariantId) ??
    product?.defaultVariant ??
    null;

  const maxOrderable = selectedVariant ? Math.min(99, Math.max(0, selectedVariant.availableStock)) : 0;

  const handleSelectVariant = (variant: PublicProductVariantSummary) => {
    setSelectedVariantId(variant.id);
    setQuantity(1);
    setAddedSuccess(false);
    setActionError(null);
  };

  const handleAddToCart = async () => {
    if (!product || !selectedVariant) return;
    if (!user) {
      const nextTarget = encodeURIComponent(`/products/${product.slug}`);
      router.push(`/login?next=${nextTarget}`);
      return;
    }

    setAdding(true);
    setActionError(null);
    setAddedSuccess(false);
    try {
      const nextCart = await apiClient.cart.addItem(selectedVariant.id, quantity);
      setCart(nextCart);
      setAddedSuccess(true);
    } catch (err) {
      if (err instanceof ApiClientError && err.statusCode === 401) {
        router.push(`/login?next=${encodeURIComponent(`/products/${product.slug}`)}`);
        return;
      }
      setActionError(
        err instanceof ApiClientError ? err.message : 'Unable to add item to cart.'
      );
    } finally {
      setAdding(false);
    }
  };

  if (loading) {
    return (
      <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-4 py-12 sm:px-6">
        <div className="grid gap-10 lg:grid-cols-12 animate-pulse">
          <div className="aspect-[4/3] rounded-xl bg-[var(--nexora-surface-muted)] lg:col-span-7" />
          <div className="space-y-4 lg:col-span-5">
            <div className="h-4 w-32 rounded bg-[var(--nexora-surface-muted)]" />
            <div className="h-10 w-3/4 rounded bg-[var(--nexora-surface-muted)]" />
            <div className="h-24 w-full rounded bg-[var(--nexora-surface-muted)]" />
          </div>
        </div>
      </main>
    );
  }

  if (notFound) {
    return (
      <main id="main-content" className="mx-auto w-full max-w-3xl flex-1 px-4 py-16 sm:px-6">
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
            <Badge variant="sand">404</Badge>
            <h1 className="font-serif text-3xl text-[var(--nexora-fg)]">Product not found</h1>
            <p className="text-sm text-[var(--nexora-fg-muted)]">
              This item is unavailable or no longer active in the catalog.
            </p>
            <Link
              href="/"
              className="inline-flex h-10 items-center rounded-lg bg-[var(--nexora-accent)] px-5 text-sm font-medium text-[var(--nexora-accent-fg)] hover:bg-[var(--nexora-accent-hover)] transition-colors"
            >
              Return to Storefront
            </Link>
          </CardContent>
        </Card>
      </main>
    );
  }

  if (errorMessage || !product || !selectedVariant) {
    return (
      <main id="main-content" className="mx-auto w-full max-w-3xl flex-1 px-4 py-16 sm:px-6">
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
            <Badge variant="sand">Error</Badge>
            <p className="text-sm text-[var(--nexora-fg)]">{errorMessage ?? 'Unable to display product.'}</p>
            <Button variant="outline" onClick={() => void loadProduct()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      </main>
    );
  }

  const activeImage =
    product.images[selectedImageIdx] ??
    (product.primaryImage
      ? { id: 'primary', imageUrl: product.primaryImage.imageUrl, altText: product.primaryImage.altText, sortOrder: 0 }
      : null);

  const hasDiscount =
    selectedVariant.compareAtPrice !== null &&
    Number(selectedVariant.compareAtPrice) > Number(selectedVariant.price);

  const attrEntries = Object.entries(selectedVariant.attributes ?? {});

  return (
    <main id="main-content" className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 sm:px-6 sm:py-14">
      <nav aria-label="Breadcrumb" className="mb-8 flex items-center gap-2 text-xs text-[var(--nexora-fg-muted)]">
        <Link href="/" className="hover:text-[var(--nexora-fg)] transition-colors">
          Storefront
        </Link>
        <span aria-hidden="true">/</span>
        <span>{product.category.name}</span>
        <span aria-hidden="true">/</span>
        <span className="text-[var(--nexora-fg)] font-medium truncate">{product.name}</span>
      </nav>

      <div className="grid gap-10 lg:grid-cols-12">
        {/* Image Gallery */}
        <div className="space-y-4 lg:col-span-7">
          <ProductVisual
            src={activeImage?.imageUrl}
            alt={activeImage?.altText ?? product.name}
            label={product.name}
            category={product.category.name}
            priority
            className="aspect-[4/3] w-full rounded-xl"
          />

          {product.images.length > 1 && (
            <div className="flex flex-wrap gap-3" role="list" aria-label="Product images">
              {product.images.map((img, idx) => (
                <button
                  key={img.id}
                  type="button"
                  onClick={() => setSelectedImageIdx(idx)}
                  aria-label={`View image ${idx + 1}`}
                  aria-current={idx === selectedImageIdx ? 'true' : undefined}
                  className={`relative h-16 w-20 overflow-hidden rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)] ${
                    idx === selectedImageIdx
                      ? 'border-[var(--nexora-accent-ink)] ring-1 ring-[var(--nexora-accent-ink)]'
                      : 'border-[var(--nexora-border)] opacity-75 hover:opacity-100'
                  }`}
                >
                  <ProductVisual
                    src={img.imageUrl}
                    alt={img.altText ?? `${product.name} ${idx + 1}`}
                    label={product.name}
                    className="h-full w-full border-0"
                  />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Purchase Panel */}
        <div className="space-y-6 lg:col-span-5">
          <div className="space-y-2 border-b border-[var(--nexora-border)] pb-6">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="outline">{product.category.name}</Badge>
              {product.brand && <Badge variant="neutral">{product.brand}</Badge>}
            </div>

            <h1 className="font-serif text-3xl leading-tight tracking-[-0.02em] sm:text-4xl text-[var(--nexora-fg)]">
              {product.name}
            </h1>

            <div className="flex items-baseline gap-3 pt-2">
              <span className="font-mono text-2xl font-semibold text-[var(--nexora-fg)]">
                {formatCurrency(selectedVariant.price)}
              </span>
              {hasDiscount && selectedVariant.compareAtPrice && (
                <span className="font-mono text-sm line-through text-[var(--nexora-fg-muted)]">
                  {formatCurrency(selectedVariant.compareAtPrice)}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Badge variant={maxOrderable > 0 ? 'teal' : 'sand'}>
                {maxOrderable > 0
                  ? `${selectedVariant.availableStock} available`
                  : 'Out of stock'}
              </Badge>
              <span className="font-mono text-xs text-[var(--nexora-fg-muted)]">
                SKU: {selectedVariant.sku}
              </span>
            </div>
          </div>

          {product.description && (
            <p className="text-sm leading-relaxed text-[var(--nexora-fg-muted)]">
              {product.description}
            </p>
          )}

          {/* Variant Selector */}
          <div className="space-y-2.5">
            <p className="font-mono text-xs uppercase tracking-wider text-[var(--nexora-fg-muted)]">
              Configuration
            </p>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Select variant">
              {product.variants.map((variant) => {
                const selected = variant.id === selectedVariant.id;
                return (
                  <button
                    key={variant.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => handleSelectVariant(variant)}
                    className={`rounded-lg border px-3.5 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)] ${
                      selected
                        ? 'border-[var(--nexora-accent-ink)] bg-[var(--nexora-accent-soft)] text-[var(--nexora-fg)]'
                        : 'border-[var(--nexora-border-strong)] bg-[var(--nexora-surface)] text-[var(--nexora-fg-muted)] hover:text-[var(--nexora-fg)]'
                    }`}
                  >
                    <div className="font-medium text-[var(--nexora-fg)]">{variant.name}</div>
                    <div className="font-mono text-[11px] opacity-80">
                      {formatCurrency(variant.price)} · {variant.availableStock > 0 ? `${variant.availableStock} in stock` : 'Sold out'}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {attrEntries.length > 0 && (
            <dl className="grid grid-cols-2 gap-3 rounded-lg border border-[var(--nexora-border)] bg-[var(--nexora-surface)] p-4 text-xs">
              {attrEntries.map(([key, val]) => (
                <div key={key}>
                  <dt className="font-mono uppercase tracking-wider text-[10px] text-[var(--nexora-fg-muted)]">
                    {key}
                  </dt>
                  <dd className="mt-0.5 font-medium text-[var(--nexora-fg)]">{String(val)}</dd>
                </div>
              ))}
            </dl>
          )}

          {/* Quantity & Add to Cart */}
          <div className="space-y-4 pt-2">
            <div className="flex items-center gap-4">
              <span className="font-mono text-xs uppercase tracking-wider text-[var(--nexora-fg-muted)]">
                Quantity
              </span>
              <div className="inline-flex items-center rounded-lg border border-[var(--nexora-border-strong)] bg-[var(--nexora-surface)]">
                <button
                  type="button"
                  onClick={() => setQuantity((q) => Math.max(1, q - 1))}
                  disabled={quantity <= 1 || maxOrderable === 0}
                  aria-label="Decrease quantity"
                  className="h-9 w-9 text-sm font-medium text-[var(--nexora-fg)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
                >
                  −
                </button>
                <span className="w-10 text-center font-mono text-sm" aria-live="polite">
                  {maxOrderable === 0 ? 0 : quantity}
                </span>
                <button
                  type="button"
                  onClick={() => setQuantity((q) => Math.min(maxOrderable, q + 1))}
                  disabled={quantity >= maxOrderable || maxOrderable === 0}
                  aria-label="Increase quantity"
                  className="h-9 w-9 text-sm font-medium text-[var(--nexora-fg)] disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
                >
                  +
                </button>
              </div>
            </div>

            {actionError && (
              <p
                role="alert"
                className="rounded-lg border border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)] px-3.5 py-2.5 text-xs text-[var(--nexora-fg)]"
              >
                {actionError}
              </p>
            )}

            {addedSuccess && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--nexora-accent-border)] bg-[var(--nexora-accent-soft)] px-4 py-3 text-xs"
              >
                <span className="font-medium text-[var(--nexora-fg)]">
                  Added to cart ({quantity} × {selectedVariant.name})
                </span>
                <div className="flex items-center gap-3">
                  <Link
                    href="/cart"
                    className="font-semibold text-[var(--nexora-accent-ink)] underline underline-offset-4"
                  >
                    View Cart
                  </Link>
                  <Link
                    href="/checkout"
                    className="font-semibold text-[var(--nexora-fg)] underline underline-offset-4"
                  >
                    Checkout →
                  </Link>
                </div>
              </div>
            )}

            <Button
              variant="primary"
              size="lg"
              className="w-full"
              disabled={maxOrderable === 0 || adding}
              onClick={() => void handleAddToCart()}
            >
              {maxOrderable === 0
                ? 'Out of Stock'
                : adding
                  ? 'Adding to Cart...'
                  : user
                    ? 'Add to Cart'
                    : 'Sign in to Add to Cart'}
            </Button>
          </div>
        </div>
      </div>
    </main>
  );
}
