import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

type BadgeVariant = 'neutral' | 'teal' | 'sand' | 'outline';

const badgeVariants: Record<BadgeVariant, string> = {
  neutral:
    'bg-[var(--nexora-surface-muted)] text-[var(--nexora-fg)] border border-[var(--nexora-border)]',
  teal: 'bg-[var(--nexora-accent-soft)] text-[var(--nexora-accent-ink)] border border-[var(--nexora-accent-border)]',
  sand: 'bg-[var(--nexora-sand-soft)] text-[var(--nexora-sand-ink)] border border-[var(--nexora-sand-border)]',
  outline:
    'bg-transparent text-[var(--nexora-fg-muted)] border border-[var(--nexora-border-strong)]',
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  children: ReactNode;
}

export function Badge({
  variant = 'neutral',
  className,
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium tracking-wide',
        badgeVariants[variant],
        className
      )}
      {...props}
    >
      {children}
    </span>
  );
}
