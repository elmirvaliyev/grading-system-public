// npm run db:reset:dev — DEVELOPMENT ONLY: drops every object of the configured database schema and
// builds it again with db:setup (+ the reference data with --reference).
//
// Refuses when DATABASE_ENV=production, when the database name contains "prod" or "live", and when
// the database is not on this computer (localhost) unless --remote is given. Asks for the database
// name to be typed back unless --yes is given.

import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { loadEnv, target, fail, root } from './env';
import { assertNotProduction } from '@/server/db-env';

async function main() {
  loadEnv();
  const t = target();
  try { assertNotProduction(process.env.DATABASE_URL); } catch (e) { fail((e as Error).message); }
  if (!['localhost', '127.0.0.1', '::1'].includes(t.db.host) && !process.argv.includes('--remote')) fail(`${t.label} is not on this computer. Add --remote if you really mean to reset it.`);
  if (!process.argv.includes('--yes')) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await rl.question(`This DELETES ALL DATA in ${t.label}. Type the database name to continue: `);
    rl.close();
    if (answer.trim() !== t.db.database) fail('Not confirmed — nothing was changed.');
  }
  const sql = `DROP SCHEMA IF EXISTS public CASCADE; CREATE SCHEMA public;`;
  const res = spawnSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), 'db', 'execute', '--url', process.env.DATABASE_URL!, '--stdin'], { cwd: root, env: process.env, input: sql, encoding: 'utf8' });
  if (res.status !== 0) { console.error(res.stdout, res.stderr); fail('Dropping the schema failed.'); }
  console.log(`Schema of ${t.label} emptied.`);
  const run = (script: string, args: string[] = []) => spawnSync(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), script, ...args], { cwd: root, env: process.env, stdio: 'inherit' }).status;
  if (run('scripts/db/setup.ts') !== 0) fail('db:setup failed after the reset.');
  if (process.argv.includes('--reference') && run('scripts/db/seed-reference.ts') !== 0) fail('Loading the reference data failed.');
}

main().catch((e) => { console.error(e); process.exit(1); });
