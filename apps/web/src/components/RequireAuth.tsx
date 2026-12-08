'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { Card, CardContent } from '@/components/ui/Card';

export function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (!loading && !user) {
      const target = encodeURIComponent(pathname || '/');
      router.replace(`/login?next=${target}`);
    }
  }, [loading, user, router, pathname]);

  if (loading) {
    return (
      <main id="main-content" className="mx-auto w-full max-w-4xl flex-1 px-4 py-16 sm:px-6">
        <Card>
          <CardContent className="py-12 text-center text-sm text-[var(--nexora-fg-muted)]">
            Verifying session...
          </CardContent>
        </Card>
      </main>
    );
  }

  if (!user) {
    const loginHref = `/login?next=${encodeURIComponent(pathname || '/')}`;
    return (
      <main id="main-content" className="mx-auto w-full max-w-md flex-1 px-4 py-16 sm:px-6">
        <Card>
          <CardContent className="flex flex-col items-center gap-4 py-10 text-center">
            <h1 className="font-serif text-2xl text-[var(--nexora-fg)]">Sign in required</h1>
            <p className="text-sm text-[var(--nexora-fg-muted)]">
              Please sign in with your NEXORA account to continue.
            </p>
            <Link
              href={loginHref}
              className="inline-flex h-10 items-center rounded-lg bg-[var(--nexora-accent)] px-5 text-sm font-medium text-[var(--nexora-accent-fg)] hover:bg-[var(--nexora-accent-hover)] transition-colors"
            >
              Go to Sign In
            </Link>
          </CardContent>
        </Card>
      </main>
    );
  }

  return <>{children}</>;
}
