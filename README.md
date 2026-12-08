# NEXORA — Intelligent Commerce & Inventory Ecosystem

NEXORA is an npm workspaces monorepo implementing a full-stack e-commerce platform with atomic inventory reservations, Razorpay test-mode payment settlement and webhook verification, cookie-based session authentication with Origin-based CSRF protection, customer storefront, and admin console.

## Architecture

- **`apps/web`** (`@nexora/web`) — Next.js App Router, React, TypeScript, Tailwind CSS (deployment target: **Vercel**)
- **`apps/api`** (`@nexora/api`) — Express, Node.js, TypeScript, Zod (deployment target: **Render**)
- **`packages/db`** (`@nexora/db`) — Prisma (`6.19.3`) schema, migrations, and shared database client (target: **Neon PostgreSQL**)

## Prerequisites

- **Node.js** `>= 22.0.0` (verified on `v24.18.0`)
- **npm** `>= 10.0.0` (verified on `11.16.0`)
- A **Neon PostgreSQL** project (with isolated development/test branches for migrations, seeding, and integration testing)

## Setup

1. **Install dependencies** from the repository root:

   ```bash
   npm install
   ```

2. **Generate the Prisma Client**:

   ```bash
   npm run db:generate
   ```

3. **Configure environment variables**:

   Copy `.env.example` to `.env` at the repository root (or configure app-specific `.env` files using `apps/api/.env.example`, `apps/web/.env.example`, and `packages/db/.env.example`). Never commit real credentials or `.env` files.

   Key variable groups:
   - **Runtime Database (`DATABASE_URL`, `DIRECT_URL`)**: Neon pooled (`-pooler`) URL for runtime queries and direct (non-pooler) URL for Prisma CLI / migrations.
   - **API Server & Security (`NODE_ENV`, `PORT`, `CORS_ORIGIN`, `LOG_LEVEL`, `COOKIE_SAME_SITE`, `SESSION_TTL_HOURS`)**: `CORS_ORIGIN` lists allowed browser origins (no `*`). `COOKIE_SAME_SITE` defaults to `lax`.
   - **Razorpay Test Gateway (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`)**: Requires `rzp_test_*` credentials (`rzp_live_*` is blocked by the test-mode guard).
   - **Frontend Proxy (`API_INTERNAL_URL`, `NEXT_PUBLIC_API_URL`)**: `API_INTERNAL_URL` sets the build-time rewrite destination for `/api/v1/:path*` in `apps/web/next.config.ts`.
   - **Isolated Seeding (`SEED_DATABASE_URL`, optional `PRODUCTION_DATABASE_HOST`)**: Explicit non-production target required by `npm run seed --workspace=@nexora/api`. Never falls back to `DATABASE_URL`.
   - **Isolated Integration Testing (`MIGRATION_TEST_DATABASE_URL`, `MIGRATION_TEST_DIRECT_URL`)**: Pooled and direct URLs for a disposable Neon test branch. Must never match `DATABASE_URL`, `DIRECT_URL`, or production targets.

4. **Validate Prisma schema and run migrations** (against your dev/test branch):

   ```bash
   npm run db:validate
   npm run db:migrate:dev
   ```

5. **Seed demo data (non-production database only)**:

   ```bash
   SEED_DATABASE_URL="postgresql://..." npm run seed --workspace=@nexora/api
   ```

## Workspace Scripts

Run from the repository root:

- `npm run dev:api` — Start Express API in watch mode (`http://localhost:4000`)
- `npm run dev:web` — Start Next.js dev server (`http://localhost:3000`)
- `npm run build` — Generate Prisma client and build `@nexora/db`, `@nexora/api`, and `@nexora/web`
- `npm run typecheck` — Run strict TypeScript checks across all workspaces
- `npm run lint` — Run ESLint on `@nexora/web`
- `npm run test` — Run Vitest unit and integration suites across workspaces (integration suites skip automatically with an explicit message if `MIGRATION_TEST_DATABASE_URL` and `MIGRATION_TEST_DIRECT_URL` are not set)
- `npm run db:generate` — Generate Prisma Client
- `npm run db:validate` — Validate `packages/db/prisma/schema.prisma`
- `npm run db:migrate` — Deploy Prisma migrations (`prisma migrate deploy`)

## Isolated Integration Testing

Live PostgreSQL integration suites (`inventoryReservation.integration.test.ts`, `inventoryConfirmation.integration.test.ts`, `purchaseJourney.integration.test.ts`, and `m4Storefront.integration.test.ts`) validate `MIGRATION_TEST_DATABASE_URL` and `MIGRATION_TEST_DIRECT_URL` via `apps/api/tests/helpers/integrationDb.ts`:

- When **both** `MIGRATION_TEST_DATABASE_URL` and `MIGRATION_TEST_DIRECT_URL` are absent, integration suites **skip cleanly** with an explicit message rather than connecting to `DATABASE_URL` or any default database.
- When configured, the test guard verifies Neon `-pooler` vs direct separation, matching endpoint/database parity, and **rejects** any URL matching `DATABASE_URL`, `DIRECT_URL`, `PRODUCTION_DATABASE_HOST`, or databases named `prod` / `production`.

## Security & Deployment (Vercel → Render → Neon)

- **Frontend (`apps/web`) — Vercel**:
  - Proxies `/api/v1/:path*` same-origin via `apps/web/next.config.ts` using `API_INTERNAL_URL` (evaluated at **`next build`** time).
  - Set `API_INTERNAL_URL` to your `https://<service>.onrender.com` API URL and rebuild `@nexora/web` whenever it changes.
- **Backend (`apps/api`) — Render**:
  - Build command: `npm install && npm run db:generate && npm run build --workspace=@nexora/db && npm run build --workspace=@nexora/api`
  - Start command: `npm run start --workspace=@nexora/api`
  - Required env vars: `NODE_ENV=production`, `DATABASE_URL`, `CORS_ORIGIN=https://<your-app>.vercel.app`, `COOKIE_SAME_SITE=lax`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`.
  - Browser state-changing endpoints (`POST`, `PUT`, `PATCH`, `DELETE`) enforce Origin-based CSRF validation against `CORS_ORIGIN` (with `POST /api/v1/webhooks/razorpay` exempt and protected by mandatory raw-body HMAC signature verification).
- **Database — Neon**:
  - Use `-pooler` URL for `DATABASE_URL` and non-pooler URL for `DIRECT_URL`.
