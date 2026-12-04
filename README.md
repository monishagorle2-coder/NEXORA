# NEXORA — Intelligent Commerce & Inventory Ecosystem

Milestone 1 (**M1 — Project Foundation**) establishes the npm workspaces monorepo, design system tokens, Express API health foundation, and Neon PostgreSQL + Prisma setup.

## Architecture

- **`apps/web`** (`@nexora/web`) — Next.js App Router, React, TypeScript, Tailwind CSS (deployment target: **Vercel**)
- **`apps/api`** (`@nexora/api`) — Express, Node.js, TypeScript, Zod (deployment target: **Render**)
- **`packages/db`** (`@nexora/db`) — Prisma (`6.19.3`) schema, migrations, and shared database client (target: **Neon PostgreSQL**)

## Prerequisites

- **Node.js** `>= 22.0.0` (verified on `v24.18.0`)
- **npm** `>= 10.0.0` (verified on `11.16.0`)
- A **Neon PostgreSQL** project (for live database connectivity and migrations)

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

   Copy `.env.example` to `.env` at the repository root (or configure app-specific `.env` files using `apps/api/.env.example`, `apps/web/.env.example`, and `packages/db/.env.example`):

   - `DATABASE_URL` — Neon **pooled** connection string (`-pooler` hostname) for runtime queries.
   - `DIRECT_URL` — Neon **direct** connection string (without `-pooler`) for Prisma migrations (`prisma migrate`).
   - `CORS_ORIGIN` — Comma-separated allowed frontend origins (e.g. `http://localhost:3000`).
   - `NEXT_PUBLIC_API_URL` — Public base URL of `@nexora/api` (e.g. `http://localhost:4000`).

4. **Validate Prisma schema and run migrations** (once Neon credentials are set):

   ```bash
   npm run db:validate
   npm run db:migrate:dev
   ```

## Workspace Scripts

Run from the repository root:

- `npm run dev:api` — Start Express API in watch mode (`http://localhost:4000`)
- `npm run dev:web` — Start Next.js dev server (`http://localhost:3000`)
- `npm run build` — Generate Prisma client and build `@nexora/db`, `@nexora/api`, and `@nexora/web`
- `npm run typecheck` — Run strict TypeScript checks across all workspaces
- `npm run lint` — Run ESLint on `@nexora/web`
- `npm run test` — Run Vitest suites across workspaces
- `npm run db:generate` — Generate Prisma Client
- `npm run db:validate` — Validate `packages/db/prisma/schema.prisma`
- `npm run db:migrate` — Deploy Prisma migrations (`prisma migrate deploy`)

## API Endpoints (M1)

- `GET /api/v1/health` — Service liveness probe
- `GET /api/v1/health/database` — Executes `SELECT 1` against PostgreSQL and returns `200` when connected or `503` when unreachable

## Deployment Targets

- **Frontend (`apps/web`) — Vercel**: Set Root Directory to `apps/web` (or monorepo build command `npm run build --workspace=@nexora/web`) and configure `NEXT_PUBLIC_API_URL`.
- **Backend (`apps/api`) — Render**: Build command `npm install && npm run db:generate && npm run build --workspace=@nexora/db && npm run build --workspace=@nexora/api`; Start command `npm run start --workspace=@nexora/api`. Configure `DATABASE_URL`, `CORS_ORIGIN`, and `NODE_ENV=production`.
- **Database — Neon**: Use `-pooler` URL for `DATABASE_URL` and non-pooler URL for `DIRECT_URL`.
