// Competency assessment, stage G2, with the real screens on the isolated copy (check:assessment; part of check:all).
// Prepared here as test data on the throw-away copy only: employees, assignments, a reporting line, accounts, two
// competency profiles. Then, as the users would: HR creates a model and a period on the screens and adds participants in
// the browser (the right profile on the reference date, primary and additional assignment, the manager proposal and
// its blocks); the manager saves partly, is refused an incomplete submission, submits; direct requests by others are
// refused; HR returns with a reason, the manager resubmits, HR changes a rater, completes and publishes; the employee
// sees the result only after publication; later changes of PCODE and profile leave the snapshot as it was; grading
// results and the structure archive stay unchanged. Screenshots with ASSESSMENT_SHOTS=<dir>.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import puppeteer, { type Page } from 'puppeteer-core';
import { db } from '@/server/db';
import * as C from '@/core/competencies';
import { BASE, assertTarget, check, finish, get, signIn, status, submit } from './http-harness';

const BROWSERS = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'];
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const untouchable = async () => hash([await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }),
  await db.structureVersion.findMany({ orderBy: { id: 'asc' } }), await db.unitVersion.findMany({ orderBy: { id: 'asc' } }), await db.positionVersion.findMany({ orderBy: { id: 'asc' } })]);
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const PASSWORD = 'Rater#2026';

async function main() {
  await assertTarget();
  const g0 = await untouchable();
  const hrSys = { name: 'Check setup', companyId: 1 };

  // ── test data on the copy: people, a reporting line, accounts, profiles ─────────────────────────────────
  const pos = await db.position.findMany({ where: { companyId: 1, active: true, reportsToId: null, competencyProfiles: { none: {} } }, orderBy: { id: 'desc' }, take: 6 });
  const [P, M, Q, NOPROF, LONELY, VACANT] = pos;
  await db.position.update({ where: { id: P.id }, data: { reportsToId: M.id } });
  await db.position.update({ where: { id: Q.id }, data: { reportsToId: M.id } });
  await db.position.update({ where: { id: LONELY.id }, data: { reportsToId: VACANT.id } });
  const person = (no: string) => db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'Check', fullName: `${no} Check` } });
  const place = async (employeeId: number, p: { id: number; orgUnitId: number | null }, isPrimary = true) => db.employeeAssignment.create({ data: { companyId: 1, employeeId, positionId: p.id, orgUnitId: p.orgUnitId!, startDate: d('2025-01-01'), isPrimary } });
  const E = await person('CA-E'), MG = await person('CA-MGR'), N = await person('CA-NOPROF'), L = await person('CA-LONE'), H = await person('CA-HOLDER');
  await place(E.id, P); const extra = await place(E.id, Q, false); await place(MG.id, M); await place(N.id, NOPROF); await place(L.id, LONELY); await place(H.id, VACANT, false); // the manager position is held only as an additional assignment
  const hashPw = await bcrypt.hash(PASSWORD, 10);
  const account = (email: string, name: string, employeeId: number | null, active = true) => db.user.create({ data: { companyId: 1, email, name, role: 'VIEWER', passwordHash: hashPw, employeeId, active, locale: 'az' } });
  const mgrAcc = await account('ca.mgr@grading.local', 'CA Manager', MG.id);
  const empAcc = await account('ca.emp@grading.local', 'CA Employee', E.id);
  const otherAcc = await account('ca.other@grading.local', 'CA Other rater', null);
  await db.user.updateMany({ where: { email: { in: ['admin@grading.local', 'hr@grading.local', 'viewer@grading.local'] } }, data: { locale: 'en' } });
  const std = (await C.currentScaleVersion(db, (await db.competencyScale.findFirstOrThrow({ where: { companyId: 1, isSystem: true } })).id))!;
  const lv = (s: string) => std.levels.find((l) => l.score === s)!.id;
  const comp = (code: string) => C.saveCompetency(1, null, { nameAz: `${code} (az)`, nameEn: `${code} (en)`, descriptionAz: 'Davranış göstəriciləri', descriptionEn: 'Behaviours', categoryId: null, scaleId: std.scaleId, active: true }, hrSys);
  const [c1, c2] = [await comp('CA_LEAD'), await comp('CA_COMM')];
  const profile = async (p: { id: number }, lines: [number, string, string][], from: string) => {
    for (const [cid, s, w] of lines) { const plan = await C.planLinks(db, 1, null, cid, [p.id], lv(s), w); await C.applyLinks(1, null, cid, [p.id], lv(s), w, plan.stamp, hrSys); }
    const dr = await db.positionCompetencyProfile.findFirstOrThrow({ where: { positionId: p.id, status: 'DRAFT' } });
    await C.setDraftDate(1, null, dr.id, from, hrSys); await C.activateProfile(1, null, dr.id, hrSys);
  };
  await profile(P, [[c1.id, '3', '2'], [c2.id, '4', '1']], '2026-01-01');
  await profile(Q, [[c1.id, '2', '1']], '2026-01-01');
  await profile(LONELY, [[c2.id, '3', '1']], '2026-01-01');

  const hr = await signIn('hr@grading.local', 'HrUser#2026'), viewer = await signIn('viewer@grading.local', 'Viewer#2026');
  const mgr = await signIn('ca.mgr@grading.local', PASSWORD), emp = await signIn('ca.emp@grading.local', PASSWORD), other = await signIn('ca.other@grading.local', PASSWORD);
  check(!!hr && !!viewer && !!mgr && !!emp && !!other, 'sign-in: HR, viewer, the manager, the employee and another account');

  // ── G2.1: model and period on the screens ────────────────────────────────────────────────────────────────
  await submit('/competencies/models', ['name="code"', 'name="nameAz"'], { code: 'CA_MODEL', nameAz: 'Rəhbər qiymətləndirməsi', nameEn: 'Manager assessment' }, { cookie: hr });
  const model = await db.competencyModel.findFirst({ where: { code: 'CA_MODEL' }, include: { versions: true } });
  check(!!model && model.versions[0]?.status === 'DRAFT', 'HR creates an assessment model: version 1 as a draft');
  if (!model) return finish('assessment');
  const mUrl = `/competencies/models/${model.id}`;
  await submit(mUrl, ['data-model-weighted'], { weighted: 'on' }, { cookie: hr });
  await submit(mUrl, ['name="versionId"', '>Activate<'], {}, { cookie: hr });
  const mv = await db.competencyModelVersion.findFirstOrThrow({ where: { modelId: model.id } });
  check(mv.weighted && mv.status === 'ACTIVE', 'HR switches weighting on and activates the version');
  await submit('/competencies/periods', ['name="modelVersionId"', 'name="startDate"'], { name: 'CA 2026 H1', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: '', modelVersionId: String(mv.id) }, { cookie: hr });
  const period = await db.competencyPeriod.findFirstOrThrow({ where: { name: 'CA 2026 H1' } });
  check(period.referenceDate.toISOString().slice(0, 10) === '2026-06-30' && period.status === 'DRAFT', 'HR creates a period: the reference date defaults to the last day');
  const pUrl = `/competencies/periods/${period.id}`;
  await submit(pUrl, ['name="id"', '>Activate<'], {}, { cookie: viewer, htmlCookie: hr });
  check((await db.competencyPeriod.findUniqueOrThrow({ where: { id: period.id } })).status === 'DRAFT', 'viewer: a direct request activating the period is refused');
  await submit(pUrl, ['name="id"', '>Activate<'], {}, { cookie: hr });
  check((await db.competencyPeriod.findUniqueOrThrow({ where: { id: period.id } })).status === 'ACTIVE' && !!(await db.competencyModelVersion.findUniqueOrThrow({ where: { id: mv.id } })).lockedAt, 'HR activates the period: the model version is locked');
  check((await get(pUrl, hr)).includes('data-close-counts'), 'the active period shows the close summary (stage G3; closing is checked by check:closing)');

  // ── rights over HTTP ────────────────────────────────────────────────────────────────────────────────────
  const hrPages = ['/competencies/models', mUrl, '/competencies/periods', pUrl];
  check((await Promise.all(hrPages.map((p) => status(p, hr)))).every((s) => s === 200), 'HR: models and periods open');
  check((await Promise.all(hrPages.map((p) => fetch(BASE + p, { headers: { cookie: viewer }, redirect: 'manual' }).then((r) => r.status === 307 && /denied=1/.test(r.headers.get('location') ?? ''))))).every(Boolean), 'viewer / a manager without HR rights: model and period screens refused');
  check((await fetch(`${BASE}/api/competency/employees?periodId=${period.id}&q=`, { headers: { cookie: mgr } })).status === 403 && (await fetch(`${BASE}/api/competency/raters?q=`, { headers: { cookie: viewer } })).status === 403, 'APIs: the employee and rater lists are refused to non-HR users');
  const emps = await (await fetch(`${BASE}/api/competency/employees?periodId=${period.id}&q=CA-E&page=1`, { headers: { cookie: hr } })).json();
  check(emps.items.length === 1 && emps.items[0].assignments.length === 2 && emps.items[0].assignments[0].primary, 'employees API: server search; the assignments in force on the reference date, primary first');

  // ── G2.2 in the browser: participants ────────────────────────────────────────────────────────────────────
  const exe = BROWSERS.find((b) => fs.existsSync(b));
  if (!exe) { check(false, 'browser: no Edge or Chrome found'); return finish('assessment'); }
  const shots = process.env.ASSESSMENT_SHOTS;
  const browser = await puppeteer.launch({ executablePath: exe, headless: true, args: ['--no-first-run', '--disable-extensions'] });
  const login = async (email: string, pw: string) => {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.setViewport({ width: 1400, height: 900 });
    await page.goto(`${BASE}/login`, { waitUntil: 'networkidle0', timeout: 120000 });
    await page.type('#email', email); await page.type('#password', pw);
    await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('button[type="submit"]')]);
    return page;
  };
  const shot = async (page: Page, name: string) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }); } };
  try {
    await db.user.updateMany({ where: { email: 'hr@grading.local' }, data: { locale: 'az' } });
    const hp = await login('hr@grading.local', 'HrUser#2026');
    await hp.goto(`${BASE}${pUrl}`, { waitUntil: 'networkidle0' });
    const pick = async (no: string, keys: string[]) => {
      await hp.$eval('[data-participant-search]', (e) => { (e as HTMLInputElement).value = ''; });
      await hp.type('[data-participant-search]', no);
      await hp.waitForFunction((n) => [...document.querySelectorAll('[data-participant-option]')].some((r) => r.getAttribute('data-participant-option') === n) && document.querySelectorAll('[data-participant-option]').length === 1, { timeout: 20000 }, no);
      for (const k of keys) await hp.click(`[data-pick="${k}"]`);
    };
    await pick('CA-E', [`${E.id}:0`, `${E.id}:${extra.id}`]);
    await pick('CA-NOPROF', [`${N.id}:0`]);
    await pick('CA-LONE', [`${L.id}:0`]);
    await hp.click('[data-participants-check]');
    await hp.waitForSelector('[data-participants-plan]', { timeout: 20000 });
    const plan = await hp.$$eval('[data-participant-row]', (rows) => rows.map((r) => [r.getAttribute('data-participant-row'), r.querySelector('[data-rater-proposal]')?.getAttribute('data-rater-proposal') ?? null, [...r.querySelectorAll('[data-participant-warning]')].map((w) => w.getAttribute('data-participant-warning'))]));
    await shot(hp, 'assessment-participants-plan-az');
    check(JSON.stringify(plan) === JSON.stringify([['OK', 'ok', []], ['OK', 'ok', ['ADDITIONAL_ASSIGNMENT']], ['NO_PROFILE', null, []], ['OK', 'MANAGER_VACANT', []]]),
      `browser: the plan per employee — primary (manager proposed), additional (separate, warned), no profile (blocked), manager position held only additionally (rater blocked): ${JSON.stringify(plan)}`);
    await hp.click('[data-participants-confirm]');
    await hp.waitForFunction(() => !document.querySelector('[data-participants-plan]') && !!document.querySelector('[role="status"]'), { timeout: 20000 });
    const created = await db.competencyAssessment.findMany({ where: { periodId: period.id }, include: { items: { orderBy: { sortOrder: 'asc' } } }, orderBy: { id: 'asc' } });
    const main = created.find((a) => a.employeeId === E.id && a.isPrimary)!, add = created.find((a) => a.employeeId === E.id && !a.isPrimary)!, lone = created.find((a) => a.employeeId === L.id)!;
    check(created.length === 3 && main.pcode === P.pcode && main.items.map((i) => [i.code, i.requiredScore, i.weight]).join() === `${c1.code},3,2,${c2.code},4,1` && main.raterUserId === mgrAcc.id,
      'confirmed: 3 assessments; the primary one has the position’s profile (levels and weights) and the proposed manager as rater');
    check(add.positionId === Q.id && add.items.length === 1 && lone.raterUserId === null, 'the additional assignment is a separate assessment; the blocked rater stays empty for HR to choose');

    // ── G2.3: the manager fills in — partial save, incomplete submission refused, submission ──────────────
    const mp = await login('ca.mgr@grading.local', PASSWORD);
    await mp.goto(`${BASE}/my/assessments`, { waitUntil: 'networkidle0' });
    const listed = await mp.$$eval('[data-my-assessment]', (r) => r.map((x) => x.getAttribute('data-my-assessment')));
    check(listed.length === 2 && listed.every((x) => x === 'CA-E'), 'the manager sees only the two assessments assigned to them');
    await mp.goto(`${BASE}/my/assessments/${main.id}`, { waitUntil: 'networkidle0' });
    await mp.click(`input[name="level_${main.items[0].id}"][value="${lv('3')}"]`);
    await mp.click('[data-answers-save]');
    await mp.waitForFunction(() => /1/.test(document.querySelector('[role="status"]')?.textContent ?? ''), { timeout: 20000 });
    check((await db.competencyAnswer.count({ where: { assessmentId: main.id, current: true } })) === 1, 'browser: a partial answer is saved as a draft');
    await mp.click('[data-answers-submit]');
    await mp.waitForSelector('[role="alert"]', { timeout: 20000 });
    check((await db.competencyAssessment.findUniqueOrThrow({ where: { id: main.id } })).status === 'DRAFT', 'browser: submitting with an unanswered competency is refused (no 0 counted)');
    await shot(mp, 'assessment-form-incomplete-az');
    // a direct request by someone who is not the rater
    for (const [who, cookie] of [['HR', hr], ['the employee', emp], ['another account', other]] as const) {
      const fd = new FormData(); fd.set('assessmentId', String(main.id)); fd.append('item', String(main.items[1].id)); fd.set(`level_${main.items[1].id}`, String(lv('5')));
      const page = await (await fetch(`${BASE}/my/assessments/${main.id}`, { headers: { cookie } })).status;
      check(page === 404 || page === 307, `${who}: the rater form of someone else’s assessment does not open (${page})`);
    }
    await mp.click(`input[name="level_${main.items[1].id}"][value="${lv('4')}"]`);
    await mp.click('[data-answers-submit]');
    await mp.waitForFunction(() => !document.querySelector('[data-answer-form]'), { timeout: 20000 });
    let s = await db.competencyAssessment.findUniqueOrThrow({ where: { id: main.id } });
    check(s.status === 'SUBMITTED' && s.finalScore === '3.33' && s.weightedSum === '10' && s.weightSum === '3', `browser: submitted; weighted score (3×2 + 4×1) / 3 = ${s.finalScore}`);
    check(!(await get('/my/results', emp)).includes('data-my-score'), 'the employee does not see the result before it is published');

    // ── G2.4: HR returns, the manager resubmits, HR changes a rater, completes and publishes ───────────────
    const aUrl = `/competencies/assessments/${main.id}`;
    await submit(aUrl, ['value="return"'], { reason: 'Please check CA_COMM' }, { cookie: viewer, htmlCookie: hr });
    check((await db.competencyAssessment.findUniqueOrThrow({ where: { id: main.id } })).status === 'SUBMITTED', 'viewer: a direct return request is refused');
    await submit(aUrl, ['value="return"'], { reason: '' }, { cookie: hr });
    check((await db.competencyAssessment.findUniqueOrThrow({ where: { id: main.id } })).status === 'SUBMITTED', 'a return without a reason is refused');
    await submit(aUrl, ['value="return"'], { reason: 'Please check CA_COMM' }, { cookie: hr });
    check((await db.competencyAssessment.findUniqueOrThrow({ where: { id: main.id } })).status === 'RETURNED', 'HR returns the assessment with a reason');
    await mp.goto(`${BASE}/my/assessments/${main.id}`, { waitUntil: 'networkidle0' });
    const note = await mp.$eval('body', (b) => b.textContent ?? '');
    await mp.click(`input[name="level_${main.items[1].id}"][value="${lv('5')}"]`);
    await mp.click('[data-answers-submit]');
    await mp.waitForFunction(() => !document.querySelector('[data-answer-form]'), { timeout: 20000 });
    s = await db.competencyAssessment.findUniqueOrThrow({ where: { id: main.id } });
    check(note.includes('Please check CA_COMM') && s.status === 'SUBMITTED' && s.finalScore === '3.67', `the manager sees the reason, corrects and resubmits: (3×2 + 5×1) / 3 = ${s.finalScore}`);
    await submit(aUrl, ['value="complete"'], {}, { cookie: hr });
    await submit(aUrl, ['value="publish"'], {}, { cookie: hr });
    s = await db.competencyAssessment.findUniqueOrThrow({ where: { id: main.id } });
    check(s.status === 'PUBLISHED', 'HR completes the review and publishes');
    const mine = await get('/my/results', emp);
    check(mine.includes('data-my-score="3.67"') && !(await get('/my/results', other)).includes('data-my-score'), 'the employee sees their published result; another account sees none');
    check((await status('/competencies/periods', emp)) === 307, 'the employee has no access to HR results');

    // rater change on the additional assessment: a reason; the answers' fate explicitly
    await mp.goto(`${BASE}/my/assessments/${add.id}`, { waitUntil: 'networkidle0' });
    await mp.click(`input[name="level_${add.items[0].id}"][value="${lv('2')}"]`);
    await mp.click('[data-answers-save]');
    await mp.waitForSelector('[role="status"]', { timeout: 20000 });
    const addUrl = `/competencies/assessments/${add.id}`;
    await submit(addUrl, ['name="raterUserId"'], { raterUserId: String(empAcc.id), reason: 'test', answers: 'KEEP' }, { cookie: hr });
    check((await db.competencyAssessment.findUniqueOrThrow({ where: { id: add.id } })).raterUserId === mgrAcc.id, 'the employee’s own account is refused as rater');
    await submit(addUrl, ['name="raterUserId"'], { raterUserId: String(otherAcc.id), reason: 'Manager on leave', answers: 'KEEP' }, { cookie: hr });
    const kept = await db.competencyAnswer.findFirst({ where: { assessmentId: add.id, current: true } });
    check((await db.competencyAssessment.findUniqueOrThrow({ where: { id: add.id } })).raterUserId === otherAcc.id && kept?.authorUserId === mgrAcc.id, 'HR changes the rater with a reason; the kept answer keeps its author');
    check((await status(`/my/assessments/${add.id}`, mgr)) === 404, 'the former rater no longer opens it');
    // the blocked rater: HR chooses one
    await submit(`/competencies/assessments/${lone.id}`, ['name="raterUserId"'], { raterUserId: String(otherAcc.id), reason: 'No manager on the reference date' }, { cookie: hr });
    check((await db.competencyAssessment.findUniqueOrThrow({ where: { id: lone.id } })).raterUserId === otherAcc.id, 'HR chooses a rater where none was proposed, with a reason');
    const asleep = await account('ca.asleep@grading.local', 'CA Inactive', null, false);
    await submit(`/competencies/assessments/${lone.id}`, ['name="raterUserId"'], { raterUserId: String(asleep.id), reason: 'try' }, { cookie: hr });
    check((await db.competencyAssessment.findUniqueOrThrow({ where: { id: lone.id } })).raterUserId === otherAcc.id && !(await db.user.findUniqueOrThrow({ where: { id: asleep.id } })).active, 'an inactive account is refused as rater and stays inactive (licence limits are not bypassed)');

    // ── the snapshot after later changes; the profile update of an open assessment ─────────────────────────
    await db.position.update({ where: { id: P.id }, data: { pcode: `${P.pcode}-X`, titleDetail: 'Renamed later' } });
    const hrView = await get(aUrl, hr);
    check(hrView.includes(`data-context-pcode="${P.pcode}"`) && hrView.includes('data-context-changed') && (await db.competencyAssessment.findUniqueOrThrow({ where: { id: main.id } })).pcode === P.pcode, 'PCODE and title changed later: the assessment shows what it was created with');
    await db.position.update({ where: { id: P.id }, data: { pcode: P.pcode, titleDetail: P.titleDetail } });
    const nd = await C.createProfileDraft(1, null, Q.id, hrSys);
    const tp = await C.planLinks(db, 1, null, c2.id, [Q.id], lv('4'), '1');
    await C.applyLinks(1, null, c2.id, [Q.id], lv('4'), '1', tp.stamp, hrSys, { onlyDraft: true });
    await C.setDraftDate(1, null, nd.id, '2026-03-01', hrSys); await C.activateProfile(1, null, nd.id, hrSys);
    const upd = await get(addUrl, hr);
    check(upd.includes('data-profile-update="update"') && (await db.competencyAssessment.findUniqueOrThrow({ where: { id: add.id } })).profileId === add.profileId, 'a new profile in force on the reference date is shown with its differences, nothing applied silently');
    await submit(addUrl, ['name="stamp"'], {}, { cookie: hr });
    const after = await db.competencyAssessment.findUniqueOrThrow({ where: { id: add.id }, include: { items: { where: { supersededAt: null } } } });
    check(after.profileId !== add.profileId && after.items.length === 2, 'HR applies the profile update after seeing the differences');
    await hp.goto(`${BASE}${aUrl}`, { waitUntil: 'networkidle0' }); await shot(hp, 'assessment-hr-published-az');
    for (const w of [820, 390]) {
      await mp.setViewport({ width: w, height: 900 });
      await mp.goto(`${BASE}/my/assessments/${add.id}`, { waitUntil: 'networkidle0' });
      const over = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      check(over <= 0, `the rater form at ${w} px does not scroll sideways (${over} px)`);
      await shot(mp, `assessment-form-az-${w}`);
    }
  } finally { await browser.close(); }

  // the copy goes on to the next checks: languages reset; the test accounts deactivated so they hold no licence seat
  await db.user.updateMany({ where: { email: { startsWith: 'ca.' } }, data: { active: false } });
  await db.user.updateMany({ where: { email: { in: ['admin@grading.local', 'hr@grading.local', 'viewer@grading.local'] } }, data: { locale: 'en' } });
  check((await untouchable()) === g0, 'grading results, period snapshots and the structure archive unchanged');
  await finish('assessment');
}

main().catch((e) => { console.error(e); process.exit(1); });
