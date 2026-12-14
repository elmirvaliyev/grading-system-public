// Runs the HTTP checks against a throw-away PostgreSQL database (nexora_test_*: migrations + system
// seed + reference data, tests/helpers/database.ts), served by its own server on a separate port.
// The live database and the server people are using are never touched.
//
//   tsx scripts/isolated.ts pages forms restart
//
// Port: CHECK_PORT from the environment, else CHECK_PORT from .env, else 3210. The run stops if that
// port is already in use (it never talks to a server it did not start), and every check script
// verifies the identity of the target before it sends anything (scripts/target.ts).
//
// Requires a build (npm run build).

import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { abortTest, isOurServer, readIdentity } from './target';
import { buildTemplate, createTestDatabase, dropDatabase } from '../tests/helpers/database';

const root = path.resolve(__dirname, '..');

/** The check port configured for this application. */
export function checkPort(): number {
  const fromFile = /^\s*CHECK_PORT\s*=\s*"?(\d+)"?\s*$/m.exec(fs.existsSync(path.join(root, '.env')) ? fs.readFileSync(path.join(root, '.env'), 'utf8') : '')?.[1];
  const port = Number(process.env.CHECK_PORT ?? fromFile ?? 3210);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) abortTest(`CHECK_PORT "${process.env.CHECK_PORT ?? fromFile}" is not a valid port.`);
  return port;
}

const portInUse = (port: number) => new Promise<boolean>((resolve) => {
  const s = net.connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
  s.setTimeout(1500, () => { s.destroy(); resolve(false); });
});

export interface Isolated { url: string; env: NodeJS.ProcessEnv; copy: string; stop: () => Promise<void>; restart: (whileStopped?: () => void) => Promise<void>; run: (args: string[]) => Promise<number> }

/** Copies the database, starts a server on it and proves that the server answering is that one. */
export async function startIsolated(label: string, prepare?: (run: (args: string[]) => Promise<number>, env: NodeJS.ProcessEnv) => Promise<void>): Promise<Isolated> {
  // NEXT_DIST_DIR (next.config.mjs) lets the checks use their own build while a dev server uses .next
  if (!fs.existsSync(path.join(root, process.env.NEXT_DIST_DIR || '.next', 'BUILD_ID'))) throw new Error('No build found. Run "npm run build" first.');
  const port = checkPort();
  if (await portInUse(port)) {
    const id = await readIdentity(`http://localhost:${port}`);
    abortTest(`port ${port} is already in use${id?.app ? ` by "${id.app}"` : ' by another program'}. The checks only talk to a server they start themselves. Free the port or set CHECK_PORT to another one.`);
  }
  // a fresh template (the current migrations and seed), then this run's own copy of it
  await buildTemplate();
  const testDb = await createTestDatabase(`check_${label}`);
  const copy = testDb.name;
  const token = randomBytes(16).toString('hex');
  const url = `http://localhost:${port}`;
  const env = { ...process.env, DATABASE_URL: testDb.url, DATABASE_ENV: 'test', BASE_URL: url, CHECK_ISOLATED: '1', CHECK_TOKEN: token };
  let server: ChildProcess | null = null;

  const run = (args: string[]) => new Promise<number>((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), ...args], { cwd: root, env, stdio: 'inherit' });
    child.on('exit', (code) => resolve(code ?? 1));
  });
  const start = async () => {
    server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port)], { cwd: root, env, stdio: 'ignore' });
    for (let i = 0; i < 80; i++) {
      if (server.exitCode !== null) break;
      // not just "something answers": it must be this application, isolated, with this run's token
      if (isOurServer(await readIdentity(url), token)) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    await stop();
    abortTest(`the check server did not come up on port ${port} as the isolated Grading Management System.`);
  };
  const stop = async () => {
    if (!server) return;
    const done = new Promise((r) => server!.once('exit', r));
    server.kill();
    await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
    server = null;
  };
  const cleanup = async () => {
    await stop();
    await dropDatabase(copy);
  };

  console.log(`Running on the throw-away PostgreSQL database ${copy} at ${url}; the live system is not touched.\n`);
  try {
    // the copy gets the platform defaults (menu, modules, permissions) if the live database does not have them yet
    if (await run(['scripts/apply-platform.ts'])) throw new Error('Could not prepare the database copy.');
    if (prepare) await prepare(run, env);
    await start();
  } catch (e) {
    await cleanup();
    throw e;
  }
  return { url, env, copy, run, stop: cleanup, restart: async (whileStopped?: () => void) => { await stop(); whileStopped?.(); await start(); } };
}

const STEPS: Record<string, string[][]> = {
  pages: [['scripts/smoke.ts']],
  // before core: it closes the active period (the dashboard without one is checked there)
  dashboard: [['scripts/dashboard-check.ts']],
  // competencies (G1): screens, rights, search APIs and the link → profile → activation flow in a browser
  competency: [['scripts/competency-check.ts']],
  // the position picker of the competency form: search, multi-choice, save → plan → confirm, the active profile kept
  picker: [['scripts/competency-picker-check.ts']],
  // competency assessment (G2): model, period, participants, the rater's form, HR review and publication, with real screens
  assessment: [['scripts/competency-assessment-check.ts']],
  // competency periods (G3): closing, the frozen period, archive, comparison and Excel export, with real screens
  closing: [['scripts/competency-close-check.ts']],
  forms: [['scripts/forms-check.ts']],
  platform: [['scripts/platform-check.ts']],
  import: [['scripts/import-check.ts']],
  license: [['scripts/license-check.ts']],
  core: [['scripts/core-check.ts']],
  // structure archive (docs/11 F): a first structure change today, then the server restarted with the next business
  // day for a second one (activations take effect only "today"); run on its own copy (check:archive)
  archive: [['scripts/archive-check.ts', 'first'], ['@next-day'], ['scripts/archive-check.ts', 'second']],
  // results calculated by the current code (the copy's setup) against Excel; B3 attribute comparison
  parity: [['scripts/attribute-compare.ts'], ['scripts/parity-db.ts']],
  // save branding, restart the server, and ask the restarted server for it
  restart: [['scripts/branding-restart-check.ts', 'set'], ['@restart'], ['scripts/branding-restart-check.ts', 'verify'], ['scripts/branding-restart-check.ts', 'reset']],
};

async function main() {
  const wanted = process.argv.slice(2);
  if (!wanted.length || wanted.some((w) => !(w in STEPS))) throw new Error(`usage: isolated.ts ${Object.keys(STEPS).join(' | ')}`);
  const iso = await startIsolated('check');
  let failed = 0;
  try {
    for (const name of wanted) {
      for (const step of STEPS[name]) {
        if (step[0] === '@restart') { await iso.restart(); console.log('     (check server restarted)'); continue; }
        if (step[0] === '@next-day') {
          // the business day of the test database only (honoured with DATABASE_ENV=test), for the server and the next steps
          const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
          iso.env.NEXORA_BUSINESS_DAY = new Date(new Date(`${today}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
          await iso.restart();
          console.log(`     (check server restarted with the business day ${iso.env.NEXORA_BUSINESS_DAY})`);
          continue;
        }
        if (await iso.run(step)) failed++;
      }
    }
  } finally {
    await iso.stop();
  }
  process.exit(failed ? 1 : 0);
}

if (require.main === module) main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
