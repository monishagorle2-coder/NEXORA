import { PrismaClient } from '@nexora/db';
import { runDemoSeed } from '../services/seed.service';
import { resolveExplicitSeedDatabaseUrl } from './seedGuard';

async function main(): Promise<void> {
  const url = resolveExplicitSeedDatabaseUrl();
  const prisma = new PrismaClient({ datasources: { db: { url } } });

  try {
    const summary = await runDemoSeed({}, { client: prisma });
    console.info(JSON.stringify({ status: 'seeded', summary }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Seed failed';
  console.error(message);
  process.exit(1);
});
