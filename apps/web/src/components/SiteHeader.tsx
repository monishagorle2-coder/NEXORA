'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';

export function SiteHeader() {
  const { user, loading, cart, logout } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const [signingOut, setSigningOut] = useState(false);

  const cartQty = cart?.totalQuantity ?? 0;

  const handleLogout = async () => {
    setSigningOut(true);
    try {
      await logout();
      router.push('/');
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <header className="sticky top-0 z-30 border-b border-[var(--nexora-border)] bg-[var(--nexora-bg)]/90 backdrop-blur-md">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-[var(--nexora-accent)] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--nexora-accent-fg)] focus:outline-none focus:ring-2 focus:ring-[var(--nexora-accent-ink)]"
      >
        Skip to main content
      </a>

      <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-2 px-3 sm:gap-3 sm:px-6">
        <div className="flex items-center gap-4 shrink-0">
          <Link
            href="/"
            className="flex items-center gap-2 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
          >
            <span
              className="inline-flex h-2.5 w-2.5 rounded-full bg-[var(--nexora-teal)]"
              aria-hidden="true"
            />
            <span className="font-sans text-sm font-semibold tracking-[0.14em] sm:tracking-[0.2em] uppercase text-[var(--nexora-fg)]">
              NEXORA
            </span>
          </Link>

          <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-5">
            <Link
              href="/"
              className={`text-xs font-medium transition-colors hover:text-[var(--nexora-fg)] ${
                pathname === '/'
                  ? 'text-[var(--nexora-accent-ink)]'
                  : 'text-[var(--nexora-fg-muted)]'
              }`}
            >
              Storefront
            </Link>
            {user && (
              <Link
                href="/orders"
                className={`text-xs font-medium transition-colors hover:text-[var(--nexora-fg)] ${
                  pathname.startsWith('/orders')
                    ? 'text-[var(--nexora-accent-ink)]'
                    : 'text-[var(--nexora-fg-muted)]'
                }`}
              >
                Orders
              </Link>
            )}
            {user?.role === 'ADMIN' && (
              <Link
                href="/admin"
                className={`text-xs font-medium transition-colors hover:text-[var(--nexora-fg)] ${
                  pathname.startsWith('/admin')
                    ? 'text-[var(--nexora-accent-ink)]'
                    : 'text-[var(--nexora-fg-muted)]'
                }`}
              >
                Admin
              </Link>
            )}
          </nav>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          <Link
            href="/cart"
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--nexora-border-strong)] bg-[var(--nexora-surface)] px-2.5 sm:px-3 py-1.5 text-xs font-medium text-[var(--nexora-fg)] whitespace-nowrap transition-colors hover:border-[var(--nexora-accent-ink)] hover:text-[var(--nexora-accent-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
            aria-label={`Shopping cart with ${cartQty} items`}
          >
            <span>Cart</span>
            <Badge variant={cartQty > 0 ? 'teal' : 'neutral'} className="px-1.5 py-0">
              {cartQty}
            </Badge>
          </Link>

          {loading ? (
            <span className="hidden sm:inline-block font-mono text-[11px] text-[var(--nexora-fg-muted)]">
              ...
            </span>
          ) : user ? (
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="hidden sm:inline-block max-w-[140px] truncate text-xs text-[var(--nexora-fg-muted)]">
                {user.name}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={handleLogout}
                disabled={signingOut}
                className="whitespace-nowrap px-2.5 sm:px-3"
              >
                {signingOut ? 'Signing out...' : 'Sign out'}
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 sm:gap-2">
              <Link
                href="/login"
                className="inline-flex h-8 items-center rounded-md px-2.5 text-xs font-medium text-[var(--nexora-fg)] whitespace-nowrap hover:bg-[var(--nexora-surface-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
              >
                Sign in
              </Link>
              <Link
                href="/register"
                className="hidden sm:inline-flex h-8 items-center rounded-md bg-[var(--nexora-accent)] px-3 text-xs font-medium text-[var(--nexora-accent-fg)] whitespace-nowrap transition-colors hover:bg-[var(--nexora-accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)]"
              >
                Register
              </Link>
            </div>
          )}

          <ThemeToggle />
        </div>
      </div>

      {user && (
        <nav
          aria-label="Mobile account navigation"
          className="flex md:hidden items-center gap-4 border-t border-[var(--nexora-border)] px-3 py-2 text-xs"
        >
          <Link
            href="/"
            className={`font-medium transition-colors ${
              pathname === '/'
                ? 'text-[var(--nexora-accent-ink)]'
                : 'text-[var(--nexora-fg-muted)] hover:text-[var(--nexora-fg)]'
            }`}
          >
            Storefront
          </Link>
          <Link
            href="/orders"
            className={`font-medium transition-colors ${
              pathname.startsWith('/orders')
                ? 'text-[var(--nexora-accent-ink)]'
                : 'text-[var(--nexora-fg-muted)] hover:text-[var(--nexora-fg)]'
            }`}
          >
            Orders
          </Link>
          {user.role === 'ADMIN' && (
            <Link
              href="/admin"
              className={`font-medium transition-colors ${
                pathname.startsWith('/admin')
                  ? 'text-[var(--nexora-accent-ink)]'
                  : 'text-[var(--nexora-fg-muted)] hover:text-[var(--nexora-fg)]'
              }`}
            >
              Admin
            </Link>
          )}
        </nav>
      )}
    </header>
  );
}
