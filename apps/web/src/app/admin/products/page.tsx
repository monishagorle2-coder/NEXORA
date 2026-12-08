'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Input';
import { slugifyInput } from '@/lib/admin-order-rules';
import { ApiClientError, apiClient } from '@/lib/api-client';
import { isValidProductImageUrl } from '@/lib/image-url';
import type {
  AdminProductStatus,
  PublicCategoryView,
  PublicProductSummaryView,
} from '@/lib/api-types';
import { formatCurrency } from '@/lib/format';

interface ManagedProductEntry {
  id: string;
  name: string;
  slug: string;
  categoryName: string;
  sku: string;
  price: string;
  availableStock: number;
  status: AdminProductStatus;
}

const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export default function AdminProductsPage() {
  const [categories, setCategories] = useState<PublicCategoryView[]>([]);
  const [activeProducts, setActiveProducts] = useState<ManagedProductEntry[]>([]);
  const [sessionHiddenProducts, setSessionHiddenProducts] = useState<ManagedProductEntry[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);

  // Category creation state
  const [catName, setCatName] = useState('');
  const [catSlug, setCatSlug] = useState('');
  const [catSlugEdited, setCatSlugEdited] = useState(false);
  const [catDesc, setCatDesc] = useState('');
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [catFeedback, setCatFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Product creation state
  const [prodCategoryId, setProdCategoryId] = useState('');
  const [prodName, setProdName] = useState('');
  const [prodSlug, setProdSlug] = useState('');
  const [prodSlugEdited, setProdSlugEdited] = useState(false);
  const [prodBrand, setProdBrand] = useState('');
  const [prodDesc, setProdDesc] = useState('');
  const [prodStatus, setProdStatus] = useState<'ACTIVE' | 'DRAFT'>('ACTIVE');
  const [varSku, setVarSku] = useState('');
  const [varName, setVarName] = useState('Standard Edition');
  const [varPrice, setVarPrice] = useState('');
  const [varStock, setVarStock] = useState('10');
  const [imageUrl, setImageUrl] = useState('');
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [prodFeedback, setProdFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Status update state
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const [statusFeedback, setStatusFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [manualProductId, setManualProductId] = useState('');
  const [manualStatus, setManualStatus] = useState<AdminProductStatus>('ACTIVE');

  const mapSummaryToEntry = (item: PublicProductSummaryView): ManagedProductEntry => ({
    id: item.id,
    name: item.name,
    slug: item.slug,
    categoryName: item.category.name,
    sku: item.defaultVariant.sku,
    price: item.defaultVariant.price,
    availableStock: item.defaultVariant.availableStock,
    status: 'ACTIVE',
  });

  const loadCatalogData = useCallback(async (targetPage: number) => {
    const [cats, prods] = await Promise.all([
      apiClient.catalog.listCategories(),
      apiClient.catalog.listProducts({ page: targetPage, limit: 12 }),
    ]);
    return { cats, prods };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadCatalogData(page)
      .then(({ cats, prods }) => {
        if (cancelled) return;
        setCategories(cats);
        setProdCategoryId((curr) => curr || cats[0]?.id || '');
        setActiveProducts(prods.items.map(mapSummaryToEntry));
        setTotalPages(prods.pagination.totalPages);
        setListError(null);
      })
      .catch((err) => {
        if (!cancelled) {
          setListError(
            err instanceof ApiClientError ? err.message : 'Unable to fetch catalog data.'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [page, loadCatalogData]);

  const refreshCatalog = async (targetPage = page) => {
    const { cats, prods } = await loadCatalogData(targetPage);
    setCategories(cats);
    if (!prodCategoryId && cats[0]) setProdCategoryId(cats[0].id);
    setActiveProducts(prods.items.map(mapSummaryToEntry));
    setTotalPages(prods.pagination.totalPages);
  };

  const handleCreateCategory = async (e: FormEvent) => {
    e.preventDefault();
    setCatFeedback(null);
    const trimmedName = catName.trim();
    const finalSlug = (catSlug || slugifyInput(trimmedName)).trim().toLowerCase();

    if (trimmedName.length < 2 || !SLUG_REGEX.test(finalSlug)) {
      setCatFeedback({
        kind: 'err',
        text: 'Enter a valid name (2+ chars) and lowercase kebab-case slug.',
      });
      return;
    }

    setCreatingCategory(true);
    try {
      const created = await apiClient.admin.createCategory({
        name: trimmedName,
        slug: finalSlug,
        description: catDesc.trim() || null,
        isActive: true,
      });
      setCatFeedback({
        kind: 'ok',
        text: `Category "${created.name}" (${created.slug}) created.`,
      });
      setCatName('');
      setCatSlug('');
      setCatSlugEdited(false);
      setCatDesc('');
      setProdCategoryId(created.id);
      await refreshCatalog(page);
    } catch (err) {
      setCatFeedback({
        kind: 'err',
        text: err instanceof ApiClientError ? err.message : 'Failed to create category.',
      });
    } finally {
      setCreatingCategory(false);
    }
  };

  const handleCreateProduct = async (e: FormEvent) => {
    e.preventDefault();
    setProdFeedback(null);

    const trimmedName = prodName.trim();
    const finalSlug = (prodSlug || slugifyInput(trimmedName)).trim().toLowerCase();
    const trimmedSku = varSku.trim();
    const trimmedVarName = varName.trim();
    const parsedPrice = Number(varPrice);
    const parsedStock = Number(varStock);

    if (!prodCategoryId) {
      setProdFeedback({ kind: 'err', text: 'Select a category before creating a product.' });
      return;
    }
    if (trimmedName.length < 2 || !SLUG_REGEX.test(finalSlug)) {
      setProdFeedback({
        kind: 'err',
        text: 'Enter a valid product name and lowercase kebab-case slug.',
      });
      return;
    }
    if (trimmedSku.length < 2 || !trimmedVarName) {
      setProdFeedback({ kind: 'err', text: 'Default variant SKU and name are required.' });
      return;
    }
    if (!Number.isFinite(parsedPrice) || parsedPrice < 0) {
      setProdFeedback({ kind: 'err', text: 'Enter a valid non-negative price.' });
      return;
    }
    if (!Number.isInteger(parsedStock) || parsedStock < 0) {
      setProdFeedback({ kind: 'err', text: 'Initial stock must be a whole number >= 0.' });
      return;
    }

    const trimmedImageUrl = imageUrl.trim();
    if (trimmedImageUrl && !isValidProductImageUrl(trimmedImageUrl)) {
      setProdFeedback({
        kind: 'err',
        text: 'Image URL must be a valid http(s) URL or a safe /images/... path.',
      });
      return;
    }

    setCreatingProduct(true);
    try {
      const created = await apiClient.admin.createProduct({
        categoryId: prodCategoryId,
        name: trimmedName,
        slug: finalSlug,
        brand: prodBrand.trim() || null,
        description: prodDesc.trim() || null,
        status: prodStatus,
        images: trimmedImageUrl ? [{ imageUrl: trimmedImageUrl, altText: trimmedName }] : [],
        defaultVariant: {
          sku: trimmedSku,
          name: trimmedVarName,
          price: varPrice.trim(),
          initialStock: parsedStock,
        },
      });

      const categoryName =
        categories.find((c) => c.id === created.categoryId)?.name ?? 'Category';

      if (created.status === 'DRAFT') {
        setSessionHiddenProducts((prev) => [
          {
            id: created.id,
            name: created.name,
            slug: created.slug,
            categoryName,
            sku: created.defaultVariant.sku,
            price: created.defaultVariant.price,
            availableStock: created.defaultVariant.availableStock,
            status: created.status,
          },
          ...prev,
        ]);
      } else {
        await refreshCatalog(1);
        setPage(1);
      }

      setProdFeedback({
        kind: 'ok',
        text: `Product "${created.name}" created in ${created.status} status (SKU ${created.defaultVariant.sku}).`,
      });
      setProdName('');
      setProdSlug('');
      setProdSlugEdited(false);
      setProdBrand('');
      setProdDesc('');
      setVarSku('');
      setVarName('Standard Edition');
      setVarPrice('');
      setVarStock('10');
      setImageUrl('');
    } catch (err) {
      setProdFeedback({
        kind: 'err',
        text: err instanceof ApiClientError ? err.message : 'Failed to create product.',
      });
    } finally {
      setCreatingProduct(false);
    }
  };

  const handleStatusChange = async (
    productId: string,
    nextStatus: AdminProductStatus,
    sourceEntry?: ManagedProductEntry
  ) => {
    setUpdatingStatusId(productId);
    setStatusFeedback(null);
    try {
      const res = await apiClient.admin.updateProductStatus(productId, nextStatus);
      setStatusFeedback({
        kind: 'ok',
        text: `Updated product ${res.id} to ${res.status}.`,
      });

      if (nextStatus === 'ACTIVE') {
        setSessionHiddenProducts((prev) => prev.filter((p) => p.id !== productId));
        await refreshCatalog(page);
      } else {
        setActiveProducts((prev) => prev.filter((p) => p.id !== productId));
        if (sourceEntry) {
          setSessionHiddenProducts((prev) => {
            const without = prev.filter((p) => p.id !== productId);
            return [{ ...sourceEntry, status: nextStatus }, ...without];
          });
        }
        await refreshCatalog(page);
      }
    } catch (err) {
      setStatusFeedback({
        kind: 'err',
        text: err instanceof ApiClientError ? err.message : 'Unable to update product status.',
      });
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const handleManualStatusSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const id = manualProductId.trim();
    if (!id) return;
    await handleStatusChange(id, manualStatus);
    setManualProductId('');
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-[var(--nexora-border)] pb-5 space-y-1">
        <p className="font-mono text-[11px] uppercase tracking-[0.16em] text-[var(--nexora-fg-muted)]">
          Catalog Administration
        </p>
        <h1 className="font-serif text-3xl sm:text-4xl text-[var(--nexora-fg)]">
          Products &amp; Categories
        </h1>
      </div>

      {/* Forms Row */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Create Category */}
        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle className="font-serif text-2xl font-normal">Create Category</CardTitle>
            <CardDescription>
              Adds an active catalog category (`POST /api/v1/admin/categories`).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreateCategory} className="space-y-4">
              <div className="space-y-1">
                <label htmlFor="cat-name" className="text-xs font-medium">
                  Name
                </label>
                <Input
                  id="cat-name"
                  required
                  value={catName}
                  onChange={(e) => {
                    const next = e.target.value;
                    setCatName(next);
                    if (!catSlugEdited) setCatSlug(slugifyInput(next));
                  }}
                  placeholder="Studio Monitors"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="cat-slug" className="text-xs font-medium">
                  Slug
                </label>
                <Input
                  id="cat-slug"
                  required
                  value={catSlug}
                  onChange={(e) => {
                    setCatSlugEdited(true);
                    setCatSlug(e.target.value.toLowerCase());
                  }}
                  placeholder="studio-monitors"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="cat-desc" className="text-xs font-medium">
                  Description (optional)
                </label>
                <Input
                  id="cat-desc"
                  value={catDesc}
                  onChange={(e) => setCatDesc(e.target.value)}
                  placeholder="Nearfield acoustic reference speakers."
                />
              </div>

              {catFeedback && (
                <p
                  role="status"
                  className={`rounded-lg border px-3 py-2 text-xs ${
                    catFeedback.kind === 'ok'
                      ? 'border-[var(--nexora-accent-border)] bg-[var(--nexora-accent-soft)]'
                      : 'border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)]'
                  }`}
                >
                  {catFeedback.text}
                </p>
              )}

              <Button type="submit" variant="secondary" disabled={creatingCategory}>
                {creatingCategory ? 'Creating...' : 'Create Category'}
              </Button>
            </form>
          </CardContent>
        </Card>

        {/* Create Product */}
        <Card className="lg:col-span-7">
          <CardHeader>
            <CardTitle className="font-serif text-2xl font-normal">Create Product</CardTitle>
            <CardDescription>
              Atomically creates product, default active variant, and initial inventory.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreateProduct} className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1 sm:col-span-2">
                <label htmlFor="prod-category" className="text-xs font-medium">
                  Category
                </label>
                <Select
                  id="prod-category"
                  required
                  value={prodCategoryId}
                  onChange={(e) => setProdCategoryId(e.target.value)}
                >
                  {categories.length === 0 ? (
                    <option value="">Create a category first</option>
                  ) : (
                    categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))
                  )}
                </Select>
              </div>

              <div className="space-y-1">
                <label htmlFor="prod-name" className="text-xs font-medium">
                  Product name
                </label>
                <Input
                  id="prod-name"
                  required
                  value={prodName}
                  onChange={(e) => {
                    const next = e.target.value;
                    setProdName(next);
                    if (!prodSlugEdited) setProdSlug(slugifyInput(next));
                  }}
                  placeholder="Nexora K3 TKL Keyboard"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="prod-slug" className="text-xs font-medium">
                  Slug
                </label>
                <Input
                  id="prod-slug"
                  required
                  value={prodSlug}
                  onChange={(e) => {
                    setProdSlugEdited(true);
                    setProdSlug(e.target.value.toLowerCase());
                  }}
                  placeholder="nexora-k3-tkl-keyboard"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="prod-sku" className="text-xs font-medium">
                  Default Variant SKU
                </label>
                <Input
                  id="prod-sku"
                  required
                  value={varSku}
                  onChange={(e) => setVarSku(e.target.value)}
                  placeholder="NXR-K3-TKL-01"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="prod-var-name" className="text-xs font-medium">
                  Variant label
                </label>
                <Input
                  id="prod-var-name"
                  required
                  value={varName}
                  onChange={(e) => setVarName(e.target.value)}
                  placeholder="Anodized Charcoal"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="prod-price" className="text-xs font-medium">
                  Price (INR)
                </label>
                <Input
                  id="prod-price"
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={varPrice}
                  onChange={(e) => setVarPrice(e.target.value)}
                  placeholder="7999.00"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="prod-stock" className="text-xs font-medium">
                  Initial stock
                </label>
                <Input
                  id="prod-stock"
                  type="number"
                  step="1"
                  min="0"
                  required
                  value={varStock}
                  onChange={(e) => setVarStock(e.target.value)}
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="prod-brand" className="text-xs font-medium">
                  Brand (optional)
                </label>
                <Input
                  id="prod-brand"
                  value={prodBrand}
                  onChange={(e) => setProdBrand(e.target.value)}
                  placeholder="NEXORA Studio"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="prod-status" className="text-xs font-medium">
                  Initial status
                </label>
                <Select
                  id="prod-status"
                  value={prodStatus}
                  onChange={(e) => setProdStatus(e.target.value as 'ACTIVE' | 'DRAFT')}
                >
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="DRAFT">DRAFT</option>
                </Select>
              </div>

              <div className="space-y-1 sm:col-span-2">
                <label htmlFor="prod-image" className="text-xs font-medium">
                  Image URL (optional)
                </label>
                <Input
                  id="prod-image"
                  type="text"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  placeholder="/images/products/k1-keyboard.png"
                />
              </div>

              <div className="space-y-1 sm:col-span-2">
                <label htmlFor="prod-desc" className="text-xs font-medium">
                  Description (optional)
                </label>
                <Input
                  id="prod-desc"
                  value={prodDesc}
                  onChange={(e) => setProdDesc(e.target.value)}
                  placeholder="Machined aluminum tenkeyless instrument."
                />
              </div>

              {prodFeedback && (
                <p
                  role="status"
                  className={`sm:col-span-2 rounded-lg border px-3 py-2 text-xs ${
                    prodFeedback.kind === 'ok'
                      ? 'border-[var(--nexora-accent-border)] bg-[var(--nexora-accent-soft)]'
                      : 'border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)]'
                  }`}
                >
                  {prodFeedback.text}
                </p>
              )}

              <div className="sm:col-span-2">
                <Button type="submit" variant="primary" disabled={creatingProduct}>
                  {creatingProduct ? 'Creating Product...' : 'Create Product'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>

      {/* Product Listing & Status Transitions */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="font-serif text-2xl font-normal">
                Catalog Products
              </CardTitle>
              <CardDescription>
                Listed via public catalog API (`GET /api/v1/products`, showing ACTIVE items). DRAFT or ARCHIVED items created/updated in this session also appear below.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-5">
          {statusFeedback && (
            <p
              role="status"
              className={`rounded-lg border px-3.5 py-2.5 text-xs ${
                statusFeedback.kind === 'ok'
                  ? 'border-[var(--nexora-accent-border)] bg-[var(--nexora-accent-soft)]'
                  : 'border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)]'
              }`}
            >
              {statusFeedback.text}
            </p>
          )}

          {listError && (
            <p role="alert" className="text-xs text-[var(--nexora-sand-ink)]">
              {listError}
            </p>
          )}

          {loading ? (
            <p className="py-6 text-sm text-[var(--nexora-fg-muted)]">Loading catalog...</p>
          ) : activeProducts.length === 0 && sessionHiddenProducts.length === 0 ? (
            <p className="py-6 text-sm text-[var(--nexora-fg-muted)]">
              No active products found. Create a product above to populate the storefront.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--nexora-border)] font-mono uppercase tracking-wider text-[10px] text-[var(--nexora-fg-muted)]">
                    <th className="py-2.5 pr-3">Product</th>
                    <th className="py-2.5 pr-3">SKU</th>
                    <th className="py-2.5 pr-3">Price</th>
                    <th className="py-2.5 pr-3">Stock</th>
                    <th className="py-2.5 pr-3">Status</th>
                    <th className="py-2.5">Change Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--nexora-border)]">
                  {[...sessionHiddenProducts, ...activeProducts].map((item) => {
                    const busy = updatingStatusId === item.id;
                    return (
                      <tr key={item.id}>
                        <td className="py-3 pr-3">
                          <div className="font-medium text-[var(--nexora-fg)]">{item.name}</div>
                          <div className="font-mono text-[10px] text-[var(--nexora-fg-muted)]">
                            {item.categoryName} · {item.slug}
                          </div>
                        </td>
                        <td className="py-3 pr-3 font-mono">{item.sku}</td>
                        <td className="py-3 pr-3 font-mono">{formatCurrency(item.price)}</td>
                        <td className="py-3 pr-3 font-mono">{item.availableStock}</td>
                        <td className="py-3 pr-3">
                          <Badge
                            variant={
                              item.status === 'ACTIVE'
                                ? 'teal'
                                : item.status === 'DRAFT'
                                  ? 'sand'
                                  : 'outline'
                            }
                          >
                            {item.status}
                          </Badge>
                        </td>
                        <td className="py-3">
                          <div className="flex flex-wrap gap-1.5">
                            {(['ACTIVE', 'DRAFT', 'ARCHIVED'] as const).map((target) => (
                              <Button
                                key={target}
                                variant={item.status === target ? 'primary' : 'outline'}
                                size="sm"
                                disabled={busy || item.status === target}
                                onClick={() => void handleStatusChange(item.id, target, item)}
                              >
                                {target}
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

          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-[var(--nexora-border)] pt-4">
              <span className="font-mono text-xs text-[var(--nexora-fg-muted)]">
                Page {page} of {totalPages}
              </span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                >
                  Previous
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                >
                  Next
                </Button>
              </div>
            </div>
          )}

          {/* Direct Product Status Update by ID (for existing DRAFT/ARCHIVED items not returned by public GET /products) */}
          <form
            onSubmit={handleManualStatusSubmit}
            className="flex flex-col gap-3 border-t border-[var(--nexora-border)] pt-5 sm:flex-row sm:items-end"
          >
            <div className="flex-1 space-y-1">
              <label htmlFor="manual-prod-id" className="text-xs font-medium">
                Update status by Product UUID (for hidden DRAFT / ARCHIVED products)
              </label>
              <Input
                id="manual-prod-id"
                value={manualProductId}
                onChange={(e) => setManualProductId(e.target.value)}
                placeholder="Product UUID"
              />
            </div>
            <div className="w-40 space-y-1">
              <label htmlFor="manual-prod-status" className="text-xs font-medium">
                Target Status
              </label>
              <Select
                id="manual-prod-status"
                value={manualStatus}
                onChange={(e) => setManualStatus(e.target.value as AdminProductStatus)}
              >
                <option value="ACTIVE">ACTIVE</option>
                <option value="DRAFT">DRAFT</option>
                <option value="ARCHIVED">ARCHIVED</option>
              </Select>
            </div>
            <Button type="submit" variant="secondary" disabled={!manualProductId.trim() || updatingStatusId !== null}>
              Update Status
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
