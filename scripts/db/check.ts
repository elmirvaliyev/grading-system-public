// npm run db:check — read-only health check of the configured database: connection, migrations,
// tables, foreign keys, indexes, check constraints and triggers, system seed, orphans, duplicate
// business keys, invalid hierarchy and broken relations, text ↔ ID consistency of the shared HR data
// (warnings; --details lists the records). Exit code 1 when anything fails.

import { loadEnv, target, line, fail } from './env';

async function main() {
  loadEnv();
  const t = target();
  console.log(`\nNexora HR — database check\nTarget: ${t.label}  (DATABASE_ENV=${t.env})\n`);
  const { db } = await import('@/server/db');
  const I = await import('@/setup/integrity');
  const conn = await I.connectionCheck();
  line('Database connection', conn.ok ? 'OK' : 'FAIL', conn.detail);
  if (!conn.ok) fail('The database is not reachable.');
  const structure = await I.structureChecks();
  for (const c of structure) line(c.name, c.warning ? 'WARN' : c.ok ? 'OK' : 'FAIL', c.detail);
  // without the tables the content checks cannot run: say so instead of failing with a stack trace
  if (structure.slice(0, 2).some((c) => !c.ok)) { await db.$disconnect(); fail('The database is not set up (migrations / tables missing). Run "npm run db:setup" for this database.'); }
  const checks = [...structure, ...(await I.seedChecks()), ...(await I.integrityChecks())];
  for (const c of checks.slice(structure.length)) line(c.name, c.warning ? 'WARN' : c.ok ? 'OK' : 'FAIL', c.detail);
  const consistency = await I.consistencyChecks();
  for (const c of consistency.checks) line(c.name, c.warning ? 'WARN' : 'OK', c.detail);
  if (process.argv.includes('--details')) {
    for (const i of consistency.issues) console.log(`  ${i.relation.padEnd(9)} ${i.kind.padEnd(13)} ${i.record} ${i.code}  text: ${i.textValue}  |  id: ${i.idValue}`);
  } else if (consistency.issues.length) console.log('  (npm run db:check -- --details lists the records)');
  await db.$disconnect();
  if (checks.some((c) => !c.ok)) fail('Database check FAILED.');
  console.log('\nDatabase check passed.\n');
}

main().catch((e) => { console.error(e); process.exit(1); });
