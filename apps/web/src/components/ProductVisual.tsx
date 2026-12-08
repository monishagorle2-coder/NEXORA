'use client';

import Image from 'next/image';
import { useState } from 'react';
import { cn } from '@/lib/cn';

export interface ProductVisualProps {
  src: string | null | undefined;
  alt: string;
  label?: string;
  category?: string;
  className?: string;
  priority?: boolean;
}

export function ProductVisual({
  src,
  alt,
  label,
  category,
  className,
  priority = false,
}: ProductVisualProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showImage = Boolean(src) && failedSrc !== src;

  return (
    <div
      className={cn(
        'relative overflow-hidden bg-[var(--nexora-surface-muted)] border border-[var(--nexora-border)]',
        className
      )}
    >
      {showImage && src ? (
        <Image
          src={src}
          alt={alt}
          fill
          priority={priority}
          sizes="(max-width: 768px) 100vw, (max-width: 1200px) 50vw, 33vw"
          className="object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <div className="flex h-full w-full flex-col justify-between p-5 bg-[radial-gradient(circle_at_top_right,var(--nexora-accent-soft),transparent_65%)]">
          <div className="flex items-center justify-between gap-2">
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-[var(--nexora-fg-muted)]">
              {category ?? 'NEXORA'}
            </span>
            <span
              className="h-2 w-2 rounded-full bg-[var(--nexora-accent-ink)]"
              aria-hidden="true"
            />
          </div>
          <div className="space-y-1">
            <p className="font-serif text-xl leading-tight text-[var(--nexora-fg)] line-clamp-2">
              {label ?? alt}
            </p>
            <p className="font-mono text-[11px] text-[var(--nexora-fg-muted)]">
              Studio Hardware Edition
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
