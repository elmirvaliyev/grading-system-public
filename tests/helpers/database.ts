// Throw-away PostgreSQL databases for tests and checks.
//
//   nexora_test_template   built once per test run: migrations + system seed + reference data
//   nexora_test_<name>_<n> a copy of the template for one test file / check run, dropped afterwards
//
// Only databases named nexora_test_* are ever created or dropped (assertTestDatabase), on the server
// given by TEST_DATABASE_ADMIN_URL — never the database in DATABASE_URL of the developer.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PrismaClient } from '@prisma/client';
import { assertTestDatabase, TEST_DB_PREFIX } from '../../src/server/db-env';

export const TEMPLATE_DB = `${TEST_DB_PREFIX}template`;
const root = path.resolve(__dirname, '../..');

export function loadTestEnv() {
  const file = path.join(root, '.env');
  if (fs.existsSync(file) && !process.env.TEST_DATABASE_ADMIN_URL) process.loadEnvFile(file);
  if (!process.env.TEST_DATABASE_ADMIN_URL) throw new Error('TEST_DATABASE_ADMIN_URL is not set (a PostgreSQL account that may create databases). For a local server run "npm run pg:local".');
}

export function urlFor(database: string, extra = 'connection_limit=5') {
  const u = new URL(process.env.TEST_DATABASE_ADMIN_URL!);
  u.pathname = `/${database}`;
  u.search = `?schema=public&${extra}`;
  const url = u.toString();
  assertTestDatabase(url);
  return url;
}

async function admin<T>(fn: (c: PrismaClient) => Promise<T>): Promise<T> {
  const c = new PrismaClient({ datasourceUrl: process.env.TEST_DATABASE_ADMIN_URL });
  try { return await fn(c); } finally { await c.$disconnect(); }
}
const ident = (name: string) => { if (!/^nexora_test_[a-z0-9_]+$/.test(name)) throw new Error(`Refusing database name ${name}`); return `"${name}"`; };

export async function dropDatabase(name: string) {
  await admin(async (c) => {
    await c.$executeRawUnsafe(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`, name);
    await c.$executeRawUnsafe(`drop database if exists ${ident(name)}`);
  });
}

/** Builds the template: empty database → migrations → system seed → reference data. */
export async function buildTemplate() {
  loadTestEnv();
  await dropDatabase(TEMPLATE_DB);
  await admin((c) => c.$executeRawUnsafe(`create database ${ident(TEMPLATE_DB)} encoding 'UTF8' template template0`));
  const env = {
    ...process.env, DATABASE_URL: urlFor(TEMPLATE_DB), DATABASE_ENV: 'test',
    SETUP_COMPANY_NAME: 'Nexora', SETUP_LICENSED_USERS: '1', SETUP_OWNER_EMAIL: 'owner@grading.local', SETUP_OWNER_PASSWORD: 'Owner#Template-2026', SETUP_ADMIN_EMAIL: '',
  };
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, args, { cwd: root, env, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${args.join(' ')} failed:\n${r.stdout}\n${r.stderr}`);
  };
  run([path.join(root, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy']);
  run([path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'scripts/db/setup.ts']);
  run([path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'scripts/db/seed-reference.ts']);
}

/** A fresh copy of the template; returns its connection string. */
export async function createTestDatabase(label: string): Promise<{ name: string; url: string }> {
  loadTestEnv();
  const name = `${TEST_DB_PREFIX}${label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${process.pid}_${Date.now() % 100000}`;
  await dropDatabase(name);
  await admin((c) => c.$executeRawUnsafe(`create database ${ident(name)} template ${ident(TEMPLATE_DB)}`));
  return { name, url: urlFor(name) };
}

/** For a test file: points DATABASE_URL at a fresh copy (call before importing '@/server/db'). */
export async function useTestDatabase(label: string) {
  const t = await createTestDatabase(label);
  process.env.DATABASE_URL = t.url;
  process.env.DATABASE_ENV = 'test';
  return { url: t.url, drop: () => dropDatabase(t.name) };
}
