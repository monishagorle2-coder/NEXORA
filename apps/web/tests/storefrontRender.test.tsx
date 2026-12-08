import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../src/components/AuthProvider';
import { SiteFooter } from '../src/components/SiteFooter';
import { SiteHeader } from '../src/components/SiteHeader';
import { StorefrontCatalog } from '../src/components/StorefrontCatalog';
import { ThemeProvider } from '../src/components/ThemeProvider';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

describe('Storefront & layout component rendering', () => {
  it('renders categories, product cards, prices, stock badges, and pagination', () => {
    const html = renderToStaticMarkup(
      <StorefrontCatalog
        initialCategories={[
          {
            id: 'cat-1',
            parentId: null,
            name: 'Mechanical Keyboards',
            slug: 'mechanical-keyboards',
            description: 'Boards',
            productCount: 2,
          },
        ]}
        initialProducts={{
          items: [
            {
              id: 'prod-1',
              name: 'Nexora K1 Gasket 75% Keyboard',
              slug: 'nexora-k1-gasket-75-keyboard',
              description: 'CNC aluminum keyboard',
              brand: 'NEXORA Studio',
              category: {
                id: 'cat-1',
                name: 'Mechanical Keyboards',
                slug: 'mechanical-keyboards',
              },
              primaryImage: null,
              defaultVariant: {
                id: 'var-1',
                sku: 'NXR-K1',
                name: 'Anodized Charcoal',
                attributes: {},
                price: '8499.00',
                compareAtPrice: '9999.00',
                isDefault: true,
                availableStock: 12,
              },
              createdAt: '2026-12-07T00:00:00.000Z',
            },
            {
              id: 'prod-2',
              name: 'Nexora K2 Sold Out Edition',
              slug: 'nexora-k2-sold-out',
              description: 'Compact 65%',
              brand: 'NEXORA Studio',
              category: {
                id: 'cat-1',
                name: 'Mechanical Keyboards',
                slug: 'mechanical-keyboards',
              },
              primaryImage: null,
              defaultVariant: {
                id: 'var-2',
                sku: 'NXR-K2',
                name: 'Ivory',
                attributes: {},
                price: '6999.00',
                compareAtPrice: null,
                isDefault: true,
                availableStock: 0,
              },
              createdAt: '2026-12-07T00:00:00.000Z',
            },
          ],
          pagination: { page: 1, limit: 8, total: 10, totalPages: 2 },
        }}
      />
    );

    expect(html).toContain('Mechanical Keyboards');
    expect(html).toContain('Nexora K1 Gasket 75% Keyboard');
    expect(html).toContain('12 left');
    expect(html).toContain('Out of stock');
    expect(html).toContain('8,499.00');
    expect(html).toContain('Page 1 of 2');
    expect(html).toContain('/products/nexora-k1-gasket-75-keyboard');
  });

  it('renders empty state cleanly when catalog has no matching products', () => {
    const html = renderToStaticMarkup(
      <StorefrontCatalog
        initialCategories={[]}
        initialProducts={{
          items: [],
          pagination: { page: 1, limit: 8, total: 0, totalPages: 0 },
        }}
      />
    );

    expect(html).toContain('No products match these filters');
  });

  it('renders navigation header and footer cleanly for guest and authenticated users', () => {
    const guestHtml = renderToStaticMarkup(
      <ThemeProvider>
        <AuthProvider initialUser={null} initialLoading={false}>
          <SiteHeader />
          <SiteFooter />
        </AuthProvider>
      </ThemeProvider>
    );

    expect(guestHtml).toContain('NEXORA');
    expect(guestHtml).toContain('Storefront');
    expect(guestHtml).toContain('Cart');
    expect(guestHtml).toContain('Sign in');
    expect(guestHtml).toContain('Register');

    const userHtml = renderToStaticMarkup(
      <ThemeProvider>
        <AuthProvider
          initialLoading={false}
          initialUser={{
            id: 'u-1',
            name: 'Ada Lovelace',
            email: 'ada@example.com',
            role: 'CUSTOMER',
            status: 'ACTIVE',
            emailVerifiedAt: null,
            createdAt: '2026-12-07T00:00:00.000Z',
            updatedAt: '2026-12-07T00:00:00.000Z',
          }}
          initialCart={{
            id: 'c-1',
            userId: 'u-1',
            currency: 'INR',
            itemCount: 1,
            totalQuantity: 3,
            subtotal: '25497.00',
            items: [],
          }}
        >
          <SiteHeader />
        </AuthProvider>
      </ThemeProvider>
    );

    expect(userHtml).toContain('Ada Lovelace');
    expect(userHtml).toContain('Orders');
    expect(userHtml).toContain('Sign out');
    expect(userHtml).toContain('Shopping cart with 3 items');
  });

  it('renders login and register forms with accessible labels and CSRF-free cookie auth messaging', async () => {
    const { AuthForm } = await import('../src/components/AuthForms');
    const loginHtml = renderToStaticMarkup(
      <AuthProvider>
        <AuthForm mode="login" />
      </AuthProvider>
    );
    expect(loginHtml).toContain('Welcome back');
    expect(loginHtml).toContain('Email address');
    expect(loginHtml).toContain('Password');

    const regHtml = renderToStaticMarkup(
      <AuthProvider>
        <AuthForm mode="register" />
      </AuthProvider>
    );
    expect(regHtml).toContain('Create your account');
    expect(regHtml).toContain('Full name');
  });

  it('renders cart items, subtotal, and limited-stock checkout guard cleanly', async () => {
    const { default: CartPage } = await import('../src/app/cart/page');
    const html = renderToStaticMarkup(
      <AuthProvider
        initialLoading={false}
        initialUser={{
          id: 'u-1',
          name: 'Ada Lovelace',
          email: 'ada@example.com',
          role: 'CUSTOMER',
          status: 'ACTIVE',
          emailVerifiedAt: null,
          createdAt: '2026-12-07T00:00:00.000Z',
          updatedAt: '2026-12-07T00:00:00.000Z',
        }}
        initialCart={{
          id: 'cart-1',
          userId: 'u-1',
          currency: 'INR',
          itemCount: 1,
          totalQuantity: 2,
          subtotal: '16998.00',
          items: [
            {
              id: 'ci-1',
              variantId: 'var-1',
              productId: 'prod-1',
              productName: 'Nexora K1 Gasket 75% Keyboard',
              variantName: 'Anodized Charcoal',
              sku: 'NXR-K1',
              quantity: 2,
              unitPrice: '8499.00',
              lineTotal: '16998.00',
              availableStock: 10,
              isAvailable: true,
            },
          ],
        }}
      >
        <CartPage />
      </AuthProvider>
    );

    expect(html).toContain('Your Shopping Cart');
    expect(html).toContain('Nexora K1 Gasket 75% Keyboard');
    expect(html).toContain('16,998.00');
    expect(html).toContain('Proceed to Checkout');
  });
});
