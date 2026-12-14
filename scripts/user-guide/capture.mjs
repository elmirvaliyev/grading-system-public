// Annotated screenshots for the user guide. Started by run.ts against the demo database copy.
//   GUIDE_VARIANT=admin    every screen, unmasked            → docs/user-guide/assets/screenshots/admin
//   GUIDE_VARIANT=general  screens of the general guide, with confidential figures blurred → …/general

import ExcelJS from 'exceljs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, settle, shot, verifiedBase, wait } from './lib.mjs';

const BASE = await verifiedBase();
const VARIANT = process.env.GUIDE_VARIANT === 'general' ? 'general' : 'admin';
const MASKED = VARIANT === 'general';
const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/user-guide/assets/screenshots', VARIANT);
const PW = process.env.GUIDE_PASSWORD;
const USERS = { admin: 'demo.admin@grading.local', hr: 'demo.hr@grading.local', viewer: 'demo.viewer@grading.local', structure: 'demo.structure.manager@grading.local' };
// the general guide has no administrator sections
const groups = MASKED ? ['base', 'grading', 'import', 'roles'] : ['base', 'grading', 'import', 'admin', 'platform', 'roles'];
const on = (g) => groups.includes(g);

fs.rmSync(OUT, { recursive: true, force: true });
const browser = await launch();
let page;
let problems = 0;
const S = async (name, opts = {}) => {
  try {
    const missing = await shot(page, path.join(OUT, `${name}.png`), opts, MASKED);
    if (missing.length) { problems++; console.log(`  ! ${name}: callout target not found: ${missing.join(', ')}`); }
  } catch (e) { problems++; console.log(`  ! ${name}: ${e.message.split('\n')[0]}`); }
};
const step = async (name, fn) => { try { await fn(); } catch (e) { problems++; console.log(`  ! step ${name}: ${e.message.split('\n')[0]}`); } };

async function session(email) {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  await p.goto(`${BASE}/login`, { waitUntil: 'networkidle0' });
  await p.type('input[name="email"]', email);
  await p.type('input[name="password"]', PW);
  await Promise.all([p.waitForNavigation({ waitUntil: 'networkidle0' }).catch(() => null), p.click('button[type="submit"]')]);
  if (p.url().includes('/login')) throw new Error(`could not sign in as ${email}`);
  return p;
}
const go = async (route) => { await page.goto(`${BASE}${route}`, { waitUntil: 'networkidle0' }); await wait(250); };
async function clickText(text, nth = 0, scope = 'body') {
  const ok = await page.evaluate((text, nth, scope) => {
    const root = scope === 'dialog' ? [...document.querySelectorAll('dialog[open]')].pop() : document.querySelector(scope);
    if (!root) return false;
    const els = [...root.querySelectorAll('button, a, summary, label')].filter((e) => (e.innerText || '').replace(/\s+/g, ' ').trim() === text && e.getBoundingClientRect().width > 0);
    if (!els[nth]) return false; els[nth].click(); return true;
  }, text, nth, scope);
  await wait(800);
  if (!ok) { problems++; console.log(`  ! click target not found: ${text}`); }
  return ok;
}
async function field(label, value, scope = 'body') {
  const h = await page.evaluateHandle((label, scope) => {
    const root = scope === 'dialog' ? [...document.querySelectorAll('dialog[open]')].pop() : document.querySelector(scope);
    const lab = [...root.querySelectorAll('label')].find((l) => (l.innerText || '').replace(/\s+/g, ' ').trim().startsWith(label));
    if (!lab) return null;
    return lab.control || lab.querySelector('input,select,textarea') || lab.parentElement.querySelector('input,select,textarea');
  }, label, scope);
  const el = h.asElement();
  if (!el) { problems++; console.log(`  ! field not found: ${label}`); return; }
  if ((await el.evaluate((e) => e.tagName)) === 'SELECT') {
    await el.evaluate((e, v) => { const o = [...e.options].find((o) => o.text.replace(/^[—·\s]+/, '').startsWith(v)); if (o) { e.value = o.value; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); } }, value);
  } else { await el.click({ clickCount: 3 }); await page.keyboard.press('Backspace'); await el.type(String(value), { delay: 5 }); }
  await wait(120);
}
async function scrollTo(text, offset = 90) {
  await page.evaluate((text, offset) => {
    const all = [...document.querySelectorAll('h1,h2,h3,legend,button,th,p,div,span,label,a')].filter((e) => (e.innerText || '').replace(/\s+/g, ' ').trim().startsWith(text) && e.getBoundingClientRect().width > 0);
    const inner = all.filter((e) => !all.some((o) => o !== e && e.contains(o)));
    if (inner[0]) window.scrollTo(0, inner[0].getBoundingClientRect().top + scrollY - offset);
  }, text, offset);
  await wait(350);
}
const esc = async () => { await page.keyboard.press('Escape'); await wait(350); };
const firstHref = (prefix) => page.evaluate((p) => [...document.querySelectorAll(`main a[href^="${p}"]`)].map((a) => a.getAttribute('href')).find((h) => /\/\d+$/.test(h)) ?? null, prefix);
async function sections(open) { // which sidebar sections are open, by title
  for (let i = 0; i < 8; i++) {
    const todo = await page.evaluate((open) => {
      const b = [...document.querySelectorAll('aside [data-section] > form > button')].find((b) => (b.getAttribute('aria-expanded') === 'true') !== open.includes(b.innerText.trim()));
      if (!b) return false; b.click(); return true;
    }, open);
    if (!todo) return;
    await settle(page);
  }
}
async function locale(code) {
  await page.evaluate((code) => { const b = document.querySelector(`form[aria-label="Language"] button[value="${code}"]`); if (b && b.getAttribute('aria-pressed') !== 'true') b.click(); }, code);
  await settle(page);
}
const W = 1536, H = 864;

// ───────────────────────────── signed out
if (on('base')) {
  const ctx = await browser.createBrowserContext(); page = await ctx.newPage();
  await go('/login');
  await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((b) => b.innerText.trim().toLowerCase() === 'az'); if (b) b.click(); }); await settle(page);
  await S('01-login', { marks: [{ n: 1, sel: 'input[name="email"]', side: 'l' }, { n: 2, sel: 'input[name="password"]', side: 'l' }, { n: 3, sel: 'button[type="submit"]', side: 'l' }, { n: 4, sel: 'form[aria-label="Language"]', side: 'r' }] });
  await page.type('input[name="email"]', USERS.admin); await page.type('input[name="password"]', 'yanlis-sifre');
  await page.click('button[type="submit"]'); await settle(page);
  await S('02-login-error', { marks: [{ n: 1, text: 'E-poçt və ya şifrə yanlışdır.', side: 'l' }] });
  await ctx.close();
}

page = await session(USERS.admin);
await locale('az');

if (on('base')) {
  await sections(['Dərəcələndirmə']);
  await go('/');
  await S('03-dashboard', { marks: [{ n: 1, text: 'Vəzifələr', tag: 'main div', nth: 0, up: 1, side: 'tl' }, { n: 2, text: 'Dərəcələr üzrə vəzifələr', side: 'tl', box: false }, { n: 3, text: 'Dərəcələr üzrə əmək haqqı diapazonu, AZN', side: 'tl', box: false }, { n: 4, text: 'Strukturlar üzrə büdcə təsiri — cari fond və dərəcə ortası', side: 'tl', box: false }, { n: 5, text: 'Son dəyişdirilmiş qiymətləndirmələr', side: 'tl', box: false }, { n: 6, sel: 'header > span', nth: 0, side: 'bl' }] });
  await S('04-language-az', { clip: { x: W - 800, y: 0, width: 800, height: 120 }, marks: [{ n: 1, sel: 'form[aria-label="Language"]', side: 'bl' }] });
  await locale('en');
  await S('05-language-en', { clip: { x: W - 800, y: 0, width: 800, height: 120 }, marks: [{ n: 1, sel: 'form[aria-label="Language"]', side: 'bl' }] });
  await locale('az');
  await sections(['Dərəcələndirmə']);
  await go('/');
  await S('06-sidebar-expanded', { clip: { x: 0, y: 0, width: 640, height: H }, marks: [{ n: 1, sel: 'aside > a', side: 'r', box: false }, { n: 2, sel: 'aside [data-section] > form > button', nth: 0, side: 'r' }, { n: 3, sel: 'aside a[href="/positions"]', side: 'r' }, { n: 4, sel: 'aside [data-section] > form > button', nth: 1, side: 'r' }, { n: 5, sel: '[data-sidebar-toggle]', side: 'r' }, { n: 6, text: 'Çıxış', side: 'r' }] });
  await page.click('[data-sidebar-toggle]'); await settle(page);
  await page.hover('aside a[href="/positions"]').catch(() => {}); await wait(700);
  await S('07-sidebar-collapsed', { clip: { x: 0, y: 0, width: 640, height: H }, marks: [{ n: 1, sel: 'aside a[href="/positions"]', side: 'r' }, { n: 2, sel: '[data-sidebar-toggle]', side: 'r' }, { n: 3, sel: '[data-header-logo]', side: 'b' }] });
  await page.click('[data-sidebar-toggle]'); await settle(page);
  await go('/settings');
  await S('08-settings', { marks: [{ n: 1, text: 'Dil', side: 'l', box: false }, { n: 2, text: 'Şifrəmi dəyiş', side: 'l', box: false }, { n: 3, text: 'Sistem', side: 'l', box: false }] });
}

if (on('grading')) {
  await sections(['Dərəcələndirmə']);
  await go('/positions');
  await S('10-positions', { marks: [{ n: 1, text: 'Əlavə et', side: 'l' }, { n: 2, sel: 'main form input:not([type="hidden"])', side: 'bl' }, { n: 3, sel: 'select[name="unit"]', side: 'bl' }, { n: 4, sel: 'select[name="show"]', side: 'bl' }, { n: 5, text: 'Filtrlə', side: 'r' }, { n: 6, text: 'Redaktə et', nth: 0, side: 't' }, { n: 7, text: 'Deaktiv et', nth: 0, side: 't' }, { n: 8, text: 'Sil', nth: 0, side: 't' }] });
  const pos = await firstHref('/positions/');
  await go('/positions/new');
  await step('position form', async () => { await field('Pcode', 'DM-FIN-03'); await field('Vəzifənin adı', 'Büdcə üzrə mütəxəssis'); });
  await S('11-position-new', { full: true, marks: [{ n: 1, text: 'Pcode (unikal)', side: 'tl' }, { n: 2, text: 'Struktur 1 — ad', side: 'tl' }, { n: 3, text: 'Vəzifə kateqoriyası (ballanır)', side: 'tl' }, { n: 4, text: 'İş ailəsi (ballanır)', side: 'tl' }, { n: 5, text: 'İşçi sayı', side: 'tl' }, { n: 6, text: 'Yadda saxla', side: 'l' }, { n: 7, text: 'Ləğv et', side: 'r' }] });
  await go(pos);
  await S('12-position-edit', { full: true, marks: [{ n: 1, text: 'Qiymətləndir', side: 'bl' }, { n: 2, text: 'Yadda saxla', side: 'l' }, { n: 3, text: 'Deaktiv et', side: 't' }, { n: 4, text: 'Sil', side: 't' }, { n: 5, text: 'Qiymətləndirmə tarixçəsi', side: 'l', box: false }] });
  await go('/positions');
  await clickText('Deaktiv et', 0, 'main'); await S('13-position-deactivate-confirm', { marks: [{ n: 1, text: 'Deaktiv et', tag: 'dialog[open] button', side: 'r' }] }); await esc();
  await clickText('Sil', 0, 'main'); await S('14-position-delete-confirm', { marks: [{ n: 1, text: 'Sil', tag: 'dialog[open] button', side: 'r' }] }); await esc();

  await go('/structures');
  await S('15-structures', { marks: [{ n: 1, text: 'Əlavə et', side: 'l' }, { n: 2, text: 'SƏVİYYƏ', side: 't' }, { n: 3, text: 'VƏZİFƏLƏR', side: 't' }, { n: 4, text: 'Redaktə et', nth: 0, side: 't' }, { n: 5, text: 'Deaktiv et', nth: 0, side: 't' }, { n: 6, text: 'Sil', nth: 0, side: 't' }] });
  await clickText('Əlavə et', 0, 'main');
  await step('unit form', async () => { await field('Ad', 'Vergi uçotu bölməsi', 'dialog'); await field('Növ', 'Bölmə', 'dialog'); await field('Səviyyə', '3', 'dialog'); await field('Yuxarı struktur vahidi', 'Mühasibatlıq şöbəsi', 'dialog'); });
  await S('16-structure-add', { marks: [{ n: 1, sel: 'dialog[open] input[name="name"]', side: 'l' }, { n: 2, sel: 'dialog[open] input[name="type"]', side: 'l' }, { n: 3, sel: 'dialog[open] select[name="level"]', side: 'r' }, { n: 4, sel: 'dialog[open] select[name="parentId"]', side: 'l' }, { n: 5, text: 'Yadda saxla', tag: 'dialog[open] button', side: 'r' }] }); await esc();

  await go('/evaluation');
  await S('20-evaluation-list', { marks: [{ n: 1, text: 'Hamısı', exact: false, tag: 'main a', nth: 0, side: 'tl' }, { n: 2, text: 'Yoxlanılmalıdır', exact: false, tag: 'main a', side: 't' }, { n: 3, text: 'Axtar', tag: 'main button', side: 'r' }, { n: 4, text: 'STATUS', side: 't' }, { n: 5, text: 'Qiymətləndir', nth: 0, side: 'l' }] });
  const ev = await firstHref('/evaluation/');
  await go(ev);
  await S('21-evaluation-form-top', { marks: [{ n: 1, text: 'Saxlanılmış bal', exact: false, tag: 'main div', side: 'tl', box: false }, { n: 2, sel: 'main fieldset legend, main .card h2, main legend', nth: 0, side: 'l', box: false }, { n: 3, sel: 'main select', nth: 1, side: 'tr' }, { n: 4, text: 'Vəzifə məlumatları', side: 'b' }, { n: 5, text: 'Hesablama təfərrüatı', side: 'b' }] });
  await step('evaluation preview', async () => {
    await page.evaluate(() => { const s = document.querySelector('main select'); const o = [...s.options].filter((x) => x.value && x.value !== s.value); if (o[0]) { s.value = o[o.length - 1].value; s.dispatchEvent(new Event('change', { bubbles: true })); } });
    await scrollTo('Qeyd', 420);
    await S('23-evaluation-form-bottom', { marks: [{ n: 1, text: 'Qeyd', side: 'l', box: false }, { n: 2, text: 'Nəticəyə ön baxış (ssenari, saxlanılmır)', side: 't' }, { n: 3, text: 'Qiymətləndirməni yadda saxla', side: 't' }] });
    await clickText('Nəticəyə ön baxış (ssenari, saxlanılmır)', 0, 'main'); await settle(page); await wait(1500);
    await scrollTo('Nəticəyə ön baxış (ssenari, saxlanılmır)', 70);
    await S('24-evaluation-preview', { marks: [{ n: 1, text: 'Nəticəyə ön baxış (ssenari, saxlanılmır)', side: 't' }] });
  });

  await go('/grading');
  await S('25-grading-results', { marks: [{ n: 1, text: 'Excel-ə ixrac', side: 'l' }, { n: 2, sel: 'select[name="unit"]', side: 'bl' }, { n: 3, sel: 'select[name="grade"]', side: 'bl' }, { n: 4, sel: 'select[name="sort"]', side: 'bl' }, { n: 5, text: 'Tətbiq et', side: 'r' }, { n: 6, text: 'DƏRƏCƏ', tag: 'th', side: 't' }, { n: 7, text: 'Bax', nth: 0, side: 'l' }] });
  await go(await firstHref('/grading/'));
  await S('26-calc-details-top', { marks: [{ n: 1, text: 'Ümumi bal', up: 1, side: 'tl' }, { n: 2, text: 'Dərəcə', tag: 'main div', nth: 0, up: 1, side: 'tl' }, { n: 3, text: 'Əmək haqqı ortası', up: 1, side: 'tl' }, { n: 4, text: 'DƏYƏR', side: 't' }, { n: 5, text: 'ƏMSAL', side: 't' }, { n: 6, text: 'QRUPDAKI ÇƏKİ', side: 't' }, { n: 7, text: 'MAKS. BAL', side: 't' }, { n: 8, text: 'BAL', tag: 'th', side: 't' }] });
  await S('27-calc-details-full', { full: true });
  await scrollTo('Dərəcə və əmək haqqı diapazonu necə müəyyən edilib', 60);
  await S('28-calc-details-grade', { marks: [{ n: 1, text: 'Dərəcə və əmək haqqı diapazonu necə müəyyən edilib', side: 'l', box: false }] });

  await go('/grade-structure');
  await S('30-grade-structure', { marks: [{ n: 1, text: 'Hədlər hesablanır', exact: false, tag: 'main p, main div', side: 'tl' }, { n: 2, text: 'BAL (BAŞLANĞIC)', side: 't' }, { n: 3, text: 'BAL (SON)', side: 't' }, { n: 4, text: 'VƏZİFƏLƏR', side: 't' }, { n: 5, text: 'Excel-ə ixrac', side: 'l' }] });
  await go('/salary-structure');
  await S('31-salary-structure', { marks: [{ n: 1, text: 'ADDIM', side: 't' }, { n: 2, text: 'MİNİMUM', side: 't' }, { n: 3, text: 'ORTA', tag: 'th', side: 't' }, { n: 4, text: 'MAKSİMUM', side: 't' }, { n: 5, text: 'ORTA BAZAR ORTASI', side: 't' }] });
  await go('/budget');
  await S('33-budget', { marks: [{ n: 1, text: 'Cari əmək haqqı fondu', tag: 'main div', nth: 0, up: 1, side: 'tl' }, { n: 2, text: 'Dərəcə ortası üzrə', up: 1, side: 'tl' }, { n: 3, text: 'CARİ', side: 't' }, { n: 4, text: 'DƏRƏCƏ ORTA', side: 't' }, { n: 5, text: 'Δ ORTA', side: 't' }, { n: 6, text: 'Excel-ə ixrac', side: 'l' }] });
  await go('/reports');
  await S('35-reports', { marks: [{ n: 1, text: 'Excel ixracı', side: 'l', box: false }, { n: 2, text: '.xlsx yüklə', nth: 0, side: 'l' }, { n: 3, text: 'Məlumatların idxalını aç', side: 'r' }] });
  await scrollTo('Dərəcə və vəzifə kateqoriyası üzrə vəzifələr', 60);
  await S('36-reports-matrix', { marks: [{ n: 1, text: 'Dərəcə və vəzifə kateqoriyası üzrə vəzifələr', exact: false, tag: 'h2,h3', nth: 0, side: 'l', box: false }] });

  await go('/what-if');
  await S('40-whatif-top', { marks: [{ n: 1, text: '1 · Bir vəzifə — cavablarını dəyişin', side: 'l', box: false }, { n: 2, text: '2 · Model — bütün vəzifələr üçün qaydaları dəyişin', side: 'l', box: false }, { n: 3, sel: 'main a[href*="/what-if?s="]', nth: 1, side: 'b' }, { n: 4, text: 'Model müqayisəsini aç', side: 'r' }] });
  await step('what-if run', async () => {
    await field('İnflyasiya', '5%', 'main'); await field('Minimum əmək haqqı', '550', 'main');
    await scrollTo('Parametrlər', 80);
    await S('42-whatif-params', { marks: [{ n: 1, text: 'İnflyasiya', side: 'tl' }, { n: 2, text: 'Minimum əmək haqqı', side: 'tl' }, { n: 3, text: 'Amil çəkiləri', side: 'l', box: false }, { n: 4, text: 'Dərəcə sərhədləri', side: 'l', box: false }, { n: 5, text: 'Ssenarini işə sal', side: 't' }, { n: 6, text: 'Dəyişiklikləri sıfırla', side: 't' }] });
    await clickText('Ssenarini işə sal', 0, 'main'); await settle(page); await wait(2500);
    await page.evaluate(() => window.scrollTo(0, 0));
    await S('44-whatif-result-full', { full: true });
  });
  await go('/what-if/compare');
  await S('45-compare-setup', { full: true, marks: [{ n: 1, text: 'Ssenari nəticələri fərziyyədir.', exact: false, tag: 'main div, main p', side: 'tl' }, { n: 2, text: 'Bütün vəzifələr = 0', exact: false, tag: 'main label', side: 'l' }, { n: 3, text: 'Ssenari əsaslı fərziyyələr', exact: false, tag: 'main label', side: 'l' }, { n: 4, text: 'Müqayisəni işə sal', side: 'r' }] });
  await step('compare run', async () => { await clickText('Müqayisəni işə sal', 0, 'main'); await settle(page); await wait(3000); await page.evaluate(() => window.scrollTo(0, 0)); await S('46-compare-result-full', { full: true }); });
}

if (on('import')) {
  await sections(['Dərəcələndirmə']);
  // a small demo file: three new positions, two rows with mistakes, one position that already exists
  const file = path.join(os.tmpdir(), `demo-vezifeler-${process.pid}.xlsx`);
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Import');
  [['Pcode', 'Vəzifə adı', 'Departament', 'Struktur 1 növ', 'Vəzifə kateqoriyası', 'İşçi sayı', 'Cari büdcə', 'Şərh'],
    ['DM-FIN-10', 'Büdcə üzrə mütəxəssis', 'Maliyyə Departamenti', 'Departament', 'Mütəxəssis', 2, 2400, 'yeni'],
    ['DM-FIN-11', 'Vergi uçotu üzrə mütəxəssis', 'Maliyyə Departamenti', 'Departament', 'Mütəxəssis', 1, 1300, 'yeni'],
    ['DM-HR-10', 'Təlim üzrə mütəxəssis', 'İnsan Resursları Departamenti', 'Departament', 'Mütəxəssis', 1, 1250, 'yeni'],
    ['DM-HR-11', '', 'İnsan Resursları Departamenti', 'Departament', 'Mütəxəssis', 1, 900, 'ad yazılmayıb'],
    ['DM-SAL-10', 'Satış analitiki', 'Satış Departamenti', 'Departament', 'Mütəxəssis', 'iki', 1500, 'işçi sayı səhvdir'],
    ['DM-ACC-03', 'Mühasib', 'Maliyyə Departamenti', 'Departament', 'Mütəxəssis', 4, 5000, 'artıq mövcuddur'],
  ].forEach((r) => ws.addRow(r));
  await wb.xlsx.writeFile(file);

  await go('/import');
  await S('50-import-page', { marks: [{ n: 1, text: 'Excel import grading qaydalarını dəyişmir.', exact: false, tag: 'main div', side: 'tl' }, { n: 2, sel: 'select[name="type"]', side: 'l' }, { n: 3, sel: 'input[name="file"]', side: 'l' }, { n: 4, sel: 'select[name="mode"]', side: 'l' }, { n: 5, text: 'Yüklə və ön baxış', side: 'r' }, { n: 6, text: 'Şablonu endir', nth: 0, side: 'l' }, { n: 7, sel: '[data-import-history]', side: 'b' }] });
  await step('import upload', async () => {
    await (await page.$('input[name="file"]')).uploadFile(file);
    await wait(300);
    await S('51-import-upload', { clip: { x: 246, y: 250, width: 520, height: 470 }, marks: [{ n: 1, sel: 'select[name="type"]', side: 'r' }, { n: 2, sel: 'input[name="file"]', side: 'r' }, { n: 3, sel: 'select[name="mode"]', side: 'r' }, { n: 4, text: 'Yüklə və ön baxış', side: 'r' }] });
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }).catch(() => null), clickText('Yüklə və ön baxış', 0, 'main')]);
    await settle(page);
    await S('52-import-preview', { marks: [{ n: 1, sel: '[data-import-counts]', side: 'tl' }, { n: 2, sel: '[data-import-mapping]', side: 'tl' }, { n: 3, sel: '[data-import-preview]', side: 'tl' }, { n: 4, text: 'Xəta', tag: 'main td span', nth: 0, side: 'r' }] });
    await S('53-import-mapping', { clip: { x: 246, y: 250, width: 520, height: 600 }, marks: [{ n: 1, text: 'Sistem sahəsi', side: 't' }, { n: 2, text: 'Excel sütunu', side: 't' }, { n: 3, sel: '[data-import-mapping] select', nth: 1, side: 'r' }] });
    await scrollTo('Artıq mövcud olan qeydlər', 330);
    await S('54-import-mapping-options', { marks: [{ n: 1, sel: '[data-import-unmatched]', side: 'l' }, { n: 2, sel: 'main select[name="mode"]', side: 'l' }, { n: 3, sel: 'input[name="allowScored"]', side: 'l' }, { n: 4, text: 'Uyğunlaşdırmanı tətbiq et', side: 'r' }] });
    await scrollTo('Yoxlama', 80);
    await S('55-import-validation', { marks: [{ n: 1, text: 'Yoxlama', exact: false, tag: 'main h2, main h3', side: 'l', box: false }, { n: 2, sel: '[data-import-issues] tbody tr', nth: 0, side: 'l' }, { n: 3, sel: '[data-import-report]', side: 'l' }] });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await wait(300);
    await S('56-import-confirm-bar', { marks: [{ n: 1, text: 'İdxalı təsdiqlə', side: 't' }, { n: 2, text: 'İdxalı ləğv et', side: 't' }] });
    await clickText('İdxalı təsdiqlə', 0, 'main');
    await S('57-import-confirm-dialog', { marks: [{ n: 1, text: 'İdxalı təsdiqlə', tag: 'dialog[open] button', side: 'r' }, { n: 2, text: 'Ləğv et', tag: 'dialog[open] button', side: 'l' }] });
    await clickText('İdxalı təsdiqlə', 0, 'dialog'); await settle(page); await wait(2500);
    await page.evaluate(() => window.scrollTo(0, 0)); await wait(300);
    await S('58-import-summary', { marks: [{ n: 1, sel: '[data-import-summary]', side: 'tl' }, { n: 2, sel: '[data-import-issues]', side: 'tl' }, { n: 3, sel: '[data-import-report]', side: 'l' }] });
  });
  await go('/import/history');
  await S('59-import-history', { marks: [{ n: 1, text: 'STATUS', side: 't' }, { n: 2, text: 'OXUNAN SƏTİRLƏR', side: 't' }, { n: 3, text: 'XƏTALI', side: 't' }, { n: 4, text: 'Aç', nth: 0, side: 't' }, { n: 5, text: 'Xəta hesabatı', nth: 0, side: 't' }] });
  fs.rmSync(file, { force: true });
}

if (on('admin')) {
  await sections(['İdarəetmə']);
  await go('/admin');
  const models = await page.evaluate(() => { const out = {}; document.querySelectorAll('main tbody tr').forEach((tr) => { const a = tr.querySelector('a[href^="/admin/models/"]'); if (a) out[/Qaralama/.test(tr.innerText) ? 'draft' : 'active'] = a.getAttribute('href'); }); return out; });
  await S('60-admin-panel', { marks: [{ n: 1, text: 'Əlavə et', side: 'l' }, { n: 2, text: 'Qaralama', tag: 'main span', side: 't' }, { n: 3, text: 'Aktiv', tag: 'main td span', side: 't' }, { n: 4, text: 'Redaktə et', side: 't' }, { n: 5, text: 'Kopyala', nth: 0, side: 't' }, { n: 6, text: 'Sil', side: 't' }, { n: 7, text: 'Bax', side: 't' }, { n: 8, text: 'İstifadəçilər və rollar', tag: 'main a', side: 'bl' }, { n: 9, text: 'Brendinq / Görünüş', tag: 'main a', side: 'b' }] });
  await clickText('Əlavə et', 0, 'main'); await step('draft name', () => field('Yeni qaralamanın adı', '2027 modeli — qaralama', 'dialog'));
  await S('61-model-copy-dialog', { marks: [{ n: 1, sel: 'dialog[open] select[name="sourceId"]', side: 'l' }, { n: 2, sel: 'dialog[open] input[name="name"]', side: 'l' }, { n: 3, text: 'Qaralama nüsxə yarat', tag: 'dialog[open] button', side: 'r' }] }); await esc();
  await go(models.active);
  await S('62-model-active', { marks: [{ n: 1, text: 'Aktiv', tag: 'main span', nth: 0, side: 'r' }, { n: 2, text: 'Bu versiya aktivdir', exact: false, tag: 'main div, main p', side: 'tl' }, { n: 3, text: 'Qaralama nüsxə yarat', side: 'r' }, { n: 4, text: 'Ümumi baxış', up: 1, side: 'tl' }] });
  const draft = models.draft;
  await go(draft);
  await S('63-model-draft', { full: true, marks: [{ n: 1, text: 'Qaralama', tag: 'main span', nth: 0, side: 'r' }, { n: 2, text: 'Ssenari təhlilində yoxla', side: 'b' }, { n: 3, text: 'Redaktə et', side: 'l' }, { n: 4, text: 'Aktivləşdir', side: 't' }, { n: 5, text: 'Sil', side: 't' }] });
  await go(`${draft}?tab=factors`);
  await S('64-factors', { marks: [{ n: 1, text: 'Əlavə et', side: 'l' }, { n: 2, text: 'ÇƏKİ', side: 't' }, { n: 3, text: 'MAKS. BAL', side: 't' }, { n: 4, text: 'DƏYƏRİN MƏNBƏYİ', side: 't' }, { n: 5, text: 'Bax (', exact: false, tag: 'main a', nth: 0, side: 't' }, { n: 6, text: 'Redaktə et', nth: 0, side: 't' }, { n: 7, text: 'Deaktiv et', nth: 0, side: 't' }] });
  await clickText('Redaktə et', 3, 'main'); await S('65-factor-edit', {}); await esc();
  await go(`${draft}?tab=options`);
  await S('66-options', { marks: [{ n: 1, sel: 'main a[href*="tab=options"][href*="factor"], main .card a', nth: 0, side: 'tl' }, { n: 2, text: 'Əlavə et', side: 'l' }, { n: 3, text: 'ƏMSAL', side: 't' }, { n: 4, text: 'BAL', tag: 'th', side: 't' }, { n: 5, text: 'Redaktə et', nth: 0, side: 't' }] });
  await clickText('Redaktə et', 1, 'main'); await S('67-option-edit', {}); await esc();
  await go(`${draft}?tab=parameters`);
  await S('68-parameters', { marks: [{ n: 1, text: 'PARAMETRİN ADI', side: 't' }, { n: 2, text: 'CARİ DƏYƏR', side: 't' }, { n: 3, text: 'NÖV', side: 't' }, { n: 4, text: 'İSTİFADƏ EDƏN', side: 't' }, { n: 5, text: 'Redaktə et', nth: 0, side: 't' }, { n: 6, text: 'Əlavə et', side: 'l' }] });
  await clickText('Redaktə et', 3, 'main'); await S('69-parameter-edit', {}); await esc();
  await go(`${draft}?tab=formulas`);
  await S('70-formulas', { marks: [{ n: 1, text: 'İFADƏ', side: 't' }, { n: 2, text: 'Redaktə et', nth: 0, side: 't' }] });
  await go(`${draft}?tab=grades`);
  await S('71-grade-config', { marks: [{ n: 1, text: 'Metod', tag: 'h2,h3', side: 'l', box: false }, { n: 2, text: 'Cari hədləri sabitlə', side: 'r' }, { n: 3, text: 'MİNİMUM BAL', side: 't' }] });
  await go(`${draft}?tab=salary`);
  await S('72-salary-config', { marks: [{ n: 1, text: 'Metod', tag: 'h2,h3', side: 'l', box: false }, { n: 2, text: 'Hesablanmış diapazonları əl ilə cədvələ köçür', side: 'r' }, { n: 3, text: 'MİNİMUM', side: 't' }, { n: 4, text: 'ORTA', tag: 'th', side: 't' }, { n: 5, text: 'MAKSİMUM', side: 't' }] });

  await go('/admin/users');
  await S('74-users', { full: true, marks: [{ n: 1, sel: '[data-license-indicator]', side: 'l' }, { n: 2, text: 'STRUKTUR GİRİŞİ', side: 't' }, { n: 3, text: 'İcazələr', nth: 1, side: 't' }, { n: 4, text: 'Redaktə et', nth: 1, side: 't' }, { n: 5, text: 'Deaktiv et', nth: 0, side: 't' }, { n: 6, text: 'Sil', nth: 0, side: 't' }, { n: 7, text: 'Əlavə et', nth: 0, side: 'l' }, { n: 8, text: 'İCAZƏ SƏVİYYƏSİ', side: 't' }] });
  await step('structure manager form', async () => {
    await page.evaluate((email) => { const tr = [...document.querySelectorAll('main tbody tr')].find((r) => r.innerText.includes(email)); [...tr.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Redaktə et').click(); }, USERS.structure);
    await wait(800);
    await S('75-user-edit-structure-manager', { marks: [{ n: 1, sel: 'dialog[open] select[name="role"]', side: 'l' }, { n: 2, sel: 'dialog[open] select[name="orgUnitId"]', side: 'l' }, { n: 3, text: 'Alt struktur vahidləri daxil olsun', tag: 'dialog[open] label, dialog[open] span', side: 'l' }, { n: 4, sel: 'dialog[open] input[name="password"]', side: 'l' }, { n: 5, text: 'Yadda saxla', tag: 'dialog[open] button', side: 'r' }] });
    await esc();
  });
  await clickText('Əlavə et', 0, 'main'); await S('76-role-add', {}); await esc();

  await go('/admin/access?role=HR');
  await S('77-access-role', { marks: [{ n: 1, text: 'ROL ÜZRƏ', exact: false, tag: 'main div', side: 'l', box: false }, { n: 2, text: 'İSTİFADƏÇİ ÜZRƏ (ROLU ÜSTƏLƏYİR)', exact: false, tag: 'main div', side: 'l', box: false }, { n: 3, text: 'BAX', tag: 'th', side: 't' }, { n: 4, text: 'İXRAC', tag: 'th', side: 't' }, { n: 5, text: 'TƏSDİQLƏ', tag: 'th', side: 't' }] });
  await page.evaluate(() => { const td = [...document.querySelectorAll('main td')].find((e) => e.innerText.trim().startsWith('Məlumatların idxalı')); if (td) window.scrollTo(0, td.getBoundingClientRect().top + scrollY - 320); }); await wait(350);
  await S('78-access-import', { marks: [{ n: 1, text: 'Məlumatların idxalı', exact: false, tag: 'main td', nth: 0, side: 'l' }, { n: 2, text: 'İdxal növü', exact: false, tag: 'main td', nth: 0, side: 'l' }] });
  await step('access by user', async () => {
    await go(await page.evaluate(() => [...document.querySelectorAll('main a[href*="/admin/access?user="]')].find((a) => a.innerText.trim() === 'Demo HR').getAttribute('href')));
    await S('79-access-user', { marks: [{ n: 1, text: 'İstifadəçi: Demo HR', exact: false, tag: 'h2,h3', side: 'l', box: false }, { n: 2, sel: 'main table select', nth: 0, side: 'tl' }, { n: 3, text: 'NƏTİCƏ', side: 't' }] });
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await wait(300);
    await S('80-access-save', { marks: [{ n: 1, text: 'İcazələri yadda saxla', side: 'l' }] });
  });

  await go('/admin/branding');
  await S('81-branding-logos', { marks: [{ n: 1, sel: '[data-logo-slot="main"]', side: 'tl' }, { n: 2, sel: '[data-logo-slot="light"]', side: 'tl' }, { n: 3, sel: '[data-logo-slot="dark"]', side: 'tl' }, { n: 4, sel: 'select[name="logoTone"]', side: 'b' }, { n: 5, sel: '[data-branding-preview]', side: 'tl', box: false }] });
  await S('82-branding-preview', { clip: { x: W - 470, y: 160, width: 470, height: 640 }, marks: [{ n: 1, sel: '[data-preview="login"]', side: 'tl', box: false }, { n: 2, sel: '[data-preview="header"]', side: 'tl', box: false }, { n: 3, sel: '[data-preview="sidebar-expanded"]', side: 'tl', box: false }, { n: 4, sel: '[data-preview="sidebar-collapsed"]', side: 'tl', box: false }] });
  await scrollTo('Rənglər', 80);
  await S('83-branding-colors', { marks: [{ n: 1, sel: 'main input[type="color"]', nth: 0, side: 'l' }, { n: 2, sel: 'main input[id^="hex-"]', nth: 0, side: 't' }, { n: 3, text: 'Standart', nth: 0, side: 't' }, { n: 4, text: 'Dəyişiklikləri yadda saxla', side: 'b' }, { n: 5, text: 'Standarta qaytar', side: 'b' }] });

  await go('/audit');
  await S('84-audit', { marks: [{ n: 1, sel: 'main form input:not([type="hidden"])', side: 'bl' }, { n: 2, sel: 'select[name="entity"]', side: 'bl' }, { n: 3, text: 'İSTİFADƏÇİ', side: 't' }, { n: 4, text: 'ƏMƏLİYYAT', side: 't' }, { n: 5, text: 'KÖHNƏ DƏYƏR', side: 't' }, { n: 6, text: 'YENİ DƏYƏR', side: 't' }, { n: 7, text: 'MODEL VERSİYASI', side: 't' }] });
}

if (on('platform')) {
  await sections(['İdarəetmə']);
  await go('/admin/modules');
  await S('85-modules', { marks: [{ n: 1, text: 'Əlavə et', side: 'l' }, { n: 2, text: 'sistem', nth: 0, side: 'r' }, { n: 3, text: 'İcazələr', nth: 1, side: 't' }, { n: 4, text: 'Deaktiv et', nth: 0, side: 't' }] });
  await clickText('Əlavə et', 0, 'main');
  await step('module form', async () => { await field('Kod', 'performance_2027', 'dialog'); await field('Ad (AZ)', 'Performansın idarə olunması', 'dialog'); await field('Ad (EN)', 'Performance Management', 'dialog'); await field('İkon', 'target', 'dialog'); });
  await S('86-module-add', { marks: [{ n: 1, sel: 'dialog[open] input[name="code"]', side: 'l' }, { n: 2, sel: 'dialog[open] input[name="nameAz"]', side: 'l' }, { n: 3, sel: 'dialog[open] select[name="icon"]', side: 'l' }, { n: 4, text: 'Yadda saxla', tag: 'dialog[open] button', side: 'r' }] }); await esc();
  await go('/admin/menu');
  await S('87-menu', { marks: [{ n: 1, text: 'Əlavə et', side: 'l' }, { n: 2, text: 'NÖV', side: 't' }, { n: 3, text: 'AÇIR', side: 't' }, { n: 4, text: 'ROLLAR', side: 't' }, { n: 5, text: '↑', nth: 0, side: 't' }, { n: 6, text: 'Redaktə et', nth: 0, side: 't' }, { n: 7, text: 'Deaktiv et', nth: 0, side: 't' }] });
  await clickText('Əlavə et', 0, 'main');
  await step('menu form', async () => { await field('Yuxarı bölmə', 'Fəaliyyət', 'dialog'); await field('Başlıq (AZ)', 'İnkişaf planları', 'dialog'); await field('Başlıq (EN)', 'Development plans', 'dialog'); await field('İkon', 'target', 'dialog'); });
  await S('88-menu-add', { marks: [{ n: 1, sel: 'dialog[open] select[name="type"]', side: 'l' }, { n: 2, sel: 'dialog[open] select[name="parentId"]', side: 'r' }, { n: 3, sel: 'dialog[open] input[name="titleAz"]', side: 'l' }, { n: 4, sel: 'dialog[open] select[name="icon"]', side: 'l' }, { n: 5, sel: 'dialog[open] select[name="pageId"]', side: 'l' }] }); await esc();
  await go('/admin/pages');
  await S('89-pages', { marks: [{ n: 1, text: 'Əlavə et', side: 'l' }, { n: 2, text: 'MARŞRUT', side: 't' }, { n: 3, text: 'GİRİŞ', side: 't' }, { n: 4, text: 'STATUS', side: 't' }, { n: 5, text: 'Bax', nth: 0, side: 't' }, { n: 6, text: 'Redaktə et', nth: 0, side: 't' }] });
  const builder = await firstHref('/admin/pages/');
  await clickText('Əlavə et', 0, 'main');
  await step('page form', async () => { await field('Başlıq (AZ)', 'İnkişaf planları', 'dialog'); await field('Başlıq (EN)', 'Development plans', 'dialog'); await field('Marşrut', 'performance/plans', 'dialog'); await field('Modul', 'Fəaliyyətin idarə edilməsi', 'dialog'); await field('Menyu bölməsinə əlavə et', 'Fəaliyyət', 'dialog'); });
  await S('90-page-add', { marks: [{ n: 1, sel: 'dialog[open] input[name="titleAz"]', side: 'l' }, { n: 2, sel: 'dialog[open] input[name="slug"]', side: 'l' }, { n: 3, sel: 'dialog[open] select[name="moduleId"]', side: 'l' }, { n: 4, sel: 'dialog[open] select[name="menuParentId"]', side: 'r' }, { n: 5, text: 'Səhifə yarat', tag: 'dialog[open] button', side: 'r' }] }); await esc();
  await go(await page.evaluate(() => [...document.querySelectorAll('main tbody tr')].find((tr) => tr.innerText.includes('/p/performance/dashboard')).querySelector('a[href^="/admin/pages/"]').getAttribute('href')).catch(() => builder));
  await S('91-page-builder', { marks: [{ n: 1, text: 'Ön baxış', side: 'b' }, { n: 2, text: 'Dərcdən çıxar', side: 'b' }, { n: 3, text: 'Arxivləşdir', side: 'b' }, { n: 4, text: 'Sətir 1', exact: false, tag: 'main div, main span, main h3', side: 'l', box: false }, { n: 5, text: 'MƏLUMAT KARTI', exact: false, tag: 'main div, main span', side: 'l', box: false }, { n: 6, text: '↑', nth: 0, side: 't' }, { n: 7, text: 'Çıxar', nth: 0, side: 't' }] });
  await scrollTo('Sətir 2', 80);
  await S('92-page-builder-row', { marks: [{ n: 1, text: 'KPI KARTI', exact: false, tag: 'main div, main span', nth: 0, side: 'l', box: false }, { n: 2, text: 'Hesablama', exact: false, tag: 'main label', nth: 0, side: 'tl' }] });
  await scrollTo('Qaralamanı yadda saxla', 500);
  await S('93-page-builder-save', { marks: [{ n: 1, text: '1 sütun', side: 't' }, { n: 2, text: '2/3 + 1/3', side: 't' }, { n: 3, text: 'Qaralamanı yadda saxla', side: 't' }] });
  await go('/p/performance/dashboard?preview=1'); await S('94-page-preview', {});
  await go('/p/performance/dashboard'); await S('95-performance-dashboard', {});
  await go('/admin/entities');
  await S('96-entities', { marks: [{ n: 1, text: 'Əlavə et', side: 'l' }, { n: 2, text: 'İŞ AXINI', side: 't' }, { n: 3, text: 'ƏHATƏ SAHƏSİ', side: 't' }, { n: 4, text: 'Bax', nth: 0, side: 't' }, { n: 5, text: 'Redaktə et', nth: 0, side: 't' }] });
  await go(await page.evaluate(() => [...document.querySelectorAll('main tbody tr')].find((tr) => tr.innerText.includes('performance_evaluation')).querySelector('a[href^="/admin/entities/"]').getAttribute('href')));
  await S('97-entity-fields', { marks: [{ n: 1, text: 'Yaradılmış ekranı aç', side: 'b' }, { n: 2, text: 'Əlavə et', side: 'l' }, { n: 3, text: 'SAHƏNİN NÖVÜ', side: 't' }, { n: 4, text: 'MƏLUMAT MƏNBƏYİ / QAYDA', side: 't' }, { n: 5, text: 'Redaktə et', nth: 1, side: 't' }] });
  await clickText('Əlavə et', 0, 'main');
  await step('field form', async () => { await field('Kod', 'self_score', 'dialog'); await field('Etiket (AZ)', 'Özünüqiymətləndirmə balı', 'dialog'); await field('Etiket (EN)', 'Self-assessment score', 'dialog'); await field('Sahənin növü', 'Ədəd sahəsi', 'dialog'); });
  await S('98-field-add', { marks: [{ n: 1, sel: 'dialog[open] select[name="type"]', side: 'l' }, { n: 2, text: 'Məcburi', tag: 'dialog[open] label, dialog[open] span', side: 'l' }] }); await esc();
  await go('/admin/workflows');
  await S('99-workflows', { full: true, marks: [{ n: 1, text: 'Statuslar', side: 'l', box: false }, { n: 2, text: 'başlanğıc', side: 'r' }, { n: 3, text: 'yalnız oxunur', nth: 0, side: 'r' }, { n: 4, text: 'İcazə verilən status dəyişiklikləri', side: 'l', box: false }, { n: 5, text: 'KİM', side: 't' }] });
  await sections(['Fəaliyyət']);
  await go('/p/performance/evaluations');
  await S('100-dynamic-page-grid', { marks: [{ n: 1, text: 'Filtrlə', side: 't' }, { n: 2, text: 'Excel-ə ixrac', side: 't' }, { n: 3, text: 'Əlavə et', side: 't' }] });
  await clickText('Əlavə et', 0, 'main'); await S('101-dynamic-record-form', {}); await esc();
  await sections(['Dərəcələndirmə']);
}

if (on('roles')) {
  page = await session(USERS.hr); await locale('az'); await sections(['Dərəcələndirmə']);
  await go('/');
  await S('110-hr-sidebar', { clip: { x: 0, y: 0, width: 640, height: H }, marks: [{ n: 1, sel: 'aside a[href="/import"]', side: 'r' }] });
  page = await session(USERS.viewer); await locale('az'); await sections(['Dərəcələndirmə']);
  await go('/positions'); await S('111-viewer-positions', { marks: [{ n: 1, text: 'ƏMƏLİYYATLAR', side: 't' }] });
  await go(await firstHref('/positions/').then((h) => h.replace('/positions/', '/evaluation/'))); await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await wait(300); await S('112-viewer-evaluation', {});
  page = await session(USERS.structure); await locale('az'); await sections(['Dərəcələndirmə']);
  await go('/'); await S('113-sm-dashboard', { marks: [{ n: 1, sel: '[data-scope]', side: 'bl' }] });
  await S('114-sm-sidebar', { clip: { x: 0, y: 0, width: 640, height: H } });
  await go('/budget'); await S('115-sm-budget', {});
  await go('/grading'); await S('116-sm-grading', {});
  await go('/what-if'); await S('117-sm-denied', { marks: [{ n: 1, text: 'Rolunuzun bu səhifəyə girişi yoxdur.', side: 'l' }] });
}

await browser.close();
const made = fs.existsSync(OUT) ? fs.readdirSync(OUT).filter((f) => f.endsWith('.png')).length : 0;
console.log(`${made} screenshots written to ${path.relative(process.cwd(), OUT)}${problems ? ` — ${problems} problem(s) above` : ''}`);
process.exit(problems ? 1 : 0);
