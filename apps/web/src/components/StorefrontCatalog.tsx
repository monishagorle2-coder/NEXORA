'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ProductVisual } from '@/components/ProductVisual';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { ApiClientError, apiClient } from '@/lib/api-client';
import type {
  CatalogSortOption,
  PublicCategoryView,
  PublicProductListResult,
} from '@/lib/api-types';
import { formatCurrency } from '@/lib/format';

export interface StorefrontCatalogProps {
  initialCategories?: PublicCategoryView[];
  initialProducts?: PublicProductListResult;
}

const PAGE_LIMIT = 8;

export function StorefrontCatalog({
  initialCategories,
  initialProducts,
}: StorefrontCatalogProps = {}) {
  const [categories, setCategories] = useState<PublicCategoryView[]>(
    initialCategories ?? []
  );
  const [catalog, setCatalog] = useState<PublicProductListResult | null>(
    initialProducts ?? null
  );
  const [searchInput, setSearchInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [sort, setSort] = useState<CatalogSortOption>('newest');
  const [page, setPage] = useState(1);

  const [loadingProducts, setLoadingProducts] = useState(!initialProducts);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadProducts = useCallback(async () => {
    setLoadingProducts(true);
    setErrorMessage(null);
    try {
      const data = await apiClient.catalog.listProducts({
        q: activeQuery || undefined,
        category: selectedCategory || undefined,
        sort,
        page,
        limit: PAGE_LIMIT,
      });
      setCatalog(data);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Unable to load products right now. Please try again.');
      }
    } finally {
      setLoadingProducts(false);
    }
  }, [activeQuery, selectedCategory, sort, page]);

  useEffect(() => {
    if (initialCategories) {
      return;
    }
    let cancelled = false;
    apiClient.catalog
      .listCategories()
      .then((data) => {
        if (!cancelled) setCategories(data);
      })
      .catch(() => {
        // Optional category pills fallback cleanly
      });
    return () => {
      cancelled = true;
    };
  }, [initialCategories]);

  useEffect(() => {
    if (
      initialProducts &&
      !activeQuery &&
      !selectedCategory &&
      sort === 'newest' &&
      page === 1
    ) {
      return;
    }
    let cancelled = false;
    apiClient.catalog
      .listProducts({
        q: activeQuery || undefined,
        category: selectedCategory || undefined,
        sort,
        page,
        limit: PAGE_LIMIT,
      })
      .then((data) => {
        if (!cancelled) {
          setCatalog(data);
          setErrorMessage(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setErrorMessage(
            err instanceof ApiClientError
              ? err.message
              : 'Unable to load products right now. Please try again.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingProducts(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialProducts, activeQuery, selectedCategory, sort, page]);

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setPage(1);
    setActiveQuery(searchInput.trim());
  };

  const handleCategoryChange = (slug: string) => {
    setPage(1);
    setSelectedCategory(slug);
  };

  const handleSortChange = (nextSort: CatalogSortOption) => {
    setPage(1);
    setSort(nextSort);
  };

  const handleResetFilters = () => {
    setSearchInput('');
    setActiveQuery('');
    setSelectedCategory('');
    setSort('newest');
    setPage(1);
  };

  const items = catalog?.items ?? [];
  const pagination = catalog?.pagination;

  return (
    <main id="main-content" className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-12 px-4 py-10 sm:px-6 sm:py-14">
      {/* Hero Section */}
      <section
        aria-labelledby="storefront-hero-heading"
        className="grid gap-8 border-b border-[var(--nexora-border)] pb-10 lg:grid-cols-12 lg:items-end"
      >
        <div className="space-y-5 lg:col-span-8">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="teal">Precision Hardware</Badge>
            <Badge variant="sand">Atomic Stock Verified</Badge>
          </div>
          <h1
            id="storefront-hero-heading"
            className="font-serif text-4xl leading-[1.08] tracking-[-0.025em] sm:text-5xl lg:text-6xl text-[var(--nexora-fg)]"
          >
            Tactile Instruments for{' '}
            <span className="italic text-[var(--nexora-accent-ink)]">Focused</span>{' '}
            Studios.
          </h1>
          <p className="max-w-2xl text-base leading-relaxed text-[var(--nexora-fg-muted)] sm:text-lg">
            Engineered mechanical keyboards, planar studio audio, and machined desk hardware.
            Every listed unit reflects live reserved inventory.
          </p>
        </div>

        <div className="lg:col-span-4 lg:flex lg:justify-end">
          <div className="w-full rounded-xl border border-[var(--nexora-border)] bg-[var(--nexora-surface)] p-5 space-y-3">
            <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--nexora-fg-muted)]">
              Storefront Dispatch
            </p>
            <p className="text-sm text-[var(--nexora-fg)] leading-relaxed">
              Complimentary shipping on orders over ₹999. Inventory locks atomically on checkout.
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              <Link
                href="/cart"
                className="inline-flex h-8 items-center rounded-md border border-[var(--nexora-border-strong)] px-3 text-xs font-medium text-[var(--nexora-fg)] hover:border-[var(--nexora-accent-ink)] hover:text-[var(--nexora-accent-ink)] transition-colors"
              >
                Open Cart
              </Link>
              <Link
                href="/orders"
                className="inline-flex h-8 items-center rounded-md px-3 text-xs font-medium text-[var(--nexora-fg-muted)] hover:text-[var(--nexora-fg)] transition-colors"
              >
                Track Orders
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Filters & Search Controls */}
      <section aria-label="Catalog filters" className="space-y-5">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <form onSubmit={handleSearchSubmit} className="flex flex-1 gap-2 max-w-md">
            <label htmlFor="catalog-search" className="sr-only">
              Search products
            </label>
            <Input
              id="catalog-search"
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search keyboards, audio, desk hardware..."
            />
            <Button type="submit" variant="primary" size="md">
              Search
            </Button>
            {(activeQuery || selectedCategory || sort !== 'newest') && (
              <Button type="button" variant="outline" size="md" onClick={handleResetFilters}>
                Reset
              </Button>
            )}
          </form>

          <div className="flex items-center gap-3">
            <label
              htmlFor="catalog-sort"
              className="font-mono text-xs uppercase tracking-wider text-[var(--nexora-fg-muted)] shrink-0"
            >
              Sort
            </label>
            <Select
              id="catalog-sort"
              value={sort}
              onChange={(e) => handleSortChange(e.target.value as CatalogSortOption)}
              className="w-48"
            >
              <option value="newest">Newest arrivals</option>
              <option value="price_asc">Price: Low to High</option>
              <option value="price_desc">Price: High to Low</option>
              <option value="name_asc">Name: A to Z</option>
            </Select>
          </div>
        </div>

        {/* Category Pills */}
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Categories">
          <Button
            variant={selectedCategory === '' ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => handleCategoryChange('')}
            aria-pressed={selectedCategory === ''}
          >
            All Categories
          </Button>
          {categories.map((cat) => {
            const active = selectedCategory === cat.slug;
            return (
              <Button
                key={cat.id}
                variant={active ? 'primary' : 'secondary'}
                size="sm"
                onClick={() => handleCategoryChange(cat.slug)}
                aria-pressed={active}
              >
                <span>{cat.name}</span>
                <span className="font-mono text-[10px] opacity-75">({cat.productCount})</span>
              </Button>
            );
          })}
        </div>
      </section>

      {/* Error State */}
      {errorMessage && (
        <Card className="border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)]">
          <CardContent className="flex flex-col gap-3 pt-6 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <p className="text-sm font-medium text-[var(--nexora-fg)]">
                Could not fetch products
              </p>
              <p className="text-xs text-[var(--nexora-fg-muted)]">{errorMessage}</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void loadProducts()}>
              Retry
            </Button>
          </CardContent>
        </Card>
      )}

      {/* Loading Skeletons */}
      {loadingProducts && (
        <section aria-label="Loading catalog" className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <Card key={idx} className="overflow-hidden animate-pulse">
              <div className="aspect-[4/3] bg-[var(--nexora-surface-muted)]" />
              <div className="p-5 space-y-3">
                <div className="h-3 w-20 rounded bg-[var(--nexora-surface-muted)]" />
                <div className="h-5 w-4/5 rounded bg-[var(--nexora-surface-muted)]" />
                <div className="h-4 w-1/2 rounded bg-[var(--nexora-surface-muted)]" />
              </div>
            </Card>
          ))}
        </section>
      )}

      {/* Empty State */}
      {!loadingProducts && !errorMessage && items.length === 0 && (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-4 py-14 text-center">
            <Badge variant="outline">No Matches</Badge>
            <div className="space-y-1.5">
              <h2 className="font-serif text-2xl text-[var(--nexora-fg)]">
                No products match these filters
              </h2>
              <p className="text-sm text-[var(--nexora-fg-muted)]">
                Try clearing your search query or switching to another hardware category.
              </p>
            </div>
            {(activeQuery || selectedCategory || sort !== 'newest') && (
              <Button variant="outline" size="sm" onClick={handleResetFilters}>
                Reset Filters
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      {/* Product Grid */}
      {!loadingProducts && items.length > 0 && (
        <section aria-label="Product catalog" className="space-y-8">
          <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
            {items.map((product) => {
              const inStock = product.defaultVariant.availableStock > 0;
              const comparePrice = product.defaultVariant.compareAtPrice;
              const hasDiscount =
                comparePrice !== null &&
                Number(comparePrice) > Number(product.defaultVariant.price);

              return (
                <Link
                  key={product.id}
                  href={`/products/${encodeURIComponent(product.slug)}`}
                  className="group rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
                >
                  <Card className="flex h-full flex-col overflow-hidden transition-colors group-hover:border-[var(--nexora-accent-border)]">
                    <ProductVisual
                      src={product.primaryImage?.imageUrl}
                      alt={product.primaryImage?.altText ?? product.name}
                      label={product.name}
                      category={product.category.name}
                      className="aspect-[4/3] w-full border-0 border-b border-[var(--nexora-border)]"
                    />
                    <CardHeader className="flex-1 p-5 pb-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--nexora-fg-muted)]">
                          {product.category.name}
                        </span>
                        <Badge variant={inStock ? 'teal' : 'sand'}>
                          {inStock
                            ? `${product.defaultVariant.availableStock} left`
                            : 'Out of stock'}
                        </Badge>
                      </div>
                      <h2 className="mt-1 font-serif text-xl leading-snug text-[var(--nexora-fg)] group-hover:text-[var(--nexora-accent-ink)] transition-colors">
                        {product.name}
                      </h2>
                      {product.brand && (
                        <p className="text-xs text-[var(--nexora-fg-muted)]">{product.brand}</p>
                      )}
                    </CardHeader>
                    <CardFooter className="flex items-baseline justify-between px-5 pb-5 pt-2">
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono text-sm font-semibold text-[var(--nexora-fg)]">
                          {formatCurrency(product.defaultVariant.price)}
                        </span>
                        {hasDiscount && comparePrice && (
                          <span className="font-mono text-xs line-through text-[var(--nexora-fg-muted)]">
                            {formatCurrency(comparePrice)}
                          </span>
                        )}
                      </div>
                      <span className="text-xs font-medium text-[var(--nexora-accent-ink)]">
                        View →
                      </span>
                    </CardFooter>
                  </Card>
                </Link>
              );
            })}
          </div>

          {/* Pagination */}
          {pagination && pagination.totalPages > 1 && (
            <nav
              aria-label="Catalog pagination"
              className="flex items-center justify-between border-t border-[var(--nexora-border)] pt-6"
            >
              <p className="font-mono text-xs text-[var(--nexora-fg-muted)]">
                Page {pagination.page} of {pagination.totalPages} · {pagination.total} products
              </p>
              <div className="flex items-center gap-2">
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
            </nav>
          )}
        </section>
      )}
    </main>
  );
}
