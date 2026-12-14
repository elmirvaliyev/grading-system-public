// npm run guide:build
//
// Builds the two HTML guides from scripts/user-guide/content/*.html and validates them:
//   Grading_HR_System_Admin_Telimati.html        every section, complete screenshots
//   Grading_HR_System_Istifadeci_Telimati.html   without the administrator sections, masked screenshots
//
// Content conventions:
//   <section class="sec" data-aud="admin" …>   only in the administrator guide
//   <!--admin-->…<!--/admin-->  <!--general-->…<!--/general-->   text for one guide only
//   {{shots}}/name.png   screenshot of the guide being built        {{#}}   number of the section
//   {{n:id}}             number of another section                  {{title}}, {{subtitle}}

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(here, '../../docs/user-guide');
const source = ['part1.html', 'part2.html', 'part3.html'].map((f) => fs.readFileSync(path.join(here, 'content', f), 'utf8')).join('');

const GUIDES = [
  { key: 'admin', file: 'Grading_HR_System_Admin_Telimati.html', title: 'Administrator təlimatı', subtitle: 'Administrator üçün tam təlimat · A-dan Z-yə' },
  { key: 'general', file: 'Grading_HR_System_Istifadeci_Telimati.html', title: 'İstifadəçi təlimatı', subtitle: 'İstifadəçi təlimatı · A-dan Z-yə' },
];

let failed = false;
const problem = (guide, text) => { failed = true; console.log(`  ✗ ${guide}: ${text}`); };

for (const g of GUIDES) {
  const other = g.key === 'admin' ? 'general' : 'admin';
  let h = source;
  // text for one guide only
  h = h.replace(new RegExp(`<!--${other}-->[\\s\\S]*?<!--/${other}-->`, 'g'), '').replace(new RegExp(`<!--/?${g.key}-->`, 'g'), '');
  // administrator sections are left out of the general guide
  if (g.key === 'general') h = h.replace(/<section class="sec" data-aud="admin"[\s\S]*?<\/section>\s*/g, '');
  h = h.replace(/ data-aud="admin"/g, '');

  // numbering
  const ids = [...h.matchAll(/<section class="sec" id="([^"]+)"/g)].map((m) => m[1]);
  let n = 0;
  h = h.replace(/\{\{#\}\}/g, () => String(++n));
  if (n !== ids.length) problem(g.key, `${ids.length} sections but ${n} number placeholders`);
  h = h.replace(/\{\{n:([a-z-]+)\}\}/g, (m, id) => (ids.includes(id) ? String(ids.indexOf(id) + 1) : m));
  // links to sections that are not in this guide become plain text
  const anchors = new Set([...h.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  h = h.replace(/<a href="#([^"]+)">([\s\S]*?)<\/a>/g, (m, id, text) => (anchors.has(id) ? m : text));

  h = h.replace(/\{\{title\}\}/g, g.title).replace(/\{\{subtitle\}\}/g, g.subtitle).replace(/\{\{shots\}\}/g, `assets/screenshots/${g.key}`);
  // image sizes, so the page does not jump while pictures load
  const used = new Set();
  h = h.replace(/<img loading="lazy" src="(assets\/screenshots\/[^"]+)"/g, (m, src) => {
    used.add(src);
    const file = path.join(out, src);
    if (!fs.existsSync(file)) { problem(g.key, `missing screenshot ${src}`); return m; }
    const b = fs.readFileSync(file);
    return `<img loading="lazy" width="${b.readUInt32BE(16)}" height="${b.readUInt32BE(20)}" src="${src}"`;
  });

  // validation
  for (const id of [...h.matchAll(/href="#([^"']+)"/g)].map((m) => m[1])) if (!anchors.has(id)) problem(g.key, `link to missing section #${id}`);
  const left = h.match(/\{\{[^}]*\}\}/);
  if (left) problem(g.key, `unresolved placeholder ${left[0]}`);
  if (/AUTH_SECRET|grading\.db|GUIDE_PASSWORD|[A-Za-z]+#20\d\d/.test(h)) problem(g.key, 'the text contains something that looks like a secret or a password');
  if (g.key === 'general') {
    if (h.includes('assets/screenshots/admin')) problem(g.key, 'uses an unmasked screenshot');
    if (/id="(admin|versiya|giris|brend|audit)"/.test(h)) problem(g.key, 'contains an administrator section');
  }
  const dir = path.join(out, 'assets/screenshots', g.key);
  const unused = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.png') && !used.has(`assets/screenshots/${g.key}/${f}`)) : [];

  fs.writeFileSync(path.join(out, g.file), h, 'utf8');
  console.log(`${g.file}: ${ids.length} sections, ${used.size} screenshots, ${Math.round(h.length / 1024)} KB${unused.length ? ` (${unused.length} screenshots not used: ${unused.join(', ')})` : ''}`);
}

console.log(failed ? '\nThe guides were written, but the problems above must be fixed.' : '\nBoth guides are built: every link and screenshot exists.');
process.exit(failed ? 1 : 0);
