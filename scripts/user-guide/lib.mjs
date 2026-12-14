// Browser helpers for the user-guide screenshots (puppeteer-core with the installed Chrome or Edge).

import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

export const APP_ID = 'grading-management-system';
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export function abort(reason) {
  console.error(`\nABORT — ${reason}\nNo screenshots were taken and nothing was sent.`);
  process.exit(2);
}

/** The address under test; set only by scripts/user-guide/run.ts, which serves the demo database copy. */
export async function verifiedBase() {
  const url = process.env.BASE_URL, token = process.env.CHECK_TOKEN;
  if (process.env.CHECK_ISOLATED !== '1' || !url || !token) abort('start the screenshots with "npm run guide:screenshots"; it serves a demo copy of the database on its own port.');
  let id = null;
  try { const res = await fetch(`${url}/api/identity`, { signal: AbortSignal.timeout(5000) }); id = res.ok ? await res.json() : null; } catch { /* not reachable */ }
  if (!id || id.app !== APP_ID) abort(`the application at ${url} is not the Grading Management System.`);
  if (id.isolated !== true || id.check !== token) abort(`the server at ${url} is not the demo copy started for this run — it may be the live system.`);
  return url;
}

function browserPath() {
  const candidates = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) abort('no Chrome or Edge found. Set CHROME_PATH to the browser executable.');
  return found;
}

export const VIEWPORT = { width: 1536, height: 864, deviceScaleFactor: 1.25 };
export const launch = () => puppeteer.launch({ executablePath: browserPath(), headless: 'new', args: ['--hide-scrollbars', '--force-color-profile=srgb'], defaultViewport: VIEWPORT });

export async function settle(page) {
  try { await page.waitForNetworkIdle({ idleTime: 400, timeout: 8000 }); } catch { /* fine */ }
  await wait(300);
}

/**
 * Hides confidential figures before a screenshot (general guide): amounts of money, payroll and
 * budget totals and their percentage differences are blurred; the structure of the screen stays.
 */
export async function mask(page) {
  await page.evaluate(() => {
    const MONEY = /(\d{1,3}(,\d{3})+(\.\d+)?|\b\d{3,}\.\d{1,2}\b|\b\d+(\.\d+)?K\b|[+\-−]\d+(\.\d+)?%)/;
    const blur = (el) => { el.style.filter = 'blur(5px)'; el.style.userSelect = 'none'; el.setAttribute('data-masked', ''); };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const hits = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      // 100.00 is the maximum score of the model, not an amount
      const t = (n.nodeValue || '').replace(/\b100\.00\b/g, '');
      if (!MONEY.test(t)) continue;
      const el = n.parentElement;
      if (el && !el.closest('script,style,aside,[data-masked]')) hits.push(el);
    }
    hits.forEach(blur);
    // inputs that hold money: by their label
    document.querySelectorAll('label').forEach((l) => {
      if (!/əmək haqqı|büdcə|bazar|salary|budget|wage/i.test(l.textContent || '')) return;
      const c = l.control || l.querySelector('input') || l.parentElement?.querySelector('input');
      if (c) blur(c);
    });
    document.querySelectorAll('input').forEach((i) => { if (MONEY.test(i.value || '') || MONEY.test(i.placeholder || '')) blur(i); });
  });
}

/**
 * Numbered callouts drawn into the page before the screenshot.
 * mark: { n, sel? | text?, tag?, nth?, exact?, up?, side?, box?, pad? }
 */
export async function annotate(page, marks) {
  return page.evaluate((marks) => {
    document.querySelectorAll('.__gm').forEach((e) => e.remove());
    const missing = [];
    for (const m of marks) {
      let el = null;
      if (m.sel) el = document.querySelectorAll(m.sel)[m.nth ?? 0];
      else if (m.text) {
        const all = [...document.querySelectorAll(m.tag || 'button,a,label,legend,th,h1,h2,h3,summary,span,div,p,td,input,select')]
          .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
          .filter((e) => { const s = (e.innerText || e.value || '').replace(/\s+/g, ' ').trim(); return m.exact === false ? s.includes(m.text) : s === m.text; });
        const inner = all.filter((e) => !all.some((o) => o !== e && e.contains(o)));
        el = inner[m.nth ?? 0];
      }
      if (m.up) for (let i = 0; i < m.up && el; i++) el = el.parentElement;
      if (!el) { missing.push(m.n + ':' + (m.sel || m.text)); continue; }
      const r = el.getBoundingClientRect();
      const pad = m.pad ?? 4;
      const dlg = el.closest('dialog[open]');
      const host = dlg || document.body, posn = dlg ? 'fixed' : 'absolute';
      const ox = dlg ? 0 : scrollX, oy = dlg ? 0 : scrollY;
      const x = r.left + ox - pad, y = r.top + oy - pad, w = r.width + pad * 2, h = r.height + pad * 2;
      if (m.box !== false) {
        const b = document.createElement('div');
        b.className = '__gm';
        b.style.cssText = `position:${posn};left:${x}px;top:${y}px;width:${w}px;height:${h}px;border:2.5px solid #e11d48;border-radius:8px;box-shadow:0 0 0 3px rgba(225,29,72,.18);z-index:99998;pointer-events:none;box-sizing:border-box`;
        host.appendChild(b);
      }
      const d = document.createElement('div');
      d.className = '__gm';
      d.textContent = String(m.n);
      const side = m.side || 'tl';
      let bx = x - 13, by = y - 13;
      if (side === 'tr') bx = x + w - 13;
      if (side === 'l') { bx = x - 30; by = y + h / 2 - 13; }
      if (side === 'r') { bx = x + w + 4; by = y + h / 2 - 13; }
      if (side === 'bl') by = y + h - 13;
      if (side === 'br') { bx = x + w - 13; by = y + h - 13; }
      if (side === 'b') { bx = x + w / 2 - 13; by = y + h + 2; }
      if (side === 't') { bx = x + w / 2 - 13; by = y - 28; }
      d.style.cssText = `position:${posn};left:${Math.max(2, bx)}px;top:${Math.max(2, by)}px;width:26px;height:26px;border-radius:50%;background:#e11d48;color:#fff;font:700 14px/26px system-ui,Segoe UI,Arial;text-align:center;z-index:99999;box-shadow:0 0 0 2.5px #fff,0 2px 6px rgba(0,0,0,.35);pointer-events:none`;
      host.appendChild(d);
    }
    return missing;
  }, marks);
}

/** Takes one screenshot; `masked` blurs confidential figures first. Returns the marks that were not found. */
export async function shot(page, file, opts = {}, masked = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (masked) await mask(page);
  const missing = opts.marks ? await annotate(page, opts.marks) : [];
  const o = { path: file, type: 'png' };
  if (opts.clip) o.clip = opts.clip; else if (opts.full) o.fullPage = true;
  await page.screenshot(o);
  if (opts.marks) await page.evaluate(() => document.querySelectorAll('.__gm').forEach((e) => e.remove()));
  return missing;
}
