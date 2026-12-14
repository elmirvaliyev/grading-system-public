// npm run db:seed:reference — DEVELOPMENT / TEST ONLY: loads the Grading Rev1.xlsx positions and
// answers plus three demo accounts (src/setup/reference-data.ts). Refuses production.

import { loadEnv, target, fail } from './env';

async function main() {
  loadEnv();
  const t = target();
  if (t.env === 'production' || /prod|live/i.test(t.db.database)) fail('Reference (demo) data is never loaded into a production database.');
  const { db } = await import('@/server/db');
  const { seedReferenceData, DEMO_USERS } = await import('@/setup/reference-data');
  const done = await seedReferenceData();
  console.log(done.length ? `Reference data: ${done.join('; ')}` : 'Reference data already present.');
  console.log('Demo accounts (development only):');
  for (const u of DEMO_USERS) console.log(`  ${u.role.padEnd(6)} ${u.email}  /  ${u.password}`);
  await db.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
