import type { Metadata } from 'next';
import { JetBrains_Mono, Newsreader, Plus_Jakarta_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import { ThemeProvider } from '@/components/ThemeProvider';
import { THEME_INIT_SCRIPT } from '@/lib/theme';
import './globals.css';

const sansUi = Plus_Jakarta_Sans({
  subsets: ['latin'],
  variable: '--font-sans-ui',
  display: 'swap',
});

const displaySerif = Newsreader({
  subsets: ['latin'],
  variable: '--font-display-serif',
  style: ['normal', 'italic'],
  display: 'swap',
});

const monoCode = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono-code',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'NEXORA — Intelligent Commerce & Inventory Ecosystem',
  description:
    'NEXORA M1 Foundation: editorial commerce interface, Express API, and Neon PostgreSQL.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${sansUi.variable} ${displaySerif.variable} ${monoCode.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-screen bg-[var(--nexora-bg)] text-[var(--nexora-fg)] transition-colors duration-200">
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
