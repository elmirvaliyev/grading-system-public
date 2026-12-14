// Competency periods, stage G3 (docs/12 §7), with the real screens on the isolated copy (check:closing; part of
// check:all). Prepared here as test data on the throw-away copy only: positions with a reporting line, employees,
// accounts, profiles. Then, as the users would, in the browser: HR adds participants, the manager rates and submits,
// HR reviews and publishes; the close is refused while an assessment is open; HR closes — nothing is published by it;
// direct requests and SQL writes on the closed period are refused, publishing a completed result is the one step left;
// HR archives after confirming how many stay unpublished; the archive shows the results as recorded while today's
// position, competency and profile change; a second period is assessed and closed; the comparison shows a difference
// only on the same basis and marks a changed position; the Excel exports keep codes as text and follow the rights;
// another company's period and other roles are refused; grading results and the structure archive stay unchanged.
// Screenshots with CLOSE_SHOTS=<dir>.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import ExcelJS from 'exceljs';
import puppeteer, { type Page } from 'puppeteer-core';
import { db } from '@/server/db';
import * as C from '@/core/competencies';
import * as P from '@/core/competency-periods';
import * as K from '@/core/competency-close';
import { BASE, assertTarget, check, finish, get, pageHtml, signIn, status, submit, submitHtml } from './http-harness';

const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const untouchable = async () => hash([await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }),
  await db.structureVersion.findMany({ orderBy: { id: 'asc' } }), await db.unitVersion.findMany({ orderBy: { id: 'asc' } }), await db.positionVersion.findMany({ orderBy: { id: 'asc' } }), await db.assignmentVersion.findMany({ orderBy: { id: 'asc' } })]);
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const PASSWORD = 'Closer#2026';

async function main() {
  await assertTarget();
  const g0 = await untouchable();
  const sys = { name: 'Check setup', companyId: 1 };

  // ── test data on the copy ────────────────────────────────────────────────────────────────────────────────
  const pos = await db.position.findMany({ where: { companyId: 1, active: true, reportsToId: null, competencyProfiles: { none: {} } }, orderBy: { id: 'desc' }, take: 5 });
  const [PP, QQ, RR, ZZ, MM] = pos;
  for (const p of [PP, QQ, RR, ZZ]) await db.position.update({ where: { id: p.id }, data: { reportsToId: MM.id } });
  const person = (no: string) => db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'Close', fullName: `${no} Close` } });
  const place = (employeeId: number, p: { id: number; orgUnitId: number | null }, start: string, end: string | null = null) =>
    db.employeeAssignment.create({ data: { companyId: 1, employeeId, positionId: p.id, orgUnitId: p.orgUnitId!, startDate: d(start), endDate: end ? d(end) : null, isPrimary: true, status: end ? 'ENDED' : 'ACTIVE' } });
  // TabelNo with leading zeros: the export must keep them
  const E = await person('000451'), E2 = await person('000452'), E3 = await person('000453'), E5 = await person('000455'), MG = await person('000459');
  await place(E.id, PP, '2025-01-01', '2026-06-30'); await place(E.id, ZZ, '2026-07-01'); // E moves to another position in the second half
  await place(E2.id, QQ, '2025-01-01'); await place(E3.id, QQ, '2025-01-01'); await place(E5.id, RR, '2025-01-01'); await place(MG.id, MM, '2025-01-01');
  const pw = await bcrypt.hash(PASSWORD, 10);
  const account = (email: string, name: string, employeeId: number | null, role = 'VIEWER') => db.user.create({ data: { companyId: 1, email, name, role, passwordHash: pw, employeeId, locale: 'en' } });
  await account('cc.mgr@grading.local', 'CC Manager', MG.id);
  await account('cc.emp@grading.local', 'CC Employee', E.id);
  await account('cc.emp2@grading.local', 'CC Employee 2', E2.id);
  await db.user.updateMany({ where: { email: { in: ['admin@grading.local', 'hr@grading.local', 'viewer@grading.local'] } }, data: { locale: 'en' } });
  const stdScale = await db.competencyScale.findFirstOrThrow({ where: { companyId: 1, isSystem: true } });
  const std = (await C.currentScaleVersion(db, stdScale.id))!;
  const lv = (s: string, levels = std.levels) => levels.find((l) => l.score === s)!.id;
  const comp = (n: string) => C.saveCompetency(1, null, { nameAz: n, nameEn: n, descriptionAz: null, descriptionEn: null, categoryId: null, scaleId: std.scaleId, active: true }, sys);
  const c1 = await comp('CC Lead'), c2 = await comp('CC Team');
  const profile = async (p: { id: number }, lines: [number, string][], from: string) => {
    for (const [cid, s] of lines) { const plan = await C.planLinks(db, 1, null, cid, [p.id], lv(s), null); await C.applyLinks(1, null, cid, [p.id], lv(s), null, plan.stamp, sys); }
    const dr = await db.positionCompetencyProfile.findFirstOrThrow({ where: { positionId: p.id, status: 'DRAFT' } });
    await C.setDraftDate(1, null, dr.id, from, sys); await C.activateProfile(1, null, dr.id, sys);
  };
  for (const p of [PP, QQ, RR, ZZ]) await profile(p, [[c1.id, '3'], [c2.id, '4']], '2026-01-01');

  const hr = await signIn('hr@grading.local', 'HrUser#2026'), viewer = await signIn('viewer@grading.local', 'Viewer#2026');
  const mgr = await signIn('cc.mgr@grading.local', PASSWORD), emp = await signIn('cc.emp@grading.local', PASSWORD), emp2 = await signIn('cc.emp2@grading.local', PASSWORD);
  check(!!hr && !!viewer && !!mgr && !!emp && !!emp2, 'sign-in: HR, viewer, the manager and two employees');

  // model and the first period on the screens (forms)
  await submit('/competencies/models', ['name="code"', 'name="nameAz"'], { code: 'CC_MODEL', nameAz: 'Rəhbər (G3)', nameEn: 'Manager (G3)' }, { cookie: hr });
  const model = await db.competencyModel.findFirstOrThrow({ where: { code: 'CC_MODEL' } });
  await submit(`/competencies/models/${model.id}`, ['name="versionId"', '>Activate<'], {}, { cookie: hr });
  const mv = await db.competencyModelVersion.findFirstOrThrow({ where: { modelId: model.id } });
  const newPeriod = async (name: string, start: string, end: string) => {
    await submit('/competencies/periods', ['name="modelVersionId"', 'name="startDate"'], { name, startDate: start, endDate: end, referenceDate: '', modelVersionId: String(mv.id) }, { cookie: hr });
    const p = await db.competencyPeriod.findFirstOrThrow({ where: { name } });
    await submit(`/competencies/periods/${p.id}`, ['name="id"', '>Activate<'], {}, { cookie: hr });
    return p;
  };
  const A1 = await newPeriod('CC 2026 H1', '2026-01-01', '2026-06-30');
  check((await db.competencyPeriod.findUniqueOrThrow({ where: { id: A1.id } })).status === 'ACTIVE', 'HR creates and activates the first period on the screens');
  const aUrl = `/competencies/periods/${A1.id}`;

  const exe = BROWSERS.find((b) => fs.existsSync(b));
  if (!exe) { check(false, 'browser: no Edge or Chrome found'); return finish('closing'); }
  const shots = process.env.CLOSE_SHOTS;
  const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-first-run', '--disable-extensions'] });
  const login = async (email: string, password: string) => {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0', timeout: 120000 });
    await page.type('#email', email); await page.type('#password', password);
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('button[type="submit"]')]);
    return page;
  };
  const shot = async (page: Page, name: string) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }); } };
  /** Clicks a confirm button by its text and confirms in the dialog; waits for the success status. */
  const confirm = async (page: Page, label: string) => {
    await page.evaluate((l) => { const b = [...document.querySelectorAll('button[type="button"]')].find((x) => x.textContent?.trim() === l) as HTMLButtonElement | undefined; b?.click(); }, label);
    await page.waitForFunction((l) => [...document.querySelectorAll('dialog[open] button[type="submit"]')].some((x) => x.textContent?.trim() === l), { timeout: 20000 }, label);
    await page.evaluate((l) => { ([...document.querySelectorAll('dialog[open] button[type="submit"]')].find((x) => x.textContent?.trim() === l) as HTMLButtonElement).click(); }, label);
    await page.waitForFunction(() => !document.querySelector('dialog[open]') || !!document.querySelector('dialog[open] [role="alert"]'), { timeout: 30000 });
    await page.reload({ waitUntil: 'networkidle0' });
  };
  const rate = async (mp: Page, assessmentId: number, score: string) => {
    const items = await db.competencyAssessmentItem.findMany({ where: { assessmentId, supersededAt: null }, orderBy: { sortOrder: 'asc' } });
    const a = await db.competencyAssessment.findUniqueOrThrow({ where: { id: assessmentId } });
    const levels = JSON.parse(a.scaleLevels) as { id: number; score: string }[];
    await mp.goto(`${BASE}/my/assessments/${assessmentId}`, { waitUntil: 'networkidle0' });
    for (const it of items) await mp.click(`input[name="level_${it.id}"][value="${levels.find((l) => l.score === score)!.id}"]`);
    await mp.click('[data-answers-submit]');
    await mp.waitForFunction(() => !document.querySelector('[data-answer-form]'), { timeout: 20000 });
  };
  const addParticipants = async (hp: Page, periodId: number, people: string[]) => {
    await hp.goto(`${BASE}/competencies/periods/${periodId}`, { waitUntil: 'networkidle0' });
    for (const no of people) {
      await hp.$eval('[data-participant-search]', (e) => { (e as HTMLInputElement).value = ''; });
      await hp.type('[data-participant-search]', no);
      await hp.waitForFunction((n) => [...document.querySelectorAll('[data-participant-option]')].some((r) => r.getAttribute('data-participant-option') === n) && document.querySelectorAll('[data-participant-option]').length === 1, { timeout: 20000 }, no);
      const id = (await db.employee.findFirstOrThrow({ where: { employeeNo: no } })).id;
      await hp.click(`[data-pick="${id}:0"]`);
    }
    await hp.click('[data-participants-check]');
    await hp.waitForSelector('[data-participants-plan]', { timeout: 20000 });
    await hp.click('[data-participants-confirm]');
    await hp.waitForFunction(() => !document.querySelector('[data-participants-plan]') && !!document.querySelector('[role="status"]'), { timeout: 20000 });
    return db.competencyAssessment.findMany({ where: { periodId }, orderBy: { id: 'asc' } });
  };
  const of = (rows: { id: number; employeeId: number }[], e: { id: number }) => rows.find((r) => r.employeeId === e.id)!.id;

  try {
    const hp = await login('hr@grading.local', 'HrUser#2026');
    const mp = await login('cc.mgr@grading.local', PASSWORD);

    // ── period 1: participants, rating, review ────────────────────────────────────────────────────────────
    const rows1 = await addParticipants(hp, A1.id, ['000451', '000452', '000453', '000455']);
    check(rows1.length === 4 && rows1.every((r) => r.status === 'DRAFT'), 'browser: HR adds four participants (the server finds assignment, position and profile)');
    const [a1E, a1E2, a1E3, a1E5] = [of(rows1, E), of(rows1, E2), of(rows1, E3), of(rows1, E5)];
    await hp.goto(`${BASE}${aUrl}`, { waitUntil: 'networkidle0' });
    check(await hp.$eval('[data-close-blocked]', (e) => e.getAttribute('data-close-blocked')) === '4' && !!(await hp.$('[data-close-disabled]')), 'browser: the close is refused while 4 assessments are open (button disabled, the open ones listed)');
    await shot(hp, 'close-blocked');
    await rate(mp, a1E, '3'); await rate(mp, a1E2, '2'); await rate(mp, a1E3, '4'); await rate(mp, a1E5, '3');
    const open = (await get(aUrl, hr));
    check(/data-close-blocked="4"/.test(open), 'four submitted assessments still block the close (submitted is not complete)');
    for (const id of [a1E, a1E2, a1E3, a1E5]) await submit(`/competencies/assessments/${id}`, ['value="complete"'], {}, { cookie: hr });
    await hp.goto(`${BASE}/competencies/assessments/${a1E}`, { waitUntil: 'networkidle0' });
    await confirm(hp, 'Publish');
    await submit(`/competencies/assessments/${a1E5}`, ['value="publish"'], {}, { cookie: hr });
    check((await db.competencyAssessment.findUniqueOrThrow({ where: { id: a1E } })).status === 'PUBLISHED', 'browser: HR completes the reviews and publishes one result');
    check(!(await get('/my/results', emp2)).includes('data-my-score'), 'a completed, unpublished result is not shown to its employee');
    // forms captured while the period is active, replayed after the close
    const returnForm = await pageHtml(`/competencies/assessments/${a1E2}`, hr);
    const periodForm = await pageHtml(aUrl, hr);

    // ── close in the browser ──────────────────────────────────────────────────────────────────────────────
    await hp.goto(`${BASE}${aUrl}`, { waitUntil: 'networkidle0' });
    const counts = await hp.$$eval('[data-close-counts] [data-count]', (els) => Object.fromEntries(els.map((e) => [e.getAttribute('data-count'), e.getAttribute('data-value')])));
    check(counts.participants === '4' && counts.open === '0' && counts.COMPLETED === '2' && counts.PUBLISHED === '2' && counts.withScore === '4', `browser: the close summary — ${JSON.stringify(counts)}`);
    await shot(hp, 'close-summary');
    await confirm(hp, 'Close the period');
    const closed = await db.competencyPeriod.findUniqueOrThrow({ where: { id: A1.id } });
    check(closed.status === 'CLOSED' && !!closed.closedBy && !!closed.closeSummary, `browser: HR closes the period (${closed.status}, by ${closed.closedBy})`);
    check((await db.competencyAssessment.count({ where: { periodId: A1.id, status: 'PUBLISHED' } })) === 2, 'closing published nothing (still 2 published, 2 completed)');
    check(!!(await hp.$('[data-period-closed="CLOSED"]')), 'the period page shows the close (who and when)');
    await shot(hp, 'closed');

    // ── a closed period is frozen ─────────────────────────────────────────────────────────────────────────
    const before = hash(await db.competencyAssessment.findMany({ where: { periodId: A1.id }, orderBy: { id: 'asc' } }));
    const replay = await submitHtml(returnForm, `/competencies/assessments/${a1E2}`, ['value="return"'], { reason: 'after the close' }, { cookie: hr });
    check(replay.body.includes('The period is closed') && (await db.competencyAssessment.findUniqueOrThrow({ where: { id: a1E2 } })).status === 'COMPLETED', 'a return posted directly after the close is refused (form taken before the close)');
    const rename = await submitHtml(periodForm, aUrl, ['name="name"', 'name="modelVersionId"'], { name: 'renamed after the close' }, { cookie: hr });
    check(rename.body.includes('A closed or archived period does not change') && (await db.competencyPeriod.findUniqueOrThrow({ where: { id: A1.id } })).name === 'CC 2026 H1', 'editing the closed period directly is refused');
    check(!(await get(`/competencies/assessments/${a1E2}`, hr)).includes('value="return"') && (await get(`/competencies/assessments/${a1E2}`, hr)).includes('data-period-frozen="CLOSED"'), 'the assessment page offers no return any more and says the period is closed');
    const sql = await Promise.allSettled([
      db.competencyAssessment.update({ where: { id: a1E2 }, data: { overallComment: 'sql' } }),
      db.competencyAnswer.updateMany({ where: { assessmentId: a1E2, current: true }, data: { comment: 'sql' } }),
      db.competencyPeriod.update({ where: { id: A1.id }, data: { status: 'ACTIVE' } }),
    ]);
    check(sql.every((r) => r.status === 'rejected'), 'direct SQL writes on the closed period are refused by the database');
    check(hash(await db.competencyAssessment.findMany({ where: { periodId: A1.id }, orderBy: { id: 'asc' } })) === before, 'the closed period’s assessments are unchanged');
    check(!(await get('/my/assessments?show=all', mgr)).includes('data-my-assessment="000452"') && (await status(`/my/assessments/${a1E2}`, mgr)) === 404, 'the manager’s daily list shows no task of the closed period, and its form does not open');
    // the one step left: publishing a completed result
    await hp.goto(`${BASE}/competencies/assessments/${a1E3}`, { waitUntil: 'networkidle0' });
    await confirm(hp, 'Publish');
    check((await db.competencyAssessment.findUniqueOrThrow({ where: { id: a1E3 } })).status === 'PUBLISHED', 'browser: in the closed period HR still publishes a completed result');
    const publishForm = await pageHtml(`/competencies/assessments/${a1E2}`, hr);

    // ── archive in the browser ────────────────────────────────────────────────────────────────────────────
    await hp.goto(`${BASE}${aUrl}`, { waitUntil: 'networkidle0' });
    const msg = await hp.evaluate(() => { ([...document.querySelectorAll('button[type="button"]')].find((x) => x.textContent?.trim() === 'Archive the period') as HTMLButtonElement).click(); return new Promise<string>((r) => setTimeout(() => r(document.querySelector('dialog[open]')?.textContent ?? ''), 500)); });
    check(msg.includes('1 completed result(s) are not published'), 'browser: archiving asks to confirm that 1 completed result stays unpublished');
    await hp.keyboard.press('Escape');
    await confirm(hp, 'Archive the period');
    const arch = await db.competencyPeriod.findUniqueOrThrow({ where: { id: A1.id } });
    check(arch.status === 'ARCHIVED' && K.archiveSummaryOf(arch)?.unpublished === 1, 'browser: HR archives the period; the unpublished count is recorded');
    const late = await submitHtml(publishForm, `/competencies/assessments/${a1E2}`, ['value="publish"'], {}, { cookie: hr });
    check(late.body.includes('The period is archived') && (await db.competencyAssessment.findUniqueOrThrow({ where: { id: a1E2 } })).status === 'COMPLETED', 'after archiving, a publication posted directly is refused');
    check((await get('/my/results', emp)).includes('data-my-score="3.00"') && !(await get('/my/results', emp2)).includes('data-my-score'), '“My results”: the employee keeps the published past result; the unpublished one stays hidden');

    // ── the archive screens; today’s changes leave them alone ─────────────────────────────────────────────
    await hp.goto(`${BASE}/competencies/archive`, { waitUntil: 'networkidle0' });
    check(!!(await hp.$('[data-archive-period="CC 2026 H1"]')), 'browser: the period archive lists the archived period');
    await hp.goto(`${BASE}/competencies/archive/${A1.id}?q=000452`, { waitUntil: 'networkidle0' });
    check(await hp.$$eval('[data-archive-row]', (r) => r.map((x) => x.getAttribute('data-archive-row')).join()) === '000452' && !!(await hp.$('[data-snapshot-note]')) && !!(await hp.$('[data-no-correction]')), 'browser: period → participants with search; the snapshot limitation and “no correction” are stated');
    const oldPcode = PP.pcode;
    await db.position.update({ where: { id: PP.id }, data: { pcode: `${PP.pcode}-NEW`, title: 'Renamed today', titleDetail: 'Renamed today' } });
    await db.competency.update({ where: { id: c1.id }, data: { nameEn: 'Renamed competency', nameAz: 'Yeni ad' } });
    await hp.goto(`${BASE}/competencies/archive/${A1.id}/${a1E}`, { waitUntil: 'networkidle0' });
    const detail = await hp.evaluate(() => ({ pcode: document.querySelector('[data-recorded-pcode]')?.getAttribute('data-recorded-pcode'), body: document.body.textContent ?? '' }));
    check(detail.pcode === oldPcode && !detail.body.includes('Renamed today') && !detail.body.includes('Renamed competency') && detail.body.includes('CC Lead'), 'browser: the result detail keeps the recorded PCODE, title and competency name after today’s changes');
    await shot(hp, 'archive-detail');
    await db.position.update({ where: { id: PP.id }, data: { pcode: oldPcode, title: PP.title, titleDetail: PP.titleDetail } });
    await db.competency.update({ where: { id: c1.id }, data: { nameEn: 'CC Lead', nameAz: 'CC Lead' } });

    // ── period 2: a new scale version on Q (same competencies), assessed and closed ──────────────────────────
    const v2 = await C.newScaleVersion(1, stdScale.id, sys);
    await C.activateScaleVersion(1, v2.id, sys);
    const v2levels = (await C.currentScaleVersion(db, stdScale.id))!.levels;
    const qd = await C.createProfileDraft(1, null, QQ.id, sys);
    for (const it of await db.positionCompetencyItem.findMany({ where: { profileId: qd.id } })) await C.updateItem(1, null, it.id, lv(it.competencyId === c1.id ? '3' : '4', v2levels), null, sys);
    await C.setDraftDate(1, null, qd.id, '2026-07-01', sys); await C.activateProfile(1, null, qd.id, sys);
    const B2 = await newPeriod('CC 2026 H2', '2026-07-01', '2026-12-31');
    const rows2 = await addParticipants(hp, B2.id, ['000451', '000452', '000455']);
    const [b2E, b2E2, b2E5] = [of(rows2, E), of(rows2, E2), of(rows2, E5)];
    check(rows2.find((r) => r.id === b2E)!.positionId === ZZ.id && rows2.find((r) => r.id === b2E2)!.scaleVersionId === v2.id, 'second period: E is on the new position, Q’s profile uses the new scale version');
    await rate(mp, b2E, '4'); await rate(mp, b2E2, '4'); await rate(mp, b2E5, '4');
    for (const id of [b2E, b2E2, b2E5]) { await submit(`/competencies/assessments/${id}`, ['value="complete"'], {}, { cookie: hr }); await submit(`/competencies/assessments/${id}`, ['value="publish"'], {}, { cookie: hr }); }
    await hp.goto(`${BASE}/competencies/periods/${B2.id}`, { waitUntil: 'networkidle0' });
    await confirm(hp, 'Close the period');
    check((await db.competencyPeriod.findUniqueOrThrow({ where: { id: B2.id } })).status === 'CLOSED', 'browser: the second period is assessed and closed');

    // ── comparison in the browser ─────────────────────────────────────────────────────────────────────────
    await hp.goto(`${BASE}/competencies/compare`, { waitUntil: 'networkidle0' });
    await hp.click('[data-compare-period="CC 2026 H1"]'); await hp.click('[data-compare-period="CC 2026 H2"]');
    await hp.type('input[name="q"]', '00045');
    await Promise.all([hp.waitForNavigation({ waitUntil: 'networkidle0' }), hp.click('[data-compare-form] button.btn-primary')]);
    const cmp = await hp.$$eval('[data-compare-row]', (rows) => rows.map((r) => ({ key: r.getAttribute('data-compare-row'), steps: [...r.querySelectorAll('[data-step]')].map((s) => s.getAttribute('data-step')), nc: r.querySelector('[data-not-comparable]')?.getAttribute('data-not-comparable') ?? null, moved: !!r.querySelector('[data-position-changed]'), levels: [...r.querySelectorAll('[data-level-delta]')].map((x) => x.getAttribute('data-level-delta')) })));
    const row = (no: string, pcode: string) => cmp.find((r) => r.key === `${no}:${pcode}`);
    check(row('000455', RR.pcode)?.steps.join() === '+1.00' && row('000455', RR.pcode)?.levels.join() === '+1,+1', `browser: same position, profile and scale → the score difference is shown (+1.00): ${JSON.stringify(row('000455', RR.pcode))}`);
    check(row('000452', QQ.pcode)?.steps.join() === 'n/a' && (row('000452', QQ.pcode)?.nc ?? '').includes('SCALE_VERSION') && row('000452', QQ.pcode)!.levels.every((x) => x === ''), 'browser: another scale version → “not comparable”, no score or level difference');
    check(!!row('000451', PP.pcode)?.moved && !!row('000451', ZZ.pcode)?.moved && row('000451', PP.pcode)!.steps.length === 0 && row('000451', ZZ.pcode)!.steps.length === 0, 'browser: the employee whose position changed has a row per position, marked, never compared across them');
    await shot(hp, 'compare');

    // ── Excel exports: codes as text, the screen’s filter, the rights ───────────────────────────────────────
    const xlsx = async (url: string, cookie: string) => { const res = await fetch(BASE + url, { headers: { cookie } }); if (res.status !== 200) return { status: res.status, wb: null }; const wb = new ExcelJS.Workbook(); await wb.xlsx.load(Buffer.from(await res.arrayBuffer()) as unknown as ArrayBuffer); return { status: 200, wb }; };
    const results = await xlsx(`/api/competency/export?type=results&period=${A1.id}`, hr);
    const sheet = results.wb?.getWorksheet('Results');
    const cells = sheet ? [2, 3, 4, 5].map((r) => [sheet.getRow(r).getCell(1).value, sheet.getRow(r).getCell(4).value, sheet.getRow(r).getCell(1).numFmt]) : [];
    check(results.status === 200 && cells.length === 4 && cells.every(([no, pc, fmt]) => typeof no === 'string' && /^0004/.test(no as string) && typeof pc === 'string' && fmt === '@'), `results export: TabelNo and PCODE as text cells with their zeros (${JSON.stringify(cells.slice(0, 2))})`);
    const filtered = await xlsx(`/api/competency/export?type=results&period=${A1.id}&q=000452`, hr);
    check(filtered.wb?.getWorksheet('Results')?.rowCount === 2, 'the export follows the screen’s filter (one row)');
    const details = await xlsx(`/api/competency/export?type=details&period=${A1.id}`, hr);
    check((details.wb?.getWorksheet('Competency details')?.rowCount ?? 0) === 1 + 8, 'details export: one row per competency line (4 × 2)');
    const compare = await xlsx(`/api/competency/export?type=compare&p=${A1.id}&p=${B2.id}&q=00045`, hr);
    const cs = compare.wb?.getWorksheet('Comparison');
    const cmpRows = cs ? [...Array(cs.rowCount - 1).keys()].map((i) => cs.getRow(i + 2).values as unknown[]) : [];
    check(compare.status === 200 && cmpRows.some((r) => r.includes('+1.00')) && cmpRows.some((r) => r.some((v) => typeof v === 'string' && v.startsWith('not comparable'))), 'comparison export: the difference where comparable, the reason where not');
    for (const [who, cookie] of [['viewer', viewer], ['the employee', emp], ['the manager', mgr]] as const) {
      check((await fetch(`${BASE}/api/competency/export?type=results&period=${A1.id}`, { headers: { cookie } })).status === 403, `${who}: the archive export is refused (a general export right opens no personal results)`);
      check((await fetch(`${BASE}/competencies/archive/${A1.id}`, { headers: { cookie }, redirect: 'manual' })).status === 307, `${who}: the archive screen is refused`);
    }
    // the screen and the export read one set: the same filter gives the same rows
    for (const q of ['', '00045', '000453']) {
      const page = await get(`/competencies/archive/${A1.id}${q ? `?q=${q}` : ''}`, hr);
      const onScreen = Number(/data-archive-rows="(\d+)"/.exec(page)?.[1] ?? 0);
      const file = await xlsx(`/api/competency/export?type=results&period=${A1.id}${q ? `&q=${q}` : ''}`, hr);
      check(onScreen > 0 && (file.wb?.getWorksheet('Results')?.rowCount ?? 0) - 1 === onScreen, `list and export: the same ${onScreen} result(s) for the filter "${q}"`);
    }
    check((await db.competencyAssessment.count({ where: { periodId: { in: [A1.id, B2.id] }, scopeRecordedAt: null } })) === 0, 'every new assessment has its structure units recorded by the database');
    // a structure manager (scoped) has no competency screens at all; a past rater gets nothing from having rated
    const smUser = await account('cc.sm@grading.local', 'CC Structure manager', null, 'STRUCTURE_MANAGER');
    await db.userStructureAccess.create({ data: { userId: smUser.id, orgUnitId: PP.unit1Id ?? PP.orgUnitId!, includeChildren: true } });
    const sm = await signIn('cc.sm@grading.local', PASSWORD);
    check(!!sm && (await status(`/competencies/archive/${A1.id}`, sm)) === 307 && (await fetch(`${BASE}/api/competency/export?type=results&period=${A1.id}`, { headers: { cookie: sm } })).status === 403, 'a structure manager is refused the archive and its export (no competency right)');
    // another company's closed period: not found for this company, also not by id
    const other = await db.company.create({ data: { name: 'CC Other company', plan: 'STARTER', licensedUsers: 0 } });
    const om = await P.createModel(other.id, { code: 'OTHER', nameAz: 'O', nameEn: 'O', descriptionAz: null, descriptionEn: null }, sys);
    const omv = await db.competencyModelVersion.findFirstOrThrow({ where: { modelId: om.id } });
    await P.activateModelVersion(other.id, omv.id, sys);
    const op = await P.createPeriod(other.id, { name: 'Other 2026', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: null, modelVersionId: omv.id }, sys);
    await P.activatePeriod(other.id, op.id, sys);
    await K.closePeriod(other.id, op.id, (await K.closePreview(db, other.id, null, op.id)).stamp, sys);
    check((await status(`/competencies/archive/${op.id}`, hr)) === 404 && (await fetch(`${BASE}/api/competency/export?type=results&period=${op.id}`, { headers: { cookie: hr } })).status === 404, 'another company’s closed period: its archive and export are not found');
    check((await fetch(`${BASE}/api/competency/export?type=compare&p=${A1.id}&p=${op.id}`, { headers: { cookie: hr } })).status === 400, 'another company’s period cannot be compared');
    check((await status(`/competencies/archive/${B2.id}/${a1E}`, hr)) === 404, 'a result is opened only under its own period');

    // phone width: the close card and the archive do not scroll sideways
    for (const url of [`/competencies/periods/${B2.id}`, `/competencies/archive/${A1.id}`]) {
      await hp.setViewport({ width: 390, height: 900 });
      await hp.goto(`${BASE}${url}`, { waitUntil: 'networkidle0' });
      const over = await hp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(over <= 0, `${url} at 390 px does not scroll sideways (${over} px)`);
    }
  } finally { await browser.close(); }

  // the copy goes on to the next checks: the test accounts deactivated so they hold no licence seat
  await db.user.updateMany({ where: { email: { startsWith: 'cc.' } }, data: { active: false } });
  check((await untouchable()) === g0, 'grading results, period snapshots and the structure archive unchanged');
  await finish('closing');
}

main().catch((e) => { console.error(e); process.exit(1); });
