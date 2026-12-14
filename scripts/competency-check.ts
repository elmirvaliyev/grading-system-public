// Competencies, stage G1, over HTTP on the isolated copy (check:competency; part of check:all): the screens open for
// the Administrator and HR and are refused to a viewer; the search APIs answer only to whom may use them, page by page,
// with PCODE, title and structure path; forms posted directly by a user without the right change nothing (a viewer, and
// an HR user whose grant on the library is denied); the menu shows the competency section and not the sample module.
// Then, in a real browser (Edge/Chrome): competency → choose positions → check → confirm → profile → date → activate,
// with screenshots when COMPETENCY_SHOTS=<dir>. Grading results and period snapshots are unchanged at the end.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import puppeteer from 'puppeteer-core';
import { db } from '@/server/db';
import { BASE, assertTarget, check, finish, get, signIn, status, submit } from './http-harness';

const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const grading = async () => hash([await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }), await db.evaluationPeriod.findMany({ orderBy: { id: 'asc' } })]);
const json = async (p: string, cookie: string) => { const r = await fetch(BASE + p, { headers: { cookie } }); return { status: r.status, body: r.status === 200 ? await r.json() : null }; };

async function main() {
  await assertTarget();
  const g0 = await grading();
  await db.user.updateMany({ where: { email: { in: ['admin@grading.local', 'hr@grading.local', 'viewer@grading.local'] } }, data: { locale: 'en' } });
  const admin = await signIn('admin@grading.local', 'Admin#2026'), hr = await signIn('hr@grading.local', 'HrUser#2026'), viewer = await signIn('viewer@grading.local', 'Viewer#2026');
  check(!!admin && !!hr && !!viewer, 'sign-in: Administrator, HR and viewer');
  const scale = await db.competencyScale.findFirstOrThrow({ where: { companyId: 1, isSystem: true }, include: { versions: { include: { levels: true } } } });
  const v1 = scale.versions.find((v) => v.status === 'ACTIVE')!;
  check(v1.levels.length === 5 && v1.lockedAt === null, 'system scale 1–5 on the copy: active, not in use yet');

  // --- screens and menu by role ---------------------------------------------------------------------------
  const pos = await db.position.findMany({ where: { companyId: 1, active: true }, orderBy: { pcode: 'asc' }, take: 3, include: { unit1: true } });
  const pages = ['/competencies', '/competencies/scales', `/competencies/scales/${scale.id}`, '/competencies/profiles', `/competencies/profiles/${pos[0].id}`];
  check((await Promise.all(pages.map((p) => status(p, admin)))).every((s) => s === 200), 'Administrator: library, scales, a scale, profiles and a position profile open');
  check((await Promise.all(pages.map((p) => status(p, hr)))).every((s) => s === 200), 'HR (authorised by default): the same screens open');
  const refused = await Promise.all(pages.map(async (p) => { const r = await fetch(BASE + p, { headers: { cookie: viewer }, redirect: 'manual' }); return r.status === 307 && /denied=1/.test(r.headers.get('location') ?? ''); }));
  check(refused.every(Boolean), 'viewer: every competency screen is refused on the server (redirect with "denied")');
  const home = await get('/', admin), vHome = await get('/', viewer);
  check(home.includes('href="/competencies"') && home.includes('href="/competencies/scales"') && !vHome.includes('href="/competencies"'), 'menu: the competency section for the Administrator, not for the viewer');
  check(!home.includes('href="/p/performance/'), 'menu: the sample Performance module is hidden (decision 8)');
  check((await get(`/competencies/scales/${scale.id}`, admin)).includes('not in use — levels can be edited'), 'scale: the standard explanations are offered as editable starting content while unused');

  // --- search APIs: rights, company, paging -----------------------------------------------------------------
  check((await json('/api/competency/positions?q=', viewer)).status === 403 && (await json('/api/competency/options?q=', viewer)).status === 403 && (await json('/api/competency/positions?q=', '')).status === 403, 'APIs: refused to the viewer and without a session');
  const first = await json('/api/competency/positions?q=&page=1', admin);
  const total = await db.position.count({ where: { companyId: 1, active: true, deletedAt: null } });
  check(first.status === 200 && first.body.items.length === 20 && first.body.total === total && first.body.more === true, `positions API: one page of 20 of ${total} active positions, not the whole list`);
  const it = first.body.items[0];
  check(typeof it.pcode === 'string' && typeof it.title === 'string' && typeof it.path === 'string' && it.path.length > 0, 'positions API: PCODE, title and structure path per item');
  const byCode = await json(`/api/competency/positions?q=${encodeURIComponent(pos[1].pcode)}&page=1`, admin);
  check(byCode.body.items.some((x: { id: number }) => x.id === pos[1].id), 'positions API: search by PCODE on the server');
  const byUnit = await json(`/api/competency/positions?q=${encodeURIComponent(pos[0].unit1?.name ?? '')}&page=1`, admin);
  check(byUnit.body.total > 0 && byUnit.body.total < total, 'positions API: search by unit name narrows the list');
  const foreignCo = await db.company.create({ data: { name: 'Check — other company' } });
  const foreign = await db.position.create({ data: { companyId: foreignCo.id, pcode: 'FOREIGN-1', title: 'Foreign position' } });
  check(!(await json('/api/competency/positions?q=FOREIGN-1&page=1', admin)).body.items.length, 'positions API: a position of another company is never offered');

  // --- library: create; a direct post without the right changes nothing --------------------------------------
  const audit0 = await db.auditLog.count();
  const viewerPost = await submit('/competencies', ['name="scaleId"', 'name="nameAz"'], { nameAz: 'VIEWER_TRY', nameEn: 'x' }, { cookie: viewer, htmlCookie: admin });
  check(!(await db.competency.count({ where: { nameAz: 'VIEWER_TRY' } })) && (await db.auditLog.count()) === audit0, `viewer: a direct post of the create form is refused (HTTP ${viewerPost.res.status}), nothing written`);
  const hrUser = await db.user.findUniqueOrThrow({ where: { email: 'hr@grading.local' } });
  const deny = await db.permissionGrant.create({ data: { subjectType: 'USER', subjectKey: String(hrUser.id), resource: 'competency:library', action: 'CREATE', allow: false } });
  await submit('/competencies', ['name="scaleId"', 'name="nameAz"'], { nameAz: 'HR_DENIED', nameEn: 'x' }, { cookie: hr, htmlCookie: admin });
  check(!(await db.competency.count({ where: { nameAz: 'HR_DENIED' } })), 'HR with "create" denied on the library resource: refused on the server');
  await db.permissionGrant.delete({ where: { id: deny.id } });
  await submit('/competencies', ['name="scaleId"', 'name="nameAz"'], { nameAz: 'Komanda işi', nameEn: 'Teamwork' }, { cookie: hr });
  const comp = await db.competency.findFirst({ where: { companyId: 1, nameAz: 'Komanda işi' } });
  check(!!comp && (await db.auditLog.count({ where: { entity: 'Competency', entityLabel: comp?.code ?? '-', action: 'CREATE' } })) === 1, `HR: creates a competency, the server issues its code (${comp?.code}; audited)`);
  if (!comp) return finish('competency');
  check((await get(`/competencies/${comp.id}`, admin)).includes('Link to positions'), 'competency page: linking to positions offered');

  // --- profile: create a draft, add a line; direct posts without the right refused ---------------------------
  const p0 = `/competencies/profiles/${pos[2].id}`;
  await submit(p0, ['name="positionId"'], {}, { cookie: viewer, htmlCookie: admin });
  check(!(await db.positionCompetencyProfile.count({ where: { positionId: pos[2].id } })), 'viewer: a direct post creating a profile draft is refused');
  await submit(p0, ['name="positionId"'], {}, { cookie: admin });
  const draft = await db.positionCompetencyProfile.findFirst({ where: { positionId: pos[2].id, status: 'DRAFT' } });
  check(!!draft && draft.no === 1, 'Administrator: the first profile of a position is created as draft v1');
  const three = v1.levels.find((l) => l.score === '3')!;
  await submit(p0, ['data-add-to-draft'], { competencyId: String(comp.id), levelId: String(three.id), weight: '' }, { cookie: viewer, htmlCookie: admin });
  check(!(await db.positionCompetencyItem.count({ where: { profileId: draft?.id ?? 0 } })), 'viewer: a direct post adding a competency to the draft is refused');
  await submit(p0, ['data-add-to-draft'], { competencyId: String(comp.id), levelId: String(three.id), weight: '' }, { cookie: admin });
  check((await db.positionCompetencyItem.count({ where: { profileId: draft?.id ?? 0, competencyId: comp.id } })) === 1, 'Administrator: the competency is added to the existing draft (same link mechanism)');
  await submit(p0, ['data-add-to-draft'], { competencyId: String(comp.id), levelId: String(three.id), weight: '' }, { cookie: admin });
  check((await db.positionCompetencyItem.count({ where: { profileId: draft?.id ?? 0 } })) === 1, 'the same competency twice in a profile: refused');
  const foreignProfile = await submit(`/competencies/profiles/${foreign.id}`, ['name="positionId"'], {}, { cookie: admin, htmlCookie: admin }).catch(() => null);
  check(!foreignProfile && (await status(`/competencies/profiles/${foreign.id}`, admin)) === 404, 'a profile page of another company’s position does not exist');
  // the scale version is used now: a direct post of a level change is refused
  const locked = await db.competencyScaleVersion.findUniqueOrThrow({ where: { id: v1.id } });
  check(locked.lockedAt !== null, 'scale: locked by its first use');

  // --- the browser: competency → positions → check → confirm → profile → date → activate ---------------------
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  const shots = process.env.COMPETENCY_SHOTS;
  if (!exe) check(false, 'browser: no Edge or Chrome found');
  else {
    const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-first-run', '--disable-extensions'] });
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: 1400, height: 900 });
      await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0', timeout: 120000 });
      await page.type('#email', 'admin@grading.local'); await page.type('#password', 'Admin#2026');
      await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('button[type="submit"]')]);
      const shot = async (name: string) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }); } };
      for (const lang of ['en', 'az'] as const) {
        await db.user.updateMany({ where: { email: 'admin@grading.local' }, data: { locale: lang } });
        await page.goto(`${BASE}/competencies`, { waitUntil: 'networkidle0' }); await shot(`competency-library-${lang}`);
        await page.goto(`${BASE}/competencies/scales/${scale.id}`, { waitUntil: 'networkidle0' }); await shot(`competency-scale-${lang}`);
      }
      await page.goto(`${BASE}/competencies/${comp.id}`, { waitUntil: 'networkidle0' });
      // the position picker: open it, choose two positions of the server list (the choice is listed apart from it)
      await page.click('[data-link-positions] [data-picker-search]');
      await page.waitForSelector('[data-picker-option]:not([data-picker-linked])', { timeout: 20000 });
      const options = await page.$$('[data-picker-option]:not([data-picker-linked])');
      await options[0].click(); await options[1].click();
      await page.keyboard.press('Escape'); // the open list would cover the fields below it
      const chosen = await page.$eval('[data-link-chosen]', (e) => e.getAttribute('data-link-chosen'));
      const four = v1.levels.find((l) => l.score === '4')!;
      await page.select('[data-link-level]', String(four.id));
      await page.click('[data-link-check]');
      await page.waitForSelector('[data-link-plan]', { timeout: 20000 });
      const states = await page.$$eval('[data-link-state]', (els) => els.map((e) => e.getAttribute('data-link-state')));
      await shot('competency-link-plan-az');
      check(chosen === '2' && states.length === 2 && states.every((s) => s === 'NEW_PROFILE' || s === 'ADD_TO_DRAFT'), `browser: two positions chosen from the server list, the plan shows per position what happens (${states.join(', ')})`);
      const ids = await page.$$eval('[data-picker-chosen-item]', (els) => els.map((e) => Number(e.getAttribute('data-picker-chosen-item'))));
      await page.click('[data-link-apply]');
      await page.waitForFunction(() => !document.querySelector('[data-link-plan]') && !!document.querySelector('[role="status"]'), { timeout: 20000 });
      const lines = await db.positionCompetencyItem.findMany({ where: { competencyId: comp.id, profile: { positionId: { in: ids }, status: 'DRAFT' } }, include: { requiredLevel: true } });
      check(lines.length === 2 && lines.every((l) => l.requiredLevel.score === '4'), 'browser: confirmed — the competency is in both positions’ draft profiles with level 4');
      // the profile: date, then activation through its confirmation
      await page.goto(`${BASE}/competencies/profiles/${ids[0]}`, { waitUntil: 'networkidle0' });
      await page.$eval('[data-draft-date]', (e) => { (e as HTMLInputElement).value = '2026-01-01'; });
      await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST'), page.$eval('[data-draft-date]', (e) => (e as HTMLInputElement).form!.requestSubmit())]);
      await page.goto(`${BASE}/competencies/profiles/${ids[0]}`, { waitUntil: 'networkidle0' });
      await shot('competency-profile-draft-az');
      const buttons = await page.$$eval('button', (bs) => bs.map((b) => b.textContent?.trim()));
      const at = buttons.findIndex((b) => b === 'Aktivləşdir' || b === 'Activate');
      check(at >= 0, 'browser: the draft can be activated (date set, no blocking issue)');
      if (at >= 0) {
        await (await page.$$('button'))[at].click();
        await page.waitForSelector('dialog[open] button[type="submit"]', { timeout: 10000 });
        await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST'), page.click('dialog[open] button[type="submit"]')]);
        await page.waitForFunction(() => !document.querySelector('dialog[open]'), { timeout: 20000 });
      }
      const act = await db.positionCompetencyProfile.findFirst({ where: { positionId: ids[0], status: 'ACTIVE' } });
      check(!!act && act.effectiveFrom?.toISOString().slice(0, 10) === '2026-01-01', 'browser: the profile version is active from 2026-01-01');
      await page.goto(`${BASE}/competencies/profiles/${ids[0]}`, { waitUntil: 'networkidle0' });
      await shot('competency-profile-active-az');
      for (const w of [820, 390]) {
        await page.setViewport({ width: w, height: 900 });
        await page.goto(`${BASE}/competencies/${comp.id}`, { waitUntil: 'networkidle0' });
        const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        await shot(`competency-detail-az-${w}`);
        check(over <= 0, `browser: the competency page at ${w} px does not scroll sideways (${over} px)`);
      }
    } finally { await browser.close(); }
  }

  // the copy goes on to the next checks as it was: the other company is removed (nothing refers to it), languages reset
  await db.position.delete({ where: { id: foreign.id } });
  await db.company.delete({ where: { id: foreignCo.id } });
  await db.user.updateMany({ where: { email: { in: ['admin@grading.local', 'hr@grading.local', 'viewer@grading.local'] } }, data: { locale: 'en' } });
  check((await grading()) === g0, 'grading results, periods and snapshots unchanged');
  await finish('competency');
}

main().catch((e) => { console.error(e); process.exit(1); });
