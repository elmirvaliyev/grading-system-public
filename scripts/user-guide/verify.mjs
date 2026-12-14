// npm run guide:verify — opens both built guides in a real browser and checks them:
// every link target exists, every picture loads, nothing scrolls sideways (desktop and tablet),
// the table of contents, the section search and the picture zoom work.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launch, wait } from './lib.mjs';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/user-guide');
const shots = process.argv[2] ? path.resolve(process.argv[2]) : path.join(os.tmpdir(), 'guide-verify');
fs.mkdirSync(shots, { recursive: true });
const browser = await launch();
let failed = 0;
const check = (ok, text) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`); };

for (const file of ['Grading_HR_System_Admin_Telimati.html', 'Grading_HR_System_Istifadeci_Telimati.html']) {
  const url = pathToFileURL(path.join(dir, file)).href;
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('requestfailed', (r) => errors.push(`failed: ${r.url()}`));
  for (const [name, width, height] of [['desktop', 1440, 900], ['tablet', 820, 1100]]) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto(url, { waitUntil: 'load' });
    await page.evaluate(async () => { for (const i of document.images) i.loading = 'eager'; await Promise.all([...document.images].filter((i) => i.getAttribute('src')).map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; })))); });
    const r = await page.evaluate(() => {
      const ids = new Set([...document.querySelectorAll('[id]')].map((e) => e.id));
      const links = [...document.querySelectorAll('a[href^="#"]')].map((a) => a.getAttribute('href').slice(1));
      const pictures = [...document.images].filter((i) => i.getAttribute('src'));
      return { sections: document.querySelectorAll('section.sec').length, toc: document.querySelectorAll('#tocList a').length, links: links.length, broken: links.filter((l) => !ids.has(l)),
        pictures: pictures.length, notLoaded: pictures.filter((i) => !i.naturalWidth).map((i) => i.getAttribute('src')), sideways: document.documentElement.scrollWidth > innerWidth,
        tables: [...document.querySelectorAll('.tw')].every((t) => t.getBoundingClientRect().right <= innerWidth + 1) };
    });
    check(r.toc === r.sections && r.broken.length === 0, `${file} · ${name}: ${r.sections} sections in the contents, ${r.links} links, none broken`);
    check(r.notLoaded.length === 0, `${file} · ${name}: all ${r.pictures} screenshots load${r.notLoaded.length ? ` — missing ${r.notLoaded.join(', ')}` : ''}`);
    check(!r.sideways && r.tables, `${file} · ${name}: no sideways scrolling, wide tables scroll inside their own box`);
    if (name === 'desktop') await page.screenshot({ path: path.join(shots, `${file}.png`) });
  }
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  const fresh = await browser.newPage();
  await fresh.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await fresh.goto(`${url}#idxal`, { waitUntil: 'load' });
  // the page scrolls smoothly; wait until it has stopped
  for (let last = -1, y = 0; ; last = y) { await wait(400); y = await fresh.evaluate(() => scrollY); if (y === last) break; }
  const at = await fresh.evaluate(() => ({ active: document.querySelector('#tocList a.on')?.textContent ?? '', top: Math.round(document.getElementById('idxal').getBoundingClientRect().top) }));
  check(at.active.includes('idxalı') && Math.abs(at.top - 76) < 30, `${file}: a link to a section lands on it (“${at.active}”)`);
  await fresh.screenshot({ path: path.join(shots, `${file}.idxal.png`) });
  await fresh.type('#q', 'şablon');
  const found = await fresh.evaluate(() => [...document.querySelectorAll('#tocList a')].filter((a) => !a.hidden).length);
  check(found > 0 && found < 10, `${file}: section search narrows the contents (${found} sections for “şablon”)`);
  await fresh.click('#idxal figure.shot img');
  check(await fresh.evaluate(() => document.getElementById('lb').classList.contains('on')), `${file}: a screenshot opens enlarged`);
  check(errors.length === 0, `${file}: no page errors${errors.length ? ` — ${errors.slice(0, 3).join('; ')}` : ''}`);
  await fresh.close(); await page.close();
}
await browser.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nBoth guides pass the browser checks.');
process.exit(failed ? 1 : 0);
