const { spawnSync } = require('node:child_process');

const prismaEntry = require.resolve('prisma/build/index.js');
const result = spawnSync(process.execPath, [prismaEntry, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: process.env,
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);
