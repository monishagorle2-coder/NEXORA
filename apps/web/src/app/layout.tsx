import type { Metadata } from 'next';
import { JetBrains_Mono, Newsreader, Plus_Jakarta_Sans } from 'next/font/google';
import type { ReactNode } from 'react';
import { AuthProvider } from '@/components/AuthProvider';
import { SiteFooter } from '@/components/SiteFooter';
import { SiteHeader } from '@/components/SiteHeader';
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
  title: 'NEXORA — Studio Hardware & Desk Ecosystem',
  description:
    'Curated mechanical keyboards, studio acoustics, and machined desk hardware powered by atomic inventory reservation.',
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
      <body className="min-h-screen flex flex-col bg-[var(--nexora-bg)] text-[var(--nexora-fg)] transition-colors duration-200">
        <ThemeProvider>
          <AuthProvider>
            <SiteHeader />
            <div className="flex-1 flex flex-col">{children}</div>
            <SiteFooter />
          </AuthProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
