import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from '@/lib/cn';

type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost';
type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  children: ReactNode;
}

const variantClasses: Record<ButtonVariant, string> = {
  primary:
    'bg-[var(--nexora-accent)] text-[var(--nexora-accent-fg)] border border-transparent hover:bg-[var(--nexora-accent-hover)] shadow-xs',
  secondary:
    'bg-[var(--nexora-surface-muted)] text-[var(--nexora-fg)] border border-[var(--nexora-border)] hover:border-[var(--nexora-border-strong)]',
  outline:
    'bg-transparent text-[var(--nexora-fg)] border border-[var(--nexora-border-strong)] hover:border-[var(--nexora-accent-ink)] hover:text-[var(--nexora-accent-ink)]',
  ghost:
    'bg-transparent text-[var(--nexora-fg-muted)] border border-transparent hover:bg-[var(--nexora-surface-muted)] hover:text-[var(--nexora-fg)]',
};

const sizeClasses: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs rounded-md',
  md: 'h-10 px-4 text-sm rounded-lg',
  lg: 'h-11 px-6 text-sm rounded-lg',
};

export function Button({
  variant = 'primary',
  size = 'md',
  className,
  type = 'button',
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        'inline-flex items-center justify-center gap-2 font-medium tracking-[-0.01em]',
        'transition-colors duration-200 cursor-pointer disabled:pointer-events-none disabled:opacity-50',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--nexora-bg)]',
        variantClasses[variant],
        sizeClasses[size],
        className
      )}
      {...props}
    >
      {children}
    </button>
  );
}
