'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { RequireAdmin } from '@/components/RequireAdmin';
import { Badge } from '@/components/ui/Badge';

const ADMIN_NAV_ITEMS = [
  { href: '/admin', label: 'Overview', match: (p: string) => p === '/admin' },
  {
    href: '/admin/products',
    label: 'Products',
    match: (p: string) => p.startsWith('/admin/products'),
  },
  {
    href: '/admin/inventory',
    label: 'Inventory',
    match: (p: string) => p.startsWith('/admin/inventory'),
  },
  {
    href: '/admin/orders',
    label: 'Orders',
    match: (p: string) => p.startsWith('/admin/orders'),
  },
] as const;

export function AdminShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();

  return (
    <RequireAdmin>
      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-8 px-4 py-8 sm:px-6 lg:flex-row lg:py-10">
        <aside className="lg:w-56 shrink-0">
          <div className="rounded-xl border border-[var(--nexora-border)] bg-[var(--nexora-surface)] p-4 lg:sticky lg:top-24 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--nexora-border)] pb-3">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-[var(--nexora-fg-muted)]">
                  Operations
                </p>
                <p className="font-serif text-lg text-[var(--nexora-fg)]">Admin Console</p>
              </div>
              <Badge variant="teal">ADMIN</Badge>
            </div>

            <nav aria-label="Admin sections" className="flex flex-wrap gap-1.5 lg:flex-col">
              {ADMIN_NAV_ITEMS.map((item) => {
                const active = item.match(pathname);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? 'page' : undefined}
                    className={`rounded-lg px-3 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)] ${
                      active
                        ? 'bg-[var(--nexora-accent)] text-[var(--nexora-accent-fg)]'
                        : 'text-[var(--nexora-fg-muted)] hover:bg-[var(--nexora-surface-muted)] hover:text-[var(--nexora-fg)]'
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>

            <div className="hidden lg:block border-t border-[var(--nexora-border)] pt-3">
              <Link
                href="/"
                className="text-xs text-[var(--nexora-fg-muted)] hover:text-[var(--nexora-fg)] transition-colors"
              >
                ← Back to Storefront
              </Link>
            </div>
          </div>
        </aside>

        <main id="main-content" className="min-w-0 flex-1 space-y-8">
          {children}
        </main>
      </div>
    </RequireAdmin>
  );
}
