// The position picker of the competency form, on the isolated copy (check:picker; part of check:all). Test positions are
// made on the copy: two with the same title in different units (one two levels deep), one directly under the company,
// enough of another title for a second page, an inactive one, a deleted one and one of another company — the last
// three are never offered. Over HTTP: the search API (title, PCODE, unit; paging; rights) and direct posts of the form
// with positions a user may not link. In a real browser (Edge/Chrome): the new competency form shows the picker; search
// by title, PCODE and unit; several chosen, one removed, the choice kept across searches and pages; a refused save keeps
// everything typed; saving creates the competency only and opens its page with the positions chosen; the plan, then the
// confirmation, puts them into draft profiles while the active profile stays as it was; the edit form lists the current
// links with a deactivated position marked. AZ/EN and 390 px. Screenshots with PICKER_SHOTS=<dir>.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import puppeteer, { type Page } from 'puppeteer-core';
import { db } from '@/server/db';
import * as C from '@/core/competencies';
import { BASE, assertTarget, check, finish, signIn, submit } from './http-harness';

const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const grading = async () => hash([await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }), await db.evaluationPeriod.findMany({ orderBy: { id: 'asc' } })]);
const json = async (p: string, cookie: string) => { const r = await fetch(BASE + p, { headers: { cookie } }); return { status: r.status, body: r.status === 200 ? await r.json() : null }; };
const user = { name: 'Picker check', companyId: 1 };
const TWIN = 'Yoxlama mütəxəssisi PK', PAGED = 'Səhifə yoxlaması PK';
type Opt = { id: number; linked: boolean; path: string; text: string };

async function main() {
  await assertTarget();
  const g0 = await grading();
  const comp0 = (await db.competency.aggregate({ _max: { id: true } }))._max.id ?? 0; // competencies made by this run come after
  const emails = ['admin@grading.local', 'hr@grading.local', 'viewer@grading.local'];
  await db.user.updateMany({ where: { email: { in: emails } }, data: { locale: 'en' } });
  const admin = await signIn('admin@grading.local', 'Admin#2026'), hr = await signIn('hr@grading.local', 'HrUser#2026'), viewer = await signIn('viewer@grading.local', 'Viewer#2026');
  check(!!admin && !!hr && !!viewer, 'sign-in: Administrator, HR and viewer');

  // --- test positions on the copy ---------------------------------------------------------------------------------
  const top = await db.orgUnit.findMany({ where: { companyId: 1, level: 1, active: true, deletedAt: null }, orderBy: { id: 'asc' }, include: { children: { where: { active: true, deletedAt: null }, take: 1 } } });
  const u1 = top[0], u2 = top.find((u) => u.id !== u1.id && u.children.length) ?? top[1], u2c = u2.children[0] ?? null;
  const mk = (pcode: string, title: string, data: Record<string, unknown> = {}) => db.position.create({ data: { companyId: 1, pcode, title, ...data } });
  const twinA = await mk('PK-TW-A', TWIN, { unit1Id: u1.id, orgUnitId: u1.id });
  const twinB = await mk('PK-TW-B', TWIN, { unit1Id: u2.id, unit2Id: u2c?.id ?? null, orgUnitId: u2c?.id ?? u2.id });
  const loose = await mk('PK-LOOSE', 'Birbaşa vəzifə PK');
  const gone = await mk('PK-GONE', TWIN, { unit1Id: u1.id, active: false });
  const deleted = await mk('PK-DEL', TWIN, { unit1Id: u1.id, deletedAt: new Date(), deletedBy: 'check' });
  const extra = await mk('PK-EXTRA', 'Əlavə vəzifə PK', { unit1Id: u1.id, orgUnitId: u1.id }); // deactivated while chosen: the save is refused
  const paged = [];
  for (let i = 1; i <= 22; i++) paged.push(await mk(`PK-PG-${String(i).padStart(2, '0')}`, `${PAGED} ${i}`, { unit1Id: u1.id, orgUnitId: u1.id }));
  const otherCo = await db.company.create({ data: { name: 'Picker check — other company' } });
  const foreign = await db.position.create({ data: { companyId: otherCo.id, pcode: 'PK-FOREIGN', title: TWIN } });
  const pathB = [u2.name, u2c?.name].filter(Boolean).join(' › ');

  // twin A has an active profile (another competency) — linking must not change it
  const scale = await db.competencyScale.findFirstOrThrow({ where: { companyId: 1, isSystem: true } });
  const sv = (await C.currentScaleVersion(db, scale.id))!;
  const base = await C.saveCompetency(1, null, { nameAz: 'Əsas PK', nameEn: 'Base PK', descriptionAz: null, descriptionEn: null, categoryId: null, scaleId: scale.id, active: true }, user);
  const p0 = await C.planLinks(db, 1, null, base.id, [twinA.id], sv.levels[2].id, null);
  await C.applyLinks(1, null, base.id, [twinA.id], sv.levels[2].id, null, p0.stamp, user);
  const d0 = (await db.positionCompetencyProfile.findFirstOrThrow({ where: { positionId: twinA.id, status: 'DRAFT' } }));
  await C.setDraftDate(1, null, d0.id, '2026-01-01', user);
  await C.activateProfile(1, null, d0.id, user);
  const activeState = async () => hash(await db.positionCompetencyProfile.findMany({ where: { positionId: twinA.id, status: { not: 'DRAFT' } }, orderBy: { id: 'asc' }, include: { items: { orderBy: { id: 'asc' } } } }));
  const active0 = await activeState();

  // --- the search API ------------------------------------------------------------------------------------------------
  const ids = (b: { items: { id: number }[] }) => b.items.map((x) => x.id);
  const byTitle = await json(`/api/competency/positions?q=${encodeURIComponent(TWIN)}&page=1`, admin);
  check(byTitle.status === 200 && JSON.stringify(ids(byTitle.body).sort()) === JSON.stringify([twinA.id, twinB.id].sort()), 'API: the same title offers only the two active positions — not the inactive, the deleted or another company’s');
  const items = byTitle.body.items as { id: number; path: string; pcode: string; title: string }[];
  check(items.find((x) => x.id === twinA.id)?.path === u1.name && items.find((x) => x.id === twinB.id)?.path === pathB, `API: same-titled positions told apart by the full structure path ("${u1.name}" / "${pathB}") and PCODE`);
  const byCode = await json('/api/competency/positions?q=PK-TW-B&page=1', admin);
  check(JSON.stringify(ids(byCode.body)) === JSON.stringify([twinB.id]), 'API: search by PCODE');
  const byUnit = await json(`/api/competency/positions?q=${encodeURIComponent(u2c?.name ?? u2.name)}&page=1`, admin);
  check(byUnit.body.total > 0 && ids(byUnit.body).includes(twinB.id) && !ids(byUnit.body).includes(twinA.id), 'API: search by unit name (a lower level unit too)');
  const looseApi = await json('/api/competency/positions?q=PK-LOOSE&page=1', admin);
  check(looseApi.body.items[0]?.path === '', 'API: a position without a unit has an empty path (the screen says "directly under the company")');
  const pg1 = await json(`/api/competency/positions?q=${encodeURIComponent(PAGED)}&page=1`, admin), pg2 = await json(`/api/competency/positions?q=${encodeURIComponent(PAGED)}&page=2`, admin);
  check(pg1.body.items.length === 20 && pg1.body.more && pg2.body.items.length === 2 && !pg2.body.more && pg1.body.total === 22, 'API: server-side paging (20 + 2 of 22)');
  check((await json(`/api/competency/positions?q=${encodeURIComponent(TWIN)}&page=1`, viewer)).status === 403 && (await json('/api/competency/positions?q=', '')).status === 403, 'API: refused to the viewer and without a session');

  // --- direct posts of the form ----------------------------------------------------------------------------------------
  const form = ['name="scaleId"', 'name="nameAz"'];
  // a code sent with the form is ignored: the server issues it
  const fields = (label: string, positionId: string[]) => ({ code: `HACK_${label}`, nameAz: `Ad ${label}`, nameEn: `Name ${label}`, positionId });
  const made = (label: string) => db.competency.findFirst({ where: { companyId: 1, nameAz: `Ad ${label}` } });
  for (const [label, bad] of [['inactive', gone], ['deleted', deleted], ['another company’s', foreign]] as const) {
    await submit('/competencies', form, fields(`PK_BAD_${bad.id}`, [String(twinA.id), String(bad.id)]), { cookie: admin });
    check(!(await made(`PK_BAD_${bad.id}`)), `direct post with an ${label} position: refused before anything is saved`);
  }
  const hrUser = await db.user.findUniqueOrThrow({ where: { email: 'hr@grading.local' } });
  const deny = await db.permissionGrant.create({ data: { subjectType: 'USER', subjectKey: String(hrUser.id), resource: 'competency:profiles', action: 'EDIT', allow: false } });
  await submit('/competencies', form, fields('PK_HR_DENIED', [String(twinA.id)]), { cookie: hr, htmlCookie: admin });
  check(!(await made('PK_HR_DENIED')), 'HR without "edit" on profiles: a post with positions is refused (the competency is not saved either)');
  await db.permissionGrant.delete({ where: { id: deny.id } });
  const direct = await submit('/competencies', form, fields('PK_DIRECT', [String(twinB.id)]), { cookie: hr });
  const dc = await made('PK_DIRECT');
  check(!!dc && /^SR[0-9]{6}$/.test(dc.code) && !(await db.competency.count({ where: { code: { startsWith: 'HACK_' } } })), `direct post with a code of its own: ignored — the server issued ${dc?.code}`);
  check(!!dc && /\?link=/.test(`${direct.res.headers.get('location')} ${direct.res.headers.get('x-action-redirect')} ${direct.body.slice(0, 4000)}`) && !(await db.positionCompetencyItem.count({ where: { competencyId: dc.id } })), 'HR: saving with positions creates the competency only — no profile line until the confirmation');

  // --- the browser -------------------------------------------------------------------------------------------------------
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  const shots = process.env.PICKER_SHOTS;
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

      for (const [lang, label] of [['en', 'Related positions'], ['az', 'Aid olduğu vəzifələr']] as const) {
        await db.user.updateMany({ where: { email: 'admin@grading.local' }, data: { locale: lang } });
        await openNew(page);
        const text = await page.$eval('dialog[open] [data-competency-positions-field]', (e) => e.textContent ?? '');
        check(text.includes(label), `browser (${lang}): the new competency form has the "${label}" field`);
        await search(page, 'dialog[open]', 'PK-LOOSE');
        await shot(`picker-new-${lang}`);
        const o = await options(page, 'dialog[open]');
        check(o.length === 1 && o[0].path === (lang === 'az' ? 'Birbaşa şirkətə bağlı' : 'Directly under the company') && o[0].text.includes('PCODE: PK-LOOSE'), `browser (${lang}): a position without a unit shows "${o[0]?.path}", with its PCODE`);
      }
      // AZ from here on, in a fresh form
      await openNew(page);
      const S = 'dialog[open]';
      await search(page, S, TWIN);
      let o = await options(page, S);
      check(o.length === 2 && o.every((x) => x.text.includes(TWIN)) && new Set(o.map((x) => x.path)).size === 2 && o.some((x) => x.path === pathB), 'browser: two positions of the same title, each with its own structure path and PCODE');
      check(!o.some((x) => [gone.id, deleted.id, foreign.id].includes(x.id)), 'browser: inactive, deleted and another company’s positions are not offered');
      await page.click(`${S} [data-picker-option="${twinA.id}"]`); await page.click(`${S} [data-picker-option="${twinB.id}"]`);
      await search(page, S, 'PK-TW-B');
      o = await options(page, S);
      check(o.length === 1 && o[0].id === twinB.id, 'browser: search by PCODE');
      await search(page, S, u2c?.name ?? u2.name);
      o = await options(page, S);
      check(o.some((x) => x.id === twinB.id) && o.every((x) => (x.path + x.text).toLowerCase().includes((u2c?.name ?? u2.name).toLowerCase())), 'browser: search by unit name');
      await search(page, S, PAGED);
      check((await options(page, S)).length === 20, 'browser: the first page of 20');
      await Promise.all([page.waitForResponse((r) => r.url().includes('/api/competency/positions') && r.url().includes('page=2')), page.click(`${S} [data-picker-more]`)]);
      await settle(page, S);
      o = await options(page, S);
      check(o.length === 22, 'browser: "show more" loads the next page from the server');
      await page.click(`${S} [data-picker-option="${paged[20].id}"]`);
      await search(page, S, 'PK-LOOSE');
      await page.click(`${S} [data-picker-option="${loose.id}"]`);
      const chosen = async (scope: string) => page.$$eval(`${scope} [data-picker-chosen-item]`, (els) => els.map((e) => Number(e.getAttribute('data-picker-chosen-item'))));
      check(JSON.stringify(await chosen(S)) === JSON.stringify([twinA.id, twinB.id, paged[20].id, loose.id]), 'browser: four chosen across searches and pages — the choice is kept and listed apart');
      const chosenText = await page.$eval(`${S} [data-picker-chosen-item="${twinB.id}"]`, (e) => e.textContent ?? '');
      check(chosenText.includes(TWIN) && chosenText.includes('PCODE: PK-TW-B') && chosenText.includes(u2.name), 'browser: a chosen position is listed with its structure and PCODE');
      await page.click(`${S} [data-picker-remove="${twinB.id}"]`);
      check(JSON.stringify(await chosen(S)) === JSON.stringify([twinA.id, paged[20].id, loose.id]), 'browser: a position is removed from the choice');
      check((await page.$eval(`${S} [data-save-meaning]`, (e) => e.getAttribute('data-save-meaning'))) === 'save-then-link', 'browser: the form says saving creates the competency only, linking comes after a check and a confirmation');
      // the code is not typed: it is issued on saving and shown as such
      const codeField = await page.$eval(`${S} [data-competency-code]`, (e) => ({ value: (e as HTMLInputElement).value, readOnly: (e as HTMLInputElement).readOnly, named: e.hasAttribute('name') }));
      check(codeField.value === 'Avtomatik veriləcək' && codeField.readOnly && !codeField.named, 'browser: the code field says "Avtomatik veriləcək", read only, not sent');
      // a refused save keeps everything typed and chosen: a chosen position is deactivated before saving
      await search(page, S, 'PK-EXTRA');
      await page.click(`${S} [data-picker-option="${extra.id}"]`);
      await db.position.update({ where: { id: extra.id }, data: { active: false } });
      // clicking another field closes the list (outside the picker), then the fields are typed
      await page.click(`${S} input[name="nameAz"]`); await page.type(`${S} input[name="nameAz"]`, 'Yeni PK');
      await page.click(`${S} input[name="nameEn"]`); await page.type(`${S} input[name="nameEn"]`, 'New PK');
      await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST'), page.click(`${S} button[type="submit"]`)]);
      await page.waitForSelector(`${S} [role="alert"]`, { timeout: 15000 });
      await shot('picker-error-kept-az');
      const kept = await page.evaluate(() => ({ open: !!document.querySelector('dialog[open]'), nameAz: (document.querySelector('dialog[open] input[name="nameAz"]') as HTMLInputElement | null)?.value }));
      check(kept.open && kept.nameAz === 'Yeni PK' && JSON.stringify(await chosen(S)) === JSON.stringify([twinA.id, paged[20].id, loose.id, extra.id]) && !(await db.competency.count({ where: { nameAz: 'Yeni PK' } })), 'browser: a refused save keeps the dialog, the typed values and the chosen positions; nothing is saved');
      await page.click(`${S} [data-picker-remove="${extra.id}"]`);
      await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0', timeout: 60000 }), page.click(`${S} button[type="submit"]`)]);
      const created = await db.competency.findFirst({ where: { companyId: 1, nameAz: 'Yeni PK' } });
      check(!!created && /^SR[0-9]{6}$/.test(created.code), `browser: the competency got the code ${created?.code} from the server`);
      check(!!created && page.url().includes(`/competencies/${created.id}?link=`) && !(await db.positionCompetencyItem.count({ where: { competencyId: created?.id ?? 0 } })), 'browser: the save created the competency only and opened its page — no profile changed yet');
      if (created) {
        await page.waitForSelector('[data-link-from-save]', { timeout: 20000 });
        const L = '[data-link-positions]';
        check(JSON.stringify((await chosen(L)).sort((a, b) => a - b)) === JSON.stringify([twinA.id, paged[20].id, loose.id].sort((a, b) => a - b)), 'browser: the competency page continues with the three positions chosen');
        const four = sv.levels.find((l) => l.score === '4')!;
        await page.select('[data-link-level]', String(four.id));
        await page.type('[data-link-weight]', '2');
        await page.click('[data-link-check]');
        await page.waitForSelector('[data-link-plan]', { timeout: 20000 });
        const states = await page.$$eval('[data-link-plan] tbody tr', (rows) => rows.map((r) => [r.querySelector('td')?.textContent, r.querySelector('[data-link-state]')?.getAttribute('data-link-state')]));
        await shot('picker-plan-az');
        const st = Object.fromEntries(states);
        check(st['PK-TW-A'] === 'NEW_DRAFT_FROM_ACTIVE' && st['PK-LOOSE'] === 'NEW_PROFILE' && st[paged[20].pcode] === 'NEW_PROFILE', `browser: the effect on the profiles is shown before anything changes (${states.map((s) => s.join(':')).join(', ')})`);
        check((await db.positionCompetencyItem.count({ where: { competencyId: created.id } })) === 0, 'browser: the check alone writes nothing');
        await page.click('[data-link-apply]');
        await page.waitForFunction(() => !document.querySelector('[data-link-plan]') && !!document.querySelector('[role="status"]'), { timeout: 20000 });
        const lines = await db.positionCompetencyItem.findMany({ where: { competencyId: created.id }, include: { profile: true, requiredLevel: true } });
        check(lines.length === 3 && lines.every((l) => l.profile.status === 'DRAFT' && l.requiredLevel.score === '4' && Number(l.weight) === 2), 'browser: confirmed — the competency is in three draft profiles with level 4 and weight 2');
        check((await activeState()) === active0, 'browser: the active profile of the position is unchanged (the line went to a new draft copied from it)');

        // the edit form: current links, a deactivated position marked and kept
        await db.position.update({ where: { id: loose.id }, data: { active: false } });
        await page.goto(`${BASE}/competencies/${created.id}`, { waitUntil: 'networkidle0' });
        await clickButton(page, ['Redaktə et', 'Edit']);
        await page.waitForSelector('dialog[open] [data-existing-links]', { timeout: 10000 });
        const ex = await page.$$eval('dialog[open] [data-existing-link]', (els) => els.map((e) => [Number(e.getAttribute('data-existing-link')), e.hasAttribute('data-existing-inactive')] as [number, boolean]));
        await shot('picker-edit-existing-az');
        check(ex.length === 3 && ex.some(([id, off]) => id === loose.id && off) && ex.filter(([, off]) => off).length === 1, 'browser: the edit form lists the three current links; the deactivated position is marked');
        await search(page, 'dialog[open]', TWIN);
        o = await options(page, 'dialog[open]');
        check(o.find((x) => x.id === twinA.id)?.linked === true && o.find((x) => x.id === twinB.id)?.linked === false, 'browser: in the edit form a linked position cannot be chosen again; others can');
        await page.keyboard.press('Escape');
        await clickButton(page, ['Ləğv et', 'Cancel']);
        check((await db.positionCompetencyItem.count({ where: { competencyId: created.id, profile: { positionId: loose.id } } })) === 1, 'the deactivated position keeps its link (not removed silently)');
      }
      // phone width: the form and its picker without sideways scrolling
      await page.setViewport({ width: 390, height: 860 });
      await openNew(page);
      await search(page, 'dialog[open]', TWIN);
      await page.click(`dialog[open] [data-picker-option="${twinB.id}"]`);
      const over = await page.evaluate(() => { const d = document.querySelector('dialog[open]') as HTMLElement; return Math.max(document.documentElement.scrollWidth - window.innerWidth, d.scrollWidth - d.clientWidth); });
      await shot('picker-new-az-390');
      check(over <= 0, `browser: 390 px — the form and the picker do not scroll sideways (${over} px)`);
    } finally { await browser.close(); }
  }

  // the copy goes on as it was: test positions inactive (those with profiles stay as history), the rest removed
  const mine = [twinA, twinB, loose, gone, deleted, extra, ...paged].map((p) => p.id);
  await db.position.updateMany({ where: { id: { in: mine } }, data: { active: false } });
  await db.position.deleteMany({ where: { id: { in: mine }, competencyProfiles: { none: {} } } });
  await db.position.delete({ where: { id: foreign.id } });
  await db.company.delete({ where: { id: otherCo.id } });
  await db.competency.updateMany({ where: { companyId: 1, id: { gt: comp0 } }, data: { active: false } });
  await db.user.updateMany({ where: { email: { in: emails } }, data: { locale: 'en' } });
  check((await grading()) === g0, 'grading results, periods and snapshots unchanged');
  await finish('picker');
}

async function openNew(page: Page) {
  await page.goto(`${BASE}/competencies`, { waitUntil: 'networkidle0' });
  await clickButton(page, ['Yeni səriştə', 'New competency']);
  await page.waitForSelector('dialog[open] [data-position-picker]', { timeout: 10000 });
}

async function clickButton(page: Page, labels: string[]) {
  const at = await page.$$eval('button', (bs, ls) => bs.findIndex((b) => ls.includes((b.textContent ?? '').trim()) && (b as HTMLElement).offsetParent !== null), labels);
  if (at < 0) throw new Error(`No button ${labels.join(' / ')}`);
  await (await page.$$('button'))[at].click();
}

/** Types a search into a picker and waits for the server's answer to be shown. */
async function search(page: Page, scope: string, text: string) {
  const input = `${scope} [data-picker-search]`;
  await page.click(input);
  await page.$eval(input, (e) => { const el = e as HTMLInputElement; const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!; set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); });
  await Promise.all([page.waitForResponse((r) => r.url().includes('/api/competency/positions') && decodeURIComponent(r.url()).includes(`q=${text}`), { timeout: 20000 }), page.type(input, text)]);
  await settle(page, scope);
}

async function settle(page: Page, scope: string) {
  await new Promise((r) => setTimeout(r, 250));
  await page.waitForFunction((s) => { const l = document.querySelector(`${s} [data-picker-list]`); return !!l && !/Working…|İcra olunur/.test(l.textContent ?? ''); }, { timeout: 20000 }, scope);
}

const options = (page: Page, scope: string): Promise<Opt[]> => page.$$eval(`${scope} [data-picker-option]`, (els) => els.map((e) => ({
  id: Number(e.getAttribute('data-picker-option')), linked: e.hasAttribute('data-picker-linked'), path: e.querySelector('[data-picker-path]')?.textContent ?? '', text: e.textContent ?? '',
})));

main().catch((e) => { console.error(e); process.exit(1); });
