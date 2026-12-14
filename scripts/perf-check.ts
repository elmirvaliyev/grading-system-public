// Measures the screens in a real browser against a throw-away database (nexora_test_*), with its own server on
// PERF_PORT (default 3211). Nothing else is touched: the dev server's build directory (.next) is never used.
//
//   npx tsx scripts/perf-check.ts prod     next start on the build in NEXT_DIST_DIR (e.g. .next-check)
//   npx tsx scripts/perf-check.ts dev      next dev with its own build directory .next-perf (cold start)
//
//   PERF_DB=reference (default)  a copy of the reference data (an active grading period with results)
//   PERF_DB=dev                  a copy of the development database (pg_dump of DATABASE_URL in .env, read only)
//                                restored into nexora_test_perf_*; a structure draft is added to the copy
//   PERF_REPEATS=5               repeat menu navigations per page
//
// Per page: the first open (a full document load: server response, DOM ready, content painted, HTML bytes) and
// the menu navigation (click → new content painted), first and repeat visits, with median and slowest; whether the
// document was reloaded; the database queries the server ran meanwhile (count, total ms, repeated statements and any
// write during a read). Needs Edge or Chrome (puppeteer-core).

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import puppeteer, { type Page } from 'puppeteer-core';
import { buildTemplate, createTestDatabase, dropDatabase, urlFor } from '../tests/helpers/database';

const root = path.resolve(__dirname, '..');
const mode = process.argv[2] === 'dev' ? 'dev' : 'prod';
const source = process.env.PERF_DB === 'dev' ? 'dev' : 'reference';
const port = Number(process.env.PERF_PORT ?? 3211);
const url = `http://localhost:${port}`;
const REPEATS = Number(process.env.PERF_REPEATS ?? 5);
const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
const PG_BIN = ['C:/Program Files/PostgreSQL/18/bin', 'C:/Program Files/PostgreSQL/17/bin'].find((d) => fs.existsSync(path.join(d, 'pg_dump.exe')));

const inUse = (p: number) => new Promise<boolean>((res) => { const s = net.connect({ port: p, host: '127.0.0.1' }); s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); });
const median = (a: number[]) => { const b = [...a].sort((x, y) => x - y); return b[Math.floor(b.length / 2)]; };
const lines: { t: number; s: string }[] = [];

// clicks the link and resolves when the new page's content is in <main> and painted
const NAVIGATE = `(async () => {
  const h = HREF;
  const before = document.querySelector('main') ? document.querySelector('main').innerHTML : '';
  const a = document.querySelector('a[data-nav-link][href="' + h + '"]') || document.querySelector('main a[href="' + h + '"]');
  if (!a) return -1;
  performance.clearResourceTimings();
  const start = performance.now();
  a.click();
  const ok = await new Promise((res) => { const tick = () => { const m = document.querySelector('main'); if (location.pathname + location.search === h && m && m.innerHTML !== before && !m.querySelector('[data-loading]')) res(true); else if (performance.now() - start > 20000) res(false); else requestAnimationFrame(tick); }; tick(); });
  if (!ok) return -2;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const total = performance.now() - start;
  const rsc = performance.getEntriesByType('resource').filter((e) => e.name.includes('_rsc=')).pop();
  const fetchMs = rsc ? rsc.responseEnd - start : 0;
  return { total: Math.round(total), fetch: Math.round(fetchMs), client: Math.round(total - fetchMs) };
})()`;

/** The development database restored into a throw-away copy (pg_dump reads only). */
async function devCopy(): Promise<{ name: string; url: string }> {
  if (!PG_BIN) throw new Error('pg_dump not found');
  const env = fs.readFileSync(path.join(root, '.env'), 'utf8');
  const src = new URL(/^\s*DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(env)![1].trim());
  if (/live/i.test(src.pathname)) throw new Error('refusing to read a live database');
  const name = `nexora_test_perf_${process.pid}`;
  await dropDatabase(name);
  const target = new URL(urlFor(name));
  const adminUrl = new URL(process.env.TEST_DATABASE_ADMIN_URL!);
  const { PrismaClient } = await import('@prisma/client');
  const c = new PrismaClient({ datasourceUrl: adminUrl.toString() });
  await c.$executeRawUnsafe(`create database "${name}" encoding 'UTF8' template template0`);
  await c.$disconnect();
  const file = path.join(os.tmpdir(), `${name}.dump`);
  const pgEnv = (u: URL) => ({ ...process.env, PGPASSWORD: decodeURIComponent(u.password) });
  execFileSync(path.join(PG_BIN, 'pg_dump.exe'), ['-h', src.hostname, '-p', src.port, '-U', decodeURIComponent(src.username), '-Fc', '-f', file, src.pathname.slice(1)], { env: pgEnv(src), stdio: 'ignore' });
  execFileSync(path.join(PG_BIN, 'pg_restore.exe'), ['-h', target.hostname, '-p', target.port, '-U', decodeURIComponent(adminUrl.username), '-d', name, '--no-owner', file], { env: pgEnv(adminUrl), stdio: 'ignore' });
  fs.rmSync(file, { force: true });
  return { name, url: target.toString() };
}

async function main() {
  if (await inUse(port)) throw new Error(`port ${port} is in use — set PERF_PORT`);
  const dist = mode === 'dev' ? '.next-perf' : process.env.NEXT_DIST_DIR || '.next';
  if (dist === '.next' && mode === 'prod' && !process.env.PERF_ALLOW_DOT_NEXT) throw new Error('set NEXT_DIST_DIR to a build of its own (the dev server uses .next)');
  if (mode === 'prod' && !fs.existsSync(path.join(root, dist, 'BUILD_ID'))) throw new Error(`no build in ${dist}`);
  if (mode === 'dev') fs.rmSync(path.join(root, dist), { recursive: true, force: true });
  if (source === 'reference') await buildTemplate();
  const testDb = source === 'dev' ? await devCopy() : await createTestDatabase('perf');
  let server: ChildProcess | null = null;
  try {
    const env = { ...process.env, DATABASE_URL: testDb.url, DATABASE_ENV: 'test', NEXT_DIST_DIR: dist, DB_QUERY_LOG: '1', BASE_URL: url };
    const tsx = (args: string[]) => new Promise((r) => spawn(process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), ...args], { cwd: root, env: { ...env, DB_QUERY_LOG: '' }, stdio: 'inherit' }).on('exit', r));
    await tsx(['scripts/apply-platform.ts']);
    // the copy only: a known password for the administrator, and a structure draft to open
    await tsx(['scripts/perf-prepare.ts']);
    const prep = JSON.parse(fs.readFileSync(path.join(os.tmpdir(), `nexora-perf-${new URL(testDb.url).pathname.slice(1)}.json`), 'utf8')) as { draftId: number | null; closedPeriodId: number | null; activePeriod: boolean; counts: Record<string, number> };
    console.log(`data (${source}): ${JSON.stringify(prep.counts)}; active grading period: ${prep.activePeriod ? 'yes' : 'no'}`);
    const t0 = Date.now();
    server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), mode === 'dev' ? 'dev' : 'start', '-p', String(port)], { cwd: root, env });
    const collect = (b: Buffer) => { for (const s of b.toString().split(/\r?\n/)) if (s) lines.push({ t: Date.now(), s }); };
    server.stdout!.on('data', collect); server.stderr!.on('data', collect);
    for (let i = 0; i < 240 && !(await inUse(port)); i++) await new Promise((r) => setTimeout(r, 500));
    console.log(`server (${mode}) listening after ${Date.now() - t0} ms`);

    // the pages and, for those not in the menu, the page whose link leads there
    const PAGES: { href: string; via?: string }[] = [
      { href: '/' }, { href: '/structures' }, { href: '/positions' }, { href: '/core/employees' },
      { href: '/structures/versions', via: '/structures' }, ...(prep.draftId ? [{ href: `/structures/versions/${prep.draftId}`, via: '/structures/versions' }] : []),
      { href: '/grading' }, { href: '/grading/archive' }, ...(prep.closedPeriodId ? [{ href: `/grading/archive/${prep.closedPeriodId}`, via: '/grading/archive' }] : []),
    ];
    const exe = BROWSERS.find((b) => fs.existsSync(b));
    if (!exe) throw new Error('no Edge or Chrome found');
    const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-first-run', '--disable-extensions'] });
    try {
      const page = await browser.newPage();
      let rscReads: Promise<number>[] = [];
      page.on('response', (r) => { if (r.request().headers()['rsc'] === '1' && r.request().method() === 'GET') rscReads.push(r.buffer().then((b) => b.byteLength).catch(() => 0)); });
      await page.setViewport({ width: 1400, height: 900 });
      const tl = Date.now();
      await page.goto(`${url}/login`, { waitUntil: 'networkidle0', timeout: 300000 });
      await page.type('#email', 'admin@grading.local'); await page.type('#password', 'Admin#2026');
      await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0', timeout: 300000 }), page.click('button[type="submit"]')]);
      console.log(`login + dashboard ${Date.now() - tl} ms (path ${new URL(page.url()).pathname})`);
      // PERF_SHOTS=<dir>: the dashboard in EN and AZ at three widths (a visual check), and whether the page scrolls sideways
      if (process.env.PERF_SHOTS) {
        fs.mkdirSync(process.env.PERF_SHOTS, { recursive: true });
        for (const lang of ['en', 'az']) {
          await page.goto(`${url}/`, { waitUntil: 'networkidle0' });
          const now = await page.evaluate("document.documentElement.lang || ''");
          if (now !== lang) {
            await page.click(`form[aria-label="Language"] button[value="${lang}"]`);
            await page.waitForFunction(`document.documentElement.lang === ${JSON.stringify(lang)}`, { timeout: 30000 });
          }
          await page.goto(`${url}/`, { waitUntil: 'networkidle0' });
          for (const [w, h] of [[1400, 1000], [820, 1100], [390, 900]]) {
            await page.setViewport({ width: w, height: h });
            await new Promise((r) => setTimeout(r, 300));
            const overflow = await page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') as number;
            const file = path.join(process.env.PERF_SHOTS, `dashboard-${source}-${lang}-${w}.png`);
            await page.screenshot({ path: file as `${string}.png`, fullPage: true });
            console.log(`screenshot ${file} (horizontal overflow ${overflow} px)`);
          }
        }
        await page.setViewport({ width: 1400, height: 900 });
        if (process.env.PERF_SHOTS_ONLY) return;
      }
      const queriesSince = (mark: number) => lines.slice(mark).filter((l) => l.s.startsWith('[db] ')).map((l) => { const m = /^\[db\] (\d+) (.*)$/.exec(l.s)!; return { ms: Number(m[1]), sql: m[2] }; });
      const dbSummary = (mark: number) => {
        const q = queriesSince(mark);
        const dup = new Map<string, number>(); for (const x of q) dup.set(x.sql, (dup.get(x.sql) ?? 0) + 1);
        const writes = q.filter((x) => /^(INSERT|UPDATE|DELETE)\b/i.test(x.sql.replace(/^BEGIN\s*/i, ''))).length;
        return { n: q.length, ms: q.reduce((s, x) => s + x.ms, 0), repeated: [...dup.values()].filter((n) => n > 1).reduce((s, n) => s + n - 1, 0), writes };
      };

      // --- first open: a full document load of each page (a new tab; static files may be cached) ------------
      console.log(`\nfirst open (full document), ${mode}: server response / DOM ready / content painted — first, then median and slowest of 3`);
      const openRows: string[] = [];
      for (const { href } of PAGES) {
        const runs: { resp: number; dom: number; paint: number; html: number; db: ReturnType<typeof dbSummary> }[] = [];
        for (let i = 0; i < 4; i++) {
          const tab: Page = await browser.newPage();
          await tab.setViewport({ width: 1400, height: 900 });
          const mark = lines.length;
          const res = await tab.goto(url + href, { waitUntil: 'load', timeout: 300000 });
          const html = (await res!.buffer()).byteLength;
          const t = await tab.evaluate(`(async () => { await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); const n = performance.getEntriesByType('navigation')[0]; return { resp: Math.round(n.responseEnd), dom: Math.round(n.domContentLoadedEventEnd), paint: Math.round(performance.now()) }; })()`) as { resp: number; dom: number; paint: number };
          await new Promise((r) => setTimeout(r, 300));
          runs.push({ ...t, html, db: dbSummary(mark) });
          await tab.close();
        }
        // PERF_DUMP=/a,/b keeps the HTML of those pages for an analysis of its parts
        if (process.env.PERF_DUMP?.split(',').includes(href)) {
          const tab: Page = await browser.newPage();
          const html = await (await tab.goto(url + href, { waitUntil: 'load' }))!.text();
          fs.writeFileSync(path.join(os.tmpdir(), `nexora-perf${href.replace(/\W+/g, '_')}.html`), html);
          await tab.close();
        }
        const [first, ...rest] = runs;
        const fmt = (k: 'resp' | 'dom' | 'paint') => `${String(first[k]).padStart(5)} | ${String(median(rest.map((r) => r[k]))).padStart(5)} / ${String(Math.max(...rest.map((r) => r[k]))).padStart(5)}`;
        openRows.push(`  ${href.padEnd(26)} response ${fmt('resp')}   dom ${fmt('dom')}   painted ${fmt('paint')} ms   html ${Math.round(first.html / 1024)} KB   queries ${rest[0].db.n} (${rest[0].db.ms} ms, repeated ${rest[0].db.repeated}, writes ${rest[0].db.writes})`);
      }
      openRows.forEach((r) => console.log(r));

      // --- menu navigation: first and repeat visits -------------------------------------------------------
      // start elsewhere: the first page measured is the dashboard
      await page.goto(`${url}/core/employees`, { waitUntil: 'networkidle0' });
      // a full load of the page in between (not measured) when a link is missing; it gets a new document mark
      const mark0 = async () => { await page.evaluate('window.__doc = Math.random()'); return page.evaluate('window.__doc'); };
      let docId = await mark0();
      const rows: string[] = [];
      const samples = new Map<string, { total: number[]; fetch: number[]; client: number[] }>(PAGES.map((p) => [p.href, { total: [], fetch: [], client: [] }]));
      const go = (href: string) => page.evaluate(NAVIGATE.replace('HREF', JSON.stringify(href))) as Promise<{ total: number; fetch: number; client: number } | -1 | -2>;
      const rounds = ['first', ...Array.from({ length: REPEATS }, (_, i) => `repeat${i + 1}`)];
      for (const round of rounds) {
        for (const { href, via } of PAGES) {
          if (via && new URL(page.url()).pathname !== via && typeof (await go(via)) !== 'object') { await page.goto(url + via, { waitUntil: 'networkidle0' }); docId = await mark0(); }
          if (via) await new Promise((r) => setTimeout(r, 300));
          const mark = lines.length;
          rscReads = [];
          const nav = await go(href);
          if (nav === -1 || nav === -2) { rows.push(`${round.padEnd(8)} ${href.padEnd(26)} ${nav === -1 ? '(no link)' : '(no new content within 20 s)'}`); continue; }
          await new Promise((r) => setTimeout(r, 400));
          const rscBytes = (await Promise.all(rscReads)).reduce((a, b) => a + b, 0);
          const reloaded = (await page.evaluate('window.__doc')) !== docId;
          const d = dbSummary(mark);
          const compile = lines.slice(mark).filter((l) => /Compiled|Compiling/.test(l.s)).map((l) => l.s.trim()).join(' | ');
          if (round !== 'first') { const s = samples.get(href)!; s.total.push(nav.total); s.fetch.push(nav.fetch); s.client.push(nav.client); }
          rows.push(`${round.padEnd(8)} ${href.padEnd(26)} ${String(nav.total).padStart(6)} ms (fetch ${String(nav.fetch).padStart(5)} + client ${String(nav.client).padStart(4)})  rsc:${String(Math.round(rscBytes / 1024)).padStart(5)} KB  reload:${reloaded ? 'YES' : 'no '}  queries:${String(d.n).padStart(3)}  db:${String(d.ms).padStart(4)} ms  repeated:${d.repeated}  writes:${d.writes}${compile ? `  [${compile.slice(0, 100)}]` : ''}`);
        }
      }
      console.log(`\nmenu navigation (click → content painted), ${mode}`);
      rows.forEach((r) => console.log('  ' + r));
      console.log(`\nrepeat menu navigation, median / slowest of ${REPEATS}, ${mode}`);
      for (const { href } of PAGES) { const s = samples.get(href)!; if (s.total.length) console.log(`  ${href.padEnd(26)} ${String(median(s.total)).padStart(6)} / ${String(Math.max(...s.total)).padStart(6)} ms   = fetch ${median(s.fetch)} + client ${median(s.client)}`); }
      if (process.env.PERF_SHOW_QUERIES) {
        const cookie = (await page.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
        for (const href of process.env.PERF_SHOW_QUERIES.split(',')) {
          const mark = lines.length;
          await fetch(url + href, { headers: { cookie, RSC: '1' } });
          await new Promise((r) => setTimeout(r, 300));
          console.log(`\nqueries of one RSC request ${href}:`);
          queriesSince(mark).forEach((q) => console.log(`  ${String(q.ms).padStart(3)} ${q.sql.slice(0, 160)}`));
        }
      }
    } finally {
      await browser.close();
    }
  } finally {
    if (server) { server.kill(); await new Promise((r) => setTimeout(r, 1500)); }
    await dropDatabase(testDb.name);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
