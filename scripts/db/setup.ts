// npm run db:setup — builds or updates the database of THIS installation from the repository:
//   1 verify DATABASE_URL / DATABASE_ENV       5 run the system seed (idempotent)
//   2 connect                                  6 verify tables, foreign keys, indexes, custom objects
//   3 refuse production unless --production    7 verify system roles, permissions and lookups
//   4 apply the ordered migrations (incl. SQL)  8 integrity check, then report
// Nothing is ever dropped or reset; running it again only applies what is missing.

import { loadEnv, target, fail, prisma, line } from './env';

async function main() {
  loadEnv();
  const t = target();
  console.log(`\nNexora HR — database setup\nTarget: ${t.label}  (DATABASE_ENV=${t.env})\n`);
  const production = t.env === 'production' || /prod|live/i.test(t.db.database);
  if (production && !process.argv.includes('--production')) {
    fail('This is a production database. Run "npm run db:setup -- --production" to confirm that you mean it.');
  }

  const { db } = await import('@/server/db');
  const I = await import('@/setup/integrity');
  const conn = await I.connectionCheck();
  line('Database connection', conn.ok ? 'OK' : 'FAIL', conn.detail);
  if (!conn.ok) fail('The database is not reachable. Check that PostgreSQL is running, that the database exists (CREATE DATABASE …) and that user and password in DATABASE_URL are right.');

  const m = prisma(['migrate', 'deploy']);
  const applied = (/(\d+) migrations? found/.exec(m.output)?.[1]) ?? '?';
  line('Migrations', m.ok ? 'OK' : 'FAIL', m.ok ? (m.output.includes('No pending migrations') ? `${applied} already applied` : `${applied} in the repository, pending ones applied`) : '');
  if (!m.ok) { console.error(m.output); fail('Applying the migrations failed (see above). Nothing was reset; fix the cause and run db:setup again.'); }

  const { seedSystem } = await import('@/setup/system-seed');
  let seed;
  try { seed = await seedSystem(); } catch (e) { console.error(e); fail('The system seed failed.'); }
  line('System seed', 'OK', seed.done.length ? `${seed.done.length} item(s) added` : 'already in place');

  const checks = [...(await I.structureChecks()), ...(await I.seedChecks()), ...(await I.integrityChecks())];
  for (const c of checks) line(c.name, c.warning ? 'WARN' : c.ok ? 'OK' : 'FAIL', c.detail);
  await db.$disconnect();
  if (seed.credentials.length) {
    console.log('\nAccounts created now (passwords are shown only this once):');
    for (const c of seed.credentials) console.log(`  ${c}`);
  }
  if (checks.some((c) => !c.ok)) fail('The database is NOT ready: see the failed checks above.');
  console.log('\nNexora HR database is ready.\n');
}

main().catch((e) => { console.error(e); process.exit(1); });
