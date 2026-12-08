import Link from 'next/link';

export function SiteFooter() {
  return (
    <footer className="border-t border-[var(--nexora-border)] bg-[var(--nexora-surface)]/50">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-xs text-[var(--nexora-fg-muted)] sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <div className="flex items-center gap-3">
          <span className="font-sans font-semibold tracking-[0.18em] uppercase text-[var(--nexora-fg)]">
            NEXORA
          </span>
          <span>Precision Studio Hardware &amp; Desk Ecosystem</span>
        </div>
        <div className="flex flex-wrap items-center gap-5">
          <Link href="/" className="hover:text-[var(--nexora-fg)] transition-colors">
            Catalog
          </Link>
          <Link href="/cart" className="hover:text-[var(--nexora-fg)] transition-colors">
            Cart
          </Link>
          <Link href="/orders" className="hover:text-[var(--nexora-fg)] transition-colors">
            Orders
          </Link>
        </div>
      </div>
    </footer>
  );
}
