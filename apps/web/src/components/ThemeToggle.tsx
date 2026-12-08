'use client';

import { useTheme } from '@/components/ThemeProvider';
import { cn } from '@/lib/cn';

export function ThemeToggle({ className }: { className?: string }) {
  const { theme, mounted, toggleTheme } = useTheme();
  const isDark = mounted && theme === 'dark';

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={
        mounted
          ? isDark
            ? 'Switch to light theme'
            : 'Switch to dark theme'
          : 'Toggle color theme'
      }
      aria-pressed={isDark}
      className={cn(
        'inline-flex items-center gap-2 rounded-full border border-[var(--nexora-border-strong)]',
        'bg-[var(--nexora-surface)] px-2.5 sm:px-3.5 py-1.5 text-xs font-medium tracking-wide',
        'text-[var(--nexora-fg)] transition-colors duration-200 shrink-0',
        'hover:border-[var(--nexora-accent-ink)] hover:text-[var(--nexora-accent-ink)]',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--nexora-bg)]',
        className
      )}
    >
      <span className="inline-flex h-4 w-4 items-center justify-center" aria-hidden="true">
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          className="hidden h-3.5 w-3.5 dark:block"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z"
          />
        </svg>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          className="block h-3.5 w-3.5 dark:hidden"
        >
          <circle cx="12" cy="12" r="4" />
          <path
            strokeLinecap="round"
            d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"
          />
        </svg>
      </span>
      <span className="hidden sm:inline font-mono uppercase">
        <span className="inline dark:hidden">Light</span>
        <span className="hidden dark:inline">Dark</span>
      </span>
    </button>
  );
}
