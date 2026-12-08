import { PrismaClient } from '@nexora/db';

const ALLOWED_LOCAL_ENDPOINT_ID = 'ep-muddy-wave-bets8l7m';
const FORBIDDEN_PRODUCTION_ENDPOINT_ID = 'ep-bitter-boat-bepdm2u8';
const EXPECTED_DATABASE = 'neondb';

export interface DemoImageRepairEntry {
  slug: string;
  expectedOldUrl: string;
  targetUrl: string;
}

export const LOCAL_DEMO_IMAGE_REPAIR_PLAN: ReadonlyArray<DemoImageRepairEntry> = [
  {
    slug: 'nexora-k1-gasket-75-keyboard',
    expectedOldUrl: 'https://images.nexora.example/products/k1-keyboard.jpg',
    targetUrl: '/images/products/k1-keyboard.png',
  },
  {
    slug: 'nexora-k2-low-profile-65',
    expectedOldUrl: 'https://images.nexora.example/products/k2-keyboard.jpg',
    targetUrl: '/images/products/k2-keyboard.png',
  },
  {
    slug: 'monolith-m1-open-back-headphones',
    expectedOldUrl: 'https://images.nexora.example/products/monolith-m1.jpg',
    targetUrl: '/images/products/monolith-m1.png',
  },
  {
    slug: 'arc-desktop-dac-amp',
    expectedOldUrl: 'https://images.nexora.example/products/arc-dac.jpg',
    targetUrl: '/images/products/arc-dac.png',
  },
  {
    slug: 'vektor-machined-laptop-riser',
    expectedOldUrl: 'https://images.nexora.example/products/vektor-riser.jpg',
    targetUrl: '/images/products/vektor-riser.png',
  },
  {
    slug: 'lumen-monitor-light-bar',
    expectedOldUrl: 'https://images.nexora.example/products/lumen-bar.jpg',
    targetUrl: '/images/products/lumen-bar.png',
  },
  {
    slug: 'merino-wool-felt-desk-mat',
    expectedOldUrl: 'https://images.nexora.example/products/merino-mat.jpg',
    targetUrl: '/images/products/merino-mat.png',
  },
  {
    slug: 'aviator-coiled-usbc-cable',
    expectedOldUrl: 'https://images.nexora.example/products/coiled-cable.jpg',
    targetUrl: '/images/products/coiled-cable.png',
  },
];

export function verifySafeLocalRepairTarget(rawUrl: string | undefined): {
  url: string;
  hostname: string;
  endpointId: string;
  database: string;
} {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    throw new Error(
      'Missing DATABASE_URL. This repair script targets only the isolated local Neon branch.'
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('DATABASE_URL must use postgres:// or postgresql://.');
  }

  const hostname = parsed.hostname.trim().toLowerCase();
  const database = parsed.pathname.replace(/^\/+/, '').trim();
  const endpointId = (hostname.split('.')[0] ?? '').replace(/-pooler$/, '');

  if (
    hostname.includes(FORBIDDEN_PRODUCTION_ENDPOINT_ID) ||
    endpointId === FORBIDDEN_PRODUCTION_ENDPOINT_ID
  ) {
    throw new Error(
      `Refusing to run repair script against production endpoint ${FORBIDDEN_PRODUCTION_ENDPOINT_ID}.`
    );
  }

  if (endpointId !== ALLOWED_LOCAL_ENDPOINT_ID || database !== EXPECTED_DATABASE) {
    throw new Error(
      `Refusing to run repair script: expected endpoint ${ALLOWED_LOCAL_ENDPOINT_ID} and database ${EXPECTED_DATABASE}, got endpoint "${endpointId}" and database "${database}".`
    );
  }

  return {
    url: trimmed,
    hostname,
    endpointId,
    database,
  };
}

interface MatchedProductImageRow {
  imageId: string;
  productId: string;
  slug: string;
  imageUrl: string;
}

async function run(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const target = verifySafeLocalRepairTarget(process.env.DATABASE_URL);

  const prisma = new PrismaClient({
    datasources: { db: { url: target.url } },
  });

  try {
    const dbMeta = await prisma.$queryRawUnsafe<Array<{ db: string; schema: string }>>(
      `SELECT current_database() AS "db", current_schema() AS "schema"`
    );
    if (dbMeta[0]?.db !== EXPECTED_DATABASE || dbMeta[0]?.schema !== 'public') {
      throw new Error(
        `Unexpected live database metadata: ${JSON.stringify(dbMeta[0] ?? null)}`
      );
    }

    const slugs = LOCAL_DEMO_IMAGE_REPAIR_PLAN.map((entry) => entry.slug);
    const planBySlug = new Map(LOCAL_DEMO_IMAGE_REPAIR_PLAN.map((entry) => [entry.slug, entry]));

    const result = await prisma.$transaction(
      async (tx) => {
        const existingRows = await tx.$queryRawUnsafe<MatchedProductImageRow[]>(
          `SELECT
             pi."id"::text AS "imageId",
             p."id"::text AS "productId",
             p."slug" AS "slug",
             pi."imageUrl" AS "imageUrl"
           FROM "ProductImage" pi
           JOIN "Product" p ON p."id" = pi."productId"
           WHERE p."slug" = ANY($1::text[])
           ORDER BY p."slug" ASC, pi."sortOrder" ASC`,
          slugs
        );

        const toUpdate: Array<{
          imageId: string;
          slug: string;
          fromUrl: string;
          toUrl: string;
        }> = [];
        const alreadyRepaired: string[] = [];

        for (const row of existingRows) {
          const expected = planBySlug.get(row.slug);
          if (!expected) {
            throw new Error(`Unexpected product slug matched: ${row.slug}`);
          }
          if (row.imageUrl === expected.expectedOldUrl) {
            toUpdate.push({
              imageId: row.imageId,
              slug: row.slug,
              fromUrl: row.imageUrl,
              toUrl: expected.targetUrl,
            });
          } else if (row.imageUrl === expected.targetUrl) {
            alreadyRepaired.push(row.slug);
          } else {
            throw new Error(
              `Aborting repair: unexpected imageUrl "${row.imageUrl}" on product "${row.slug}"`
            );
          }
        }

        if (toUpdate.length > LOCAL_DEMO_IMAGE_REPAIR_PLAN.length) {
          throw new Error(
            `Aborting repair: expected at most ${LOCAL_DEMO_IMAGE_REPAIR_PLAN.length} rows to update, found ${toUpdate.length}`
          );
        }

        const uniqueToUpdateSlugs = new Set(toUpdate.map((u) => u.slug));
        if (uniqueToUpdateSlugs.size !== toUpdate.length) {
          throw new Error('Aborting repair: duplicate ProductImage records matched for a single slug');
        }

        if (!apply) {
          return {
            mode: 'dry-run' as const,
            endpointId: target.endpointId,
            hostname: target.hostname,
            database: target.database,
            matchedRows: existingRows.length,
            plannedUpdates: toUpdate,
            alreadyRepairedSlugs: alreadyRepaired,
          };
        }

        let updatedCount = 0;
        for (const item of toUpdate) {
          const affected = await tx.$executeRawUnsafe(
            `UPDATE "ProductImage"
             SET "imageUrl" = $1
             WHERE "id" = $2::uuid
               AND "imageUrl" = $3`,
            item.toUrl,
            item.imageId,
            item.fromUrl
          );
          if (affected !== 1) {
            throw new Error(
              `Aborting repair: expected 1 updated row for ${item.slug}, got ${affected}`
            );
          }
          updatedCount += Number(affected);
        }

        return {
          mode: 'applied' as const,
          endpointId: target.endpointId,
          hostname: target.hostname,
          database: target.database,
          updatedCount,
          updatedRows: toUpdate,
          alreadyRepairedSlugs: alreadyRepaired,
        };
      },
      { timeout: 60_000 }
    );

    console.info(JSON.stringify(result, null, 2));
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  run().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'Local demo image repair failed';
    console.error(message);
    process.exit(1);
  });
}
