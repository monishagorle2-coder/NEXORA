import { FoundationStatus } from '@/components/FoundationStatus';
import { ThemeToggle } from '@/components/ThemeToggle';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import {
  Card,
  CardContent,
  CardDescription,
  CardEyebrow,
  CardHeader,
  CardTitle,
} from '@/components/ui/Card';

const COLOR_TOKENS = [
  {
    name: 'Charcoal',
    hex: '#171B1A',
    role: 'Primary dark canvas & editorial ink',
    swatchClass: 'bg-[#171B1A]',
  },
  {
    name: 'Ivory',
    hex: '#F5F3EE',
    role: 'Primary light canvas & editorial paper',
    swatchClass: 'bg-[#F5F3EE]',
  },
  {
    name: 'Teal',
    hex: '#168875',
    role: 'Precision technology & action accent',
    swatchClass: 'bg-[#168875]',
  },
  {
    name: 'Sand',
    hex: '#D8B989',
    role: 'Warm editorial highlight & secondary tone',
    swatchClass: 'bg-[#D8B989]',
  },
] as const;

const WORKSPACE_SURFACES = [
  {
    packageName: '@nexora/web',
    path: 'apps/web',
    stack: 'Next.js · React · Tailwind CSS',
    target: 'Vercel',
  },
  {
    packageName: '@nexora/api',
    path: 'apps/api',
    stack: 'Express · Node.js · Zod',
    target: 'Render',
  },
  {
    packageName: '@nexora/db',
    path: 'packages/db',
    stack: 'Prisma · PostgreSQL',
    target: 'Neon',
  },
] as const;

export default function HomePage() {
  return (
    <div className="min-h-screen flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-[var(--nexora-accent)] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--nexora-accent-fg)] focus:outline-none focus:ring-2 focus:ring-[var(--nexora-accent-ink)]"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-20 border-b border-[var(--nexora-border)] bg-[var(--nexora-bg)]/90 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-6">
          <div className="flex items-center gap-3">
            <span
              className="inline-flex h-2.5 w-2.5 rounded-full bg-[var(--nexora-teal)]"
              aria-hidden="true"
            />
            <span className="font-sans text-sm font-semibold tracking-[0.2em] uppercase">
              NEXORA
            </span>
            <Badge variant="outline" className="hidden sm:inline-flex">
              M1 Foundation
            </Badge>
          </div>
          <nav aria-label="Primary actions" className="flex items-center gap-3">
            <a
              href="#tokens"
              className="hidden text-xs font-medium text-[var(--nexora-fg-muted)] transition-colors hover:text-[var(--nexora-fg)] sm:inline-block"
            >
              Tokens
            </a>
            <a
              href="#primitives"
              className="hidden text-xs font-medium text-[var(--nexora-fg-muted)] transition-colors hover:text-[var(--nexora-fg)] sm:inline-block"
            >
              Primitives
            </a>
            <ThemeToggle />
          </nav>
        </div>
      </header>

      <main
        id="main-content"
        className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-16 px-6 py-14 sm:py-20"
      >
        <section aria-labelledby="hero-heading" className="grid gap-10 lg:grid-cols-12 lg:items-end">
          <div className="space-y-6 lg:col-span-8">
            <div className="flex flex-wrap items-center gap-2.5">
              <Badge variant="teal">Architecture Verified</Badge>
              <Badge variant="sand">Editorial × Technology</Badge>
            </div>
            <h1
              id="hero-heading"
              className="font-serif text-4xl leading-[1.08] tracking-[-0.025em] sm:text-5xl lg:text-6xl"
            >
              Intelligent Commerce &amp;{' '}
              <span className="italic text-[var(--nexora-accent-ink)]">Inventory</span>{' '}
              Ecosystem.
            </h1>
            <p className="max-w-2xl text-base leading-relaxed text-[var(--nexora-fg-muted)] sm:text-lg">
              Milestone 1 establishes the monorepo foundation across Next.js, Express, and
              Neon PostgreSQL—pairing restrained editorial craft with disciplined systems
              engineering.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-2">
              <a
                href="#tokens"
                className="inline-flex h-11 items-center justify-center rounded-lg bg-[var(--nexora-accent)] px-6 text-sm font-medium text-[var(--nexora-accent-fg)] transition-colors hover:bg-[var(--nexora-accent-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--nexora-bg)]"
              >
                Explore Design Tokens
              </a>
              <a
                href="#status"
                className="inline-flex h-11 items-center justify-center rounded-lg border border-[var(--nexora-border-strong)] px-6 text-sm font-medium text-[var(--nexora-fg)] transition-colors hover:border-[var(--nexora-accent-ink)] hover:text-[var(--nexora-accent-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nexora-accent-ink)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--nexora-bg)]"
              >
                System Topology
              </a>
            </div>
          </div>

          <Card className="lg:col-span-4">
            <CardHeader>
              <CardEyebrow>Design Direction</CardEyebrow>
              <CardTitle>Precision Surface</CardTitle>
              <CardDescription>
                Light Ivory &amp; dark Charcoal modes tuned with zero initial render flash.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 border-t border-[var(--nexora-border)] pt-4">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--nexora-fg-muted)]">Grid Rhythm</span>
                <span className="font-mono">8px / Hairline 1px</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--nexora-fg-muted)]">Numerals</span>
                <span className="font-mono tabular-nums">01 · 24.18 · 99.9%</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--nexora-fg-muted)]">Workspace</span>
                <span className="font-mono">npm workspaces</span>
              </div>
            </CardContent>
          </Card>
        </section>

        <section id="tokens" aria-labelledby="tokens-heading" className="space-y-6">
          <div className="flex flex-col gap-1 border-b border-[var(--nexora-border)] pb-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--nexora-fg-muted)]">
                01 / Visual Tokens
              </p>
              <h2 id="tokens-heading" className="font-serif text-2xl tracking-[-0.02em] sm:text-3xl">
                Core Palette
              </h2>
            </div>
            <p className="text-sm text-[var(--nexora-fg-muted)]">
              Measured contrast across light editorial paper and dark obsidian surfaces.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {COLOR_TOKENS.map((token) => (
              <Card key={token.name} className="overflow-hidden">
                <div
                  className={`h-24 w-full border-b border-[var(--nexora-border)] ${token.swatchClass}`}
                  aria-hidden="true"
                />
                <CardHeader className="p-5 pb-2">
                  <div className="flex items-center justify-between">
                    <CardTitle className="text-base">{token.name}</CardTitle>
                    <span className="font-mono text-xs text-[var(--nexora-fg-muted)]">
                      {token.hex}
                    </span>
                  </div>
                </CardHeader>
                <CardContent className="p-5 pt-0">
                  <p className="text-xs leading-relaxed text-[var(--nexora-fg-muted)]">
                    {token.role}
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>

        <section id="primitives" aria-labelledby="primitives-heading" className="space-y-6">
          <div className="flex flex-col gap-1 border-b border-[var(--nexora-border)] pb-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--nexora-fg-muted)]">
                02 / Typography &amp; Controls
              </p>
              <h2
                id="primitives-heading"
                className="font-serif text-2xl tracking-[-0.02em] sm:text-3xl"
              >
                UI Primitives
              </h2>
            </div>
            <p className="text-sm text-[var(--nexora-fg-muted)]">
              Lightweight, accessible React components with no external UI kit bloat.
            </p>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardEyebrow>Type Specimen</CardEyebrow>
                <CardTitle>Editorial Serif × Technical Sans</CardTitle>
                <CardDescription>
                  Newsreader for expressive headlines paired with Plus Jakarta Sans and
                  JetBrains Mono.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4 border-t border-[var(--nexora-border)] pt-5">
                <div>
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--nexora-fg-muted)]">
                    Display Serif
                  </span>
                  <p className="font-serif text-2xl leading-snug">
                    Quiet luxury meets operational clarity.
                  </p>
                </div>
                <div>
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--nexora-fg-muted)]">
                    Body Sans
                  </span>
                  <p className="text-sm leading-relaxed text-[var(--nexora-fg-muted)]">
                    Structured hierarchy, crisp borders, and deliberate negative space keep
                    dense operational workflows effortless to scan.
                  </p>
                </div>
                <div>
                  <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--nexora-fg-muted)]">
                    Telemetry Mono
                  </span>
                  <p className="font-mono text-xs tabular-nums text-[var(--nexora-accent-ink)]">
                    GET /api/v1/health/database · 200 OK · 12ms
                  </p>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardEyebrow>Interactive Elements</CardEyebrow>
                <CardTitle>Buttons &amp; Status Badges</CardTitle>
                <CardDescription>
                  Keyboard-accessible focus rings and subtle surface transitions.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6 border-t border-[var(--nexora-border)] pt-5">
                <div className="space-y-2.5">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--nexora-fg-muted)]">
                    Button Variants
                  </p>
                  <div className="flex flex-wrap gap-2.5">
                    <Button variant="primary">Primary Action</Button>
                    <Button variant="secondary">Secondary</Button>
                    <Button variant="outline">Outline</Button>
                    <Button variant="ghost">Ghost</Button>
                  </div>
                </div>
                <div className="space-y-2.5">
                  <p className="font-mono text-[11px] uppercase tracking-wider text-[var(--nexora-fg-muted)]">
                    Badge Tokens
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Badge variant="teal">Operational</Badge>
                    <Badge variant="sand">Editorial</Badge>
                    <Badge variant="neutral">Monorepo</Badge>
                    <Badge variant="outline">M1 Scope</Badge>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </section>

        <section id="status" aria-labelledby="status-heading" className="space-y-6">
          <div className="flex flex-col gap-1 border-b border-[var(--nexora-border)] pb-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[var(--nexora-fg-muted)]">
                03 / Infrastructure Readiness
              </p>
              <h2 id="status-heading" className="font-serif text-2xl tracking-[-0.02em] sm:text-3xl">
                Monorepo Architecture
              </h2>
            </div>
            <p className="text-sm text-[var(--nexora-fg-muted)]">
              Clean separation of frontend, API, and database layers.
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-3">
            {WORKSPACE_SURFACES.map((item) => (
              <Card key={item.packageName}>
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <CardEyebrow>{item.path}</CardEyebrow>
                    <Badge variant="outline">{item.target}</Badge>
                  </div>
                  <CardTitle className="font-mono text-base">{item.packageName}</CardTitle>
                  <CardDescription>{item.stack}</CardDescription>
                </CardHeader>
              </Card>
            ))}
          </div>

          <Card>
            <CardHeader>
              <CardEyebrow>Runtime Verification</CardEyebrow>
              <CardTitle>Backend &amp; Neon PostgreSQL Probe</CardTitle>
            </CardHeader>
            <CardContent className="border-t border-[var(--nexora-border)] pt-4">
              <FoundationStatus />
            </CardContent>
          </Card>
        </section>
      </main>

      <footer className="border-t border-[var(--nexora-border)] py-8">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-6 text-xs text-[var(--nexora-fg-muted)] sm:flex-row sm:items-center sm:justify-between">
          <span className="font-mono">NEXORA · M1 Project Foundation</span>
          <span>Next.js · Express · Prisma · Neon PostgreSQL</span>
        </div>
      </footer>
    </div>
  );
}
