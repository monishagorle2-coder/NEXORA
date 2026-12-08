'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { Badge } from '@/components/ui/Badge';
import { Card, CardContent } from '@/components/ui/Card';

export function RequireAdmin({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!loading && !user) {
      const target = encodeURIComponent(pathname || '/admin');
      router.replace(`/login?next=${target}`);
    }
  }, [loading, user, router, pathname]);

  if (loading) {
    return (
      <main id="main-content" className="mx-auto w-full max-w-5xl flex-1 px-4 py-16 sm:px-6">
        <Card>
          <CardContent className="py-12 text-center text-sm text-[var(--nexora-fg-muted)]">
            Verifying administrator credentials...
          </CardContent>
        </Card>
      </main>
    );
  }

  if (!user) {
    const loginHref = `/login?next=${encodeURIComponent(pathname || '/admin')}`;
    return (
      <main id="main-content" className="mx-auto w-full max-w-md flex-1 px-4 py-16 sm:px-6">
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-10 text-center">
            <Badge variant="outline">Authentication Required</Badge>
            <h1 className="font-serif text-2xl text-[var(--nexora-fg)]">Sign in required</h1>
            <p className="text-sm text-[var(--nexora-fg-muted)]">
              Sign in with an administrator account to access the operations console.
            </p>
            <Link
              href={loginHref}
              className="inline-flex h-10 items-center rounded-lg bg-[var(--nexora-accent)] px-5 text-sm font-medium text-[var(--nexora-accent-fg)] hover:bg-[var(--nexora-accent-hover)] transition-colors"
            >
              Sign In
            </Link>
          </CardContent>
        </Card>
      </main>
    );
  }

  if (user.role !== 'ADMIN') {
    return (
      <main id="main-content" className="mx-auto w-full max-w-lg flex-1 px-4 py-16 sm:px-6">
        <Card className="border-[var(--nexora-sand-border)]">
          <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
            <Badge variant="sand">403 Forbidden</Badge>
            <h1 className="font-serif text-3xl text-[var(--nexora-fg)]">
              Administrator access required
            </h1>
            <p className="text-sm leading-relaxed text-[var(--nexora-fg-muted)]">
              Your account ({user.email}) is signed in with role{' '}
              <span className="font-mono font-medium text-[var(--nexora-fg)]">{user.role}</span> and
              cannot access administrative controls.
            </p>
            <div className="flex flex-wrap justify-center gap-3 pt-2">
              <Link
                href="/"
                className="inline-flex h-10 items-center rounded-lg bg-[var(--nexora-accent)] px-5 text-sm font-medium text-[var(--nexora-accent-fg)] hover:bg-[var(--nexora-accent-hover)] transition-colors"
              >
                Return to Storefront
              </Link>
              <Link
                href="/orders"
                className="inline-flex h-10 items-center rounded-lg border border-[var(--nexora-border-strong)] px-5 text-sm font-medium text-[var(--nexora-fg)] hover:border-[var(--nexora-accent-ink)] transition-colors"
              >
                My Orders
              </Link>
            </div>
          </CardContent>
        </Card>
      </main>
    );
  }

  return <>{children}</>;
}
