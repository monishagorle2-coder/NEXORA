import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import AdminOverviewPage from '../src/app/admin/page';
import AdminProductsPage from '../src/app/admin/products/page';
import AdminInventoryPage from '../src/app/admin/inventory/page';
import AdminOrdersPage from '../src/app/admin/orders/page';
import { AdminOrderDetailClient } from '../src/components/AdminOrderDetailClient';
import { AdminShell } from '../src/components/AdminShell';
import { AuthProvider } from '../src/components/AuthProvider';
import { SiteHeader } from '../src/components/SiteHeader';
import { ThemeProvider } from '../src/components/ThemeProvider';
import { getAllowedAdminOrderTransitions, slugifyInput } from '../src/lib/admin-order-rules';
import { createApiClient } from '../src/lib/api-client';
import type { SafeUserView } from '../src/lib/api-types';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
  usePathname: () => '/admin',
  useSearchParams: () => new URLSearchParams(),
}));

const CUSTOMER_USER: SafeUserView = {
  id: 'user-cust',
  name: 'Customer Alice',
  email: 'alice@nexora.test',
  role: 'CUSTOMER',
  status: 'ACTIVE',
  emailVerifiedAt: null,
  createdAt: '2026-12-07T00:00:00.000Z',
  updatedAt: '2026-12-07T00:00:00.000Z',
};

const ADMIN_USER: SafeUserView = {
  id: 'user-admin',
  name: 'Admin Ada',
  email: 'admin@nexora.test',
  role: 'ADMIN',
  status: 'ACTIVE',
  emailVerifiedAt: '2026-12-07T00:00:00.000Z',
  createdAt: '2026-12-07T00:00:00.000Z',
  updatedAt: '2026-12-07T00:00:00.000Z',
};

describe('M6 Admin API client & order state machine rules', () => {
  it('calls all admin endpoints with credentials: include and exact HTTP methods', async () => {
    const requests: Array<{ url: string; method: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.credentials).toBe('include');
      requests.push({ url: String(input), method: init?.method ?? 'GET' });
      return new Response(JSON.stringify({ data: { ok: true } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const client = createApiClient({ fetchImpl: fetchMock as unknown as typeof fetch });
    await client.admin.createCategory({ name: 'Audio', slug: 'audio' });
    await client.admin.createProduct({
      categoryId: 'cat-1',
      name: 'DAC',
      slug: 'dac',
      defaultVariant: { sku: 'DAC-1', name: 'Std', price: '4999.00', initialStock: 5 },
    });
    await client.admin.updateProductStatus('prod-1', 'ARCHIVED');
    await client.admin.recordStockReceipt('var-1', { quantity: 10, note: 'PO-1' });
    await client.admin.listOrders({ status: 'CONFIRMED', page: 2, limit: 15 });
    await client.admin.getOrder('ord-1');
    await client.admin.updateOrderStatus('ord-1', { status: 'PROCESSING', note: 'Packed' });

    expect(requests).toEqual([
      { url: '/api/v1/admin/categories', method: 'POST' },
      { url: '/api/v1/admin/products', method: 'POST' },
      { url: '/api/v1/admin/products/prod-1/status', method: 'PATCH' },
      { url: '/api/v1/admin/inventory/var-1/receipt', method: 'POST' },
      { url: '/api/v1/admin/orders?status=CONFIRMED&page=2&limit=15', method: 'GET' },
      { url: '/api/v1/admin/orders/ord-1', method: 'GET' },
      { url: '/api/v1/admin/orders/ord-1/status', method: 'PATCH' },
    ]);
  });

  it('enforces exact backend order status transitions and slug normalization', () => {
    expect(getAllowedAdminOrderTransitions('PENDING_PAYMENT')).toEqual(['CANCELLED']);
    expect(getAllowedAdminOrderTransitions('CONFIRMED')).toEqual(['PROCESSING']);
    expect(getAllowedAdminOrderTransitions('PROCESSING')).toEqual(['SHIPPED']);
    expect(getAllowedAdminOrderTransitions('SHIPPED')).toEqual(['DELIVERED']);
    expect(getAllowedAdminOrderTransitions('DELIVERED')).toEqual([]);
    expect(getAllowedAdminOrderTransitions('CANCELLED')).toEqual([]);
    expect(getAllowedAdminOrderTransitions('REFUNDED')).toEqual([]);

    expect(slugifyInput('Nexora K1 Gasket 75%')).toBe('nexora-k1-gasket-75');
  });
});

describe('M6 Admin authorization & dashboard page rendering', () => {
  it('blocks guests and CUSTOMER role from viewing admin shell and hides Admin nav link', () => {
    const guestHtml = renderToStaticMarkup(
      <ThemeProvider>
        <AuthProvider initialLoading={false} initialUser={null}>
          <SiteHeader />
          <AdminShell>
            <div>SECRET ADMIN CONTROLS</div>
          </AdminShell>
        </AuthProvider>
      </ThemeProvider>
    );
    expect(guestHtml).toContain('Sign in required');
    expect(guestHtml).not.toContain('SECRET ADMIN CONTROLS');

    const customerHtml = renderToStaticMarkup(
      <ThemeProvider>
        <AuthProvider initialLoading={false} initialUser={CUSTOMER_USER}>
          <SiteHeader />
          <AdminShell>
            <div>SECRET ADMIN CONTROLS</div>
          </AdminShell>
        </AuthProvider>
      </ThemeProvider>
    );
    expect(customerHtml).toContain('403 Forbidden');
    expect(customerHtml).toContain('Administrator access required');
    expect(customerHtml).toContain('Return to Storefront');
    expect(customerHtml).not.toContain('SECRET ADMIN CONTROLS');
    expect(customerHtml).not.toContain('href="/admin"');
  });

  it('renders AdminShell, SiteHeader admin link, and all admin sections for ADMIN role', () => {
    const shellHtml = renderToStaticMarkup(
      <ThemeProvider>
        <AuthProvider initialLoading={false} initialUser={ADMIN_USER}>
          <SiteHeader />
          <AdminShell>
            <AdminOverviewPage />
            <AdminProductsPage />
            <AdminInventoryPage />
            <AdminOrdersPage />
            <AdminOrderDetailClient orderId="ord-1" />
          </AdminShell>
        </AuthProvider>
      </ThemeProvider>
    );

    expect(shellHtml).toContain('href="/admin"');
    expect(shellHtml).toContain('Admin Console');
    expect(shellHtml).toContain('/admin/products');
    expect(shellHtml).toContain('/admin/inventory');
    expect(shellHtml).toContain('/admin/orders');
    expect(shellHtml).toContain('Dashboard Overview');
    expect(shellHtml).toContain('Products &amp; Categories');
    expect(shellHtml).toContain('Inventory &amp; Stock Receipts');
    expect(shellHtml).toContain('Order Management');
  });
});
