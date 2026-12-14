// Shared start of the database commands: loads .env (values already in the environment win) and
// validates DATABASE_URL / DATABASE_ENV before anything connects.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { databaseEnv, describeUrl, safeLabel, type DatabaseEnv, type DbTarget } from '@/server/db-env';

export const root = path.resolve(__dirname, '../..');

export function loadEnv() {
  const file = path.join(root, '.env');
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

export function target(): { env: DatabaseEnv; db: DbTarget; label: string } {
  const url = process.env.DATABASE_URL;
  if (!url) fail('DATABASE_URL is not set. Copy .env.example to .env and enter the PostgreSQL connection string.');
  const db = describeUrl(url);
  if (db.provider !== 'postgresql') fail(`DATABASE_URL must be a PostgreSQL connection string (postgresql://user:password@host:5432/database). Found: ${safeLabel(db)}`);
  let env: DatabaseEnv;
  try { env = databaseEnv(); } catch (e) { fail((e as Error).message); }
  return { env: env!, db, label: safeLabel(db) };
}

export function fail(message: string): never {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

/** Runs the Prisma CLI with the current environment. */
export function prisma(args: string[]): { ok: boolean; output: string } {
  const res = spawnSync(process.execPath, [path.join(root, 'node_modules/prisma/build/index.js'), ...args], { cwd: root, env: process.env, encoding: 'utf8' });
  return { ok: res.status === 0, output: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

export const line = (name: string, status: string, detail = '') => console.log(`${(name + ' ').padEnd(34, '.')} ${status.padEnd(4)}  ${detail}`);
