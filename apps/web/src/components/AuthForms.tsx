'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { ApiClientError } from '@/lib/api-client';
import { sanitizeRedirectPath } from '@/lib/format';

export function AuthForm({ mode }: { mode: 'login' | 'register' }) {
  const { user, loading, login, register } = useAuth();
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = sanitizeRedirectPath(searchParams.get('next'));

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!loading && user) {
      router.replace(nextPath);
    }
  }, [loading, user, router, nextPath]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSubmitting(true);

    try {
      if (mode === 'register') {
        await register({ name: name.trim(), email: email.trim(), password });
      } else {
        await login({ email: email.trim(), password });
      }
      router.push(nextPath);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setErrorMessage(err.message);
      } else {
        setErrorMessage('Authentication failed. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const alternateHref =
    nextPath !== '/'
      ? `/${mode === 'login' ? 'register' : 'login'}?next=${encodeURIComponent(nextPath)}`
      : `/${mode === 'login' ? 'register' : 'login'}`;

  return (
    <main id="main-content" className="mx-auto flex w-full max-w-md flex-1 items-center px-4 py-12 sm:px-6">
      <Card className="w-full">
        <CardHeader>
          <div className="mb-1">
            <Badge variant="teal">Session Auth</Badge>
          </div>
          <CardTitle className="font-serif text-3xl font-normal">
            {mode === 'login' ? 'Welcome back' : 'Create your account'}
          </CardTitle>
          <CardDescription>
            {mode === 'login'
              ? 'Sign in with your NEXORA credentials to manage your cart and orders.'
              : 'Register for checkout, saved addresses, and real-time order tracking.'}
          </CardDescription>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <div className="space-y-1.5">
                <label htmlFor="auth-name" className="block text-xs font-medium text-[var(--nexora-fg)]">
                  Full name
                </label>
                <Input
                  id="auth-name"
                  type="text"
                  autoComplete="name"
                  required
                  minLength={2}
                  maxLength={120}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ada Lovelace"
                />
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="auth-email" className="block text-xs font-medium text-[var(--nexora-fg)]">
                Email address
              </label>
              <Input
                id="auth-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="auth-password" className="block text-xs font-medium text-[var(--nexora-fg)]">
                Password
              </label>
              <Input
                id="auth-password"
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                required
                minLength={mode === 'register' ? 8 : 1}
                maxLength={128}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter your password'}
              />
            </div>

            {errorMessage && (
              <p
                role="alert"
                className="rounded-lg border border-[var(--nexora-sand-border)] bg-[var(--nexora-sand-soft)] px-3.5 py-2.5 text-xs text-[var(--nexora-fg)]"
              >
                {errorMessage}
              </p>
            )}

            <Button type="submit" variant="primary" size="lg" className="w-full" disabled={submitting}>
              {submitting
                ? mode === 'login'
                  ? 'Signing in...'
                  : 'Creating account...'
                : mode === 'login'
                  ? 'Sign In'
                  : 'Create Account'}
            </Button>
          </form>

          <p className="mt-6 text-center text-xs text-[var(--nexora-fg-muted)]">
            {mode === 'login' ? 'New to NEXORA? ' : 'Already have an account? '}
            <Link
              href={alternateHref}
              className="font-semibold text-[var(--nexora-accent-ink)] underline underline-offset-4"
            >
              {mode === 'login' ? 'Create an account' : 'Sign in'}
            </Link>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}
