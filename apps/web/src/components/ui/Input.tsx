import type { InputHTMLAttributes, SelectHTMLAttributes } from 'react';
import { cn } from '@/lib/cn';

const fieldBaseClass =
  'w-full rounded-lg border border-[var(--nexora-border-strong)] bg-[var(--nexora-surface)] px-3.5 py-2.5 text-sm text-[var(--nexora-fg)] placeholder:text-[var(--nexora-fg-muted)] transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)] focus-visible:border-[var(--nexora-accent-ink)] disabled:opacity-50';

export function Input({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(fieldBaseClass, className)} {...props} />;
}

export function Select({
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={cn(fieldBaseClass, className)} {...props}>
      {children}
    </select>
  );
}
