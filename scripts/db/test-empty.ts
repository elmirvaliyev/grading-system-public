// npm run db:test:empty — the acceptance test of the deployment process:
//
//   blank PostgreSQL database → npm run db:setup → npm run db:check → start the built application →
//   sign in → Core HR / Grading / Admin pages → Structure import → Position import (validates the
//   structure) → Employee import (validates the position) → evaluation answers → a grade is calculated
//
// Nothing is created by hand. The database (nexora_test_empty_*) is created on the server of
// TEST_DATABASE_ADMIN_URL and dropped afterwards (--keep keeps it). Needs a build (npm run build).

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { loadEnv, root, fail, line } from './env';
import { checkPort } from '../isolated';
import { isOurServer, readIdentity } from '../target';
import { urlFor, dropDatabase } from '../../tests/helpers/database';

async function main() {
  loadEnv();
  if (!process.env.TEST_DATABASE_ADMIN_URL) fail('TEST_DATABASE_ADMIN_URL is not set (a PostgreSQL account that may create databases; locally: npm run pg:local).');
  if (!fs.existsSync(path.join(root, process.env.NEXT_DIST_DIR || '.next', 'BUILD_ID'))) fail('No build found. Run "npm run build" first.');
  const name = `nexora_test_empty_${Date.now() % 1_000_000}`;
  const url = urlFor(name, 'connection_limit=5');
  const admin = new PrismaClient({ datasourceUrl: process.env.TEST_DATABASE_ADMIN_URL });
  await admin.$executeRawUnsafe(`create database "${name}" encoding 'UTF8' template template0`);
  await admin.$disconnect();
  console.log(`\nEmpty-database acceptance test on ${name}\n`);
  const env = {
    ...process.env, DATABASE_URL: url, DATABASE_ENV: 'test',
    SETUP_COMPANY_NAME: 'Acceptance Test Company', SETUP_LICENSED_USERS: '5',
    SETUP_OWNER_EMAIL: 'owner@acceptance.test', SETUP_OWNER_PASSWORD: 'Owner#Acceptance-2026',
    SETUP_ADMIN_EMAIL: 'admin@acceptance.test', SETUP_ADMIN_PASSWORD: 'Admin#Acceptance-2026',
  };
  const tsx = (script: string, extra: Record<string, string> = {}) => spawnSync(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), script], { cwd: root, env: { ...env, ...extra }, stdio: 'inherit' }).status === 0;
  let server: ChildProcess | null = null;
  let ok = false;
  try {
    // tables, relations and system data come only from the repository
    const [tables] = await new PrismaClient({ datasourceUrl: url }).$queryRawUnsafe<{ n: bigint }[]>(`select count(*) as n from information_schema.tables where table_schema = 'public'`);
    line('Blank database', Number(tables.n) === 0 ? 'OK' : 'FAIL', `${tables.n} tables before setup`);
    if (!tsx('scripts/db/setup.ts')) throw new Error('db:setup failed');
    if (!tsx('scripts/db/check.ts')) throw new Error('db:check failed');

    const port = checkPort();
    const token = randomBytes(16).toString('hex');
    const base = `http://localhost:${port}`;
    server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port)], { cwd: root, env: { ...env, BASE_URL: base, CHECK_ISOLATED: '1', CHECK_TOKEN: token }, stdio: 'ignore' });
    let up = false;
    for (let i = 0; i < 80 && !up; i++) { up = isOurServer(await readIdentity(base), token); if (!up) await new Promise((r) => setTimeout(r, 500)); }
    line('Application start', up ? 'OK' : 'FAIL', base);
    if (!up) throw new Error('the application did not start');
    ok = tsx('scripts/empty-db-check.ts', { BASE_URL: base, CHECK_ISOLATED: '1', CHECK_TOKEN: token });
  } catch (e) {
    console.error(`\n✖ ${(e as Error).message}`);
  } finally {
    if (server) { const done = new Promise((r) => server!.once('exit', r)); server.kill(); await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]); }
    if (!process.argv.includes('--keep')) await dropDatabase(name);
  }
  console.log(ok ? '\nEMPTY-DATABASE ACCEPTANCE TEST PASSED — no table, relation or record was created by hand.\n' : '\nEMPTY-DATABASE ACCEPTANCE TEST FAILED\n');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
