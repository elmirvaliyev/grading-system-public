// Competency assessment, stage G2 (docs/12) on an isolated test database, part by part:
//  G2.1 versioned models and periods (reference date, rules fixed once a period is active);
//  G2.2 participants found by the server on the reference date (primary/additional assignment, abolished position,
//       missing profile, mixed scales), the manager proposal and its blocks, the snapshot that later changes leave alone;
//  G2.3 partial save, incomplete submission refused, weighted and equal averages in exact decimals, 2-decimal rounding;
//  G2.4 HR review, return with a reason, resubmission, publication, rater change with the answers' fate, profile update
//       of an open assessment — and grading results and the structure archive untouched.

import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let C: typeof import('@/core/competencies');
let LEAD = '', TEAM = ''; // the codes the server issued to the two competencies (SR…)
let P: typeof import('@/core/competency-periods');
let A: typeof import('@/core/competency-assessments');
let S: typeof import('@/core/competency-score');

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const untouchable = async () => hash([
  await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }), await db.evaluationPeriod.findMany({ orderBy: { id: 'asc' } }),
  await db.structureVersion.findMany({ orderBy: { id: 'asc' } }), await db.unitVersion.findMany({ orderBy: { id: 'asc' } }), await db.positionVersion.findMany({ orderBy: { id: 'asc' } }), await db.assignmentVersion.findMany({ orderBy: { id: 'asc' } }),
]);

describe('competency assessment (isolated test database)', () => {
  let g0: string;
  let hr: { id: number; name: string; companyId: number };
  let mgrUser: { id: number; name: string; companyId: number };
  let pos: { id: number; pcode: string }[];
  let emp: Record<string, { id: number }>;
  let levels: { id: number; score: string }[];
  let model: { id: number }, mv1: { id: number };
  let period: { id: number };
  let assessmentId: number;
  const lv = (score: string) => levels.find((l) => l.score === score)!.id;
  const person = (no: string) => db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'G2', fullName: `G2 ${no}` } });
  const place = (employeeId: number, p: { id: number }, start: string, isPrimary = true, endDate: Date | null = null) =>
    db.position.findUniqueOrThrow({ where: { id: p.id } }).then((x) => db.employeeAssignment.create({ data: { companyId: 1, employeeId, positionId: p.id, orgUnitId: x.orgUnitId!, startDate: d(start), isPrimary, endDate, status: endDate ? 'ENDED' : 'ACTIVE' } }));

  beforeAll(async () => {
    testDb = await useTestDatabase('competency_assessment');
    db = (await import('@/server/db')).db;
    C = await import('@/core/competencies');
    P = await import('@/core/competency-periods');
    A = await import('@/core/competency-assessments');
    S = await import('@/core/competency-score');
    g0 = await untouchable();
    const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@grading.local' } });
    hr = { id: admin.id, name: admin.name, companyId: 1 };
    pos = await db.position.findMany({ where: { companyId: 1, active: true, reportsToId: null }, orderBy: { id: 'asc' }, take: 6, select: { id: true, pcode: true } });
    // the employee's position (0) reports to the manager's (1); 2 is a second position without a profile; 3 an additional one with a profile
    await db.position.update({ where: { id: pos[0].id }, data: { reportsToId: pos[1].id } });
    await db.position.update({ where: { id: pos[3].id }, data: { reportsToId: pos[1].id } });
    const std = (await C.currentScaleVersion(db, (await db.competencyScale.findFirstOrThrow({ where: { companyId: 1, isSystem: true } })).id))!;
    levels = std.levels;
    const comp = async (code: string) => C.saveCompetency(1, null, { nameAz: `${code} az`, nameEn: `${code} en`, descriptionAz: 'izah', descriptionEn: 'text', categoryId: null, scaleId: std.scaleId, active: true }, hr);
    const [c1, c2] = [await comp('LEAD'), await comp('TEAM')];
    [LEAD, TEAM] = [c1.code, c2.code];
    const profile = async (p: { id: number }, lines: [number, string, string | null][], from: string) => {
      for (const [cid, score, weight] of lines) { const plan = await C.planLinks(db, 1, null, cid, [p.id], lv(score), weight); await C.applyLinks(1, null, cid, [p.id], lv(score), weight, plan.stamp, hr); }
      const draft = await db.positionCompetencyProfile.findFirstOrThrow({ where: { positionId: p.id, status: 'DRAFT' } });
      await C.setDraftDate(1, null, draft.id, from, hr);
      await C.activateProfile(1, null, draft.id, hr);
    };
    await profile(pos[0], [[c1.id, '3', '2'], [c2.id, '4', '1']], '2026-01-01');
    await profile(pos[3], [[c1.id, '2', '1']], '2026-01-01');
    emp = { e: await person('E'), mgr: await person('MGR'), lone: await person('LONE') };
    await place(emp.e.id, pos[0], '2025-01-01');
    await place(emp.mgr.id, pos[1], '2025-01-01');
    mgrUser = await db.user.create({ data: { companyId: 1, email: 'mgr.g2@test.local', name: 'Manager G2', role: 'VIEWER', passwordHash: 'x', employeeId: emp.mgr.id } }).then((u) => ({ id: u.id, name: u.name, companyId: 1 }));
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  // ── G2.1 ─────────────────────────────────────────────────────────────────────────────────────────────────
  it('G2.1 model: versioned rules; only the manager assessment runs; a period needs an active version', async () => {
    model = await P.createModel(1, { code: 'mgr', nameAz: 'Rəhbər qiymətləndirməsi', nameEn: 'Manager assessment', descriptionAz: null, descriptionEn: null }, hr);
    mv1 = await db.competencyModelVersion.findFirstOrThrow({ where: { modelId: model.id } });
    expect(await db.competencyModelVersion.findUniqueOrThrow({ where: { id: mv1.id } })).toMatchObject({ status: 'DRAFT', weighted: false, requireAllAnswers: true, commentRequired: false, raters: '["MANAGER"]' });
    await expect(P.createPeriod(1, { name: 'H1', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: null, modelVersionId: mv1.id }, hr)).rejects.toThrow('active model version');
    await P.saveModelRules(1, mv1.id, { weighted: true, commentRequired: false }, hr);
    await db.competencyModelVersion.update({ where: { id: mv1.id }, data: { raters: '["MANAGER","SELF"]' } });
    await expect(P.activateModelVersion(1, mv1.id, hr)).rejects.toThrow('Only the manager assessment');
    await db.competencyModelVersion.update({ where: { id: mv1.id }, data: { raters: '["MANAGER"]' } });
    await P.activateModelVersion(1, mv1.id, hr);
  });

  it('G2.1 period: reference date = the last day by default, inside the period; fixed with the model once active', async () => {
    await expect(P.createPeriod(1, { name: 'x', startDate: '2026-07-01', endDate: '2026-06-30', referenceDate: null, modelVersionId: mv1.id }, hr)).rejects.toThrow('ends before');
    await expect(P.createPeriod(1, { name: 'x', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: '2026-07-15', modelVersionId: mv1.id }, hr)).rejects.toThrow('inside the period');
    period = await P.createPeriod(1, { name: '2026 H1', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: null, modelVersionId: mv1.id }, hr);
    expect(P.dayOf((await db.competencyPeriod.findUniqueOrThrow({ where: { id: period.id } })).referenceDate)).toBe('2026-06-30');
    await P.updatePeriod(1, period.id, { name: '2026 H1', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: '2026-05-31', modelVersionId: mv1.id }, hr); // HR may change it while draft
    await P.updatePeriod(1, period.id, { name: '2026 H1', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: null, modelVersionId: mv1.id }, hr);
    await expect(A.planParticipants(db, 1, null, period.id, [{ employeeId: emp.e.id, assignmentId: null }])).rejects.toThrow('active period only');
    await P.activatePeriod(1, period.id, hr);
    expect((await db.competencyModelVersion.findUniqueOrThrow({ where: { id: mv1.id } })).lockedAt).not.toBeNull();
    await expect(P.updatePeriod(1, period.id, { name: '2026 H1', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: '2026-05-31', modelVersionId: mv1.id }, hr)).rejects.toThrow('keeps its model version');
    await expect(db.competencyPeriod.update({ where: { id: period.id }, data: { referenceDate: d('2026-05-31') } })).rejects.toThrow('keeps its model version, dates and reference date');
    await expect(P.saveModelRules(1, mv1.id, { weighted: false, commentRequired: false }, hr)).rejects.toThrow('rules do not change');
    await expect(db.competencyModelVersion.update({ where: { id: mv1.id }, data: { weighted: false } })).rejects.toThrow('keeps its rules');
    await expect(db.competencyPeriod.update({ where: { id: period.id }, data: { status: 'CLOSED' } })).rejects.toThrow('closed with who, when'); // G3: only through the close (tests/competency-close.test.ts)
    await P.updatePeriod(1, period.id, { name: '2026 — first half', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: null, modelVersionId: mv1.id }, hr); // the name may change
  });

  // ── G2.2 ─────────────────────────────────────────────────────────────────────────────────────────────────
  it('G2.2 participants: the server finds assignment → position → profile on the reference date; blocks and warnings', async () => {
    const extra = await place(emp.e.id, pos[3], '2026-01-01', false);
    const nowhere = await place(emp.lone.id, pos[2], '2026-01-01');
    const plan = await A.planParticipants(db, 1, null, period.id, [
      { employeeId: emp.e.id, assignmentId: null }, { employeeId: emp.e.id, assignmentId: extra.id }, { employeeId: emp.lone.id, assignmentId: null },
      { employeeId: (await person('NOJOB')).id, assignmentId: null }, { employeeId: emp.e.id, assignmentId: nowhere.id }, { employeeId: 999999, assignmentId: null },
    ]);
    const [primary, additional, noProfile, noJob, foreignAssignment, missing] = plan.rows;
    expect([primary.block, primary.pcode, primary.profileNo, primary.competencies, primary.isPrimary]).toEqual([null, pos[0].pcode, 1, 2, true]);
    expect(primary.rater).toMatchObject({ ok: true, userId: mgrUser.id });
    expect([additional.block, additional.isPrimary, additional.warnings]).toEqual([null, false, ['ADDITIONAL_ASSIGNMENT']]);
    expect(noProfile.block).toBe('NO_PROFILE');
    expect(noJob.block).toBe('NO_ASSIGNMENT');
    expect(foreignAssignment.block).toBe('ASSIGNMENT_NOT_IN_FORCE'); // another employee's assignment id is not trusted
    expect(missing.block).toBe('NOT_FOUND');
    expect(plan.ok).toBe(2);
    expect(await db.competencyAssessment.count()).toBe(0); // a plan writes nothing
  });

  it('G2.2 manager proposal: reportsTo + the holder on the reference date; vacant, several, no account, inactive account', async () => {
    const on = d('2026-06-30');
    expect((await A.proposeRater(db, 1, pos[2].id, emp.lone.id, on))).toEqual({ ok: false, block: 'NO_REPORTS_TO' });
    await db.position.update({ where: { id: pos[2].id }, data: { reportsToId: pos[4].id } });
    expect((await A.proposeRater(db, 1, pos[2].id, emp.lone.id, on))).toMatchObject({ ok: false, block: 'MANAGER_VACANT' });
    const m1 = await person('M1'), m2 = await person('M2');
    await place(m1.id, pos[4], '2025-01-01');
    expect((await A.proposeRater(db, 1, pos[2].id, emp.lone.id, on))).toMatchObject({ ok: false, block: 'MANAGER_NO_ACCOUNT' });
    const u = await db.user.create({ data: { companyId: 1, email: 'm1.g2@test.local', name: 'M1 account', role: 'VIEWER', passwordHash: 'x', employeeId: m1.id, active: false } });
    expect((await A.proposeRater(db, 1, pos[2].id, emp.lone.id, on))).toMatchObject({ ok: false, block: 'MANAGER_ACCOUNT_INACTIVE' }); // never activated here
    expect((await db.user.findUniqueOrThrow({ where: { id: u.id } })).active).toBe(false);
    const m3 = await person('M3');
    await place(m3.id, pos[4], '2025-01-01', false); // an additional holder is no candidate
    expect((await A.proposeRater(db, 1, pos[2].id, emp.lone.id, on))).toMatchObject({ ok: false, block: 'MANAGER_ACCOUNT_INACTIVE' });
    await place(m2.id, pos[4], '2025-01-01'); // a second primary holder: no first-of-many choice
    expect((await A.proposeRater(db, 1, pos[2].id, emp.lone.id, on))).toMatchObject({ ok: false, block: 'MANY_MANAGERS' });
    // an assignment that ended before the reference date does not count
    expect((await A.proposeRater(db, 1, pos[0].id, emp.e.id, d('2024-06-30')))).toMatchObject({ ok: false, block: 'MANAGER_VACANT' });
  });

  it('G2.2 confirm: the plan the user saw; one assessment per period/employee/assignment; the snapshot', async () => {
    const picks = [{ employeeId: emp.e.id, assignmentId: null }];
    const plan = await A.planParticipants(db, 1, null, period.id, picks);
    await expect(A.confirmParticipants(1, null, period.id, picks, 'stale', hr)).rejects.toThrow('changed since the check');
    const [id] = await A.confirmParticipants(1, null, period.id, picks, plan.stamp, hr);
    assessmentId = id;
    const a = await db.competencyAssessment.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { sortOrder: 'asc' } }, raters: true, events: true } });
    expect([a.status, a.pcode, a.isPrimary, P.dayOf(a.referenceDate), a.weighted, a.raterUserId, a.modelVersionId]).toEqual(['DRAFT', pos[0].pcode, true, '2026-06-30', true, mgrUser.id, mv1.id]);
    expect(a.items.map((i) => [i.code, i.requiredScore, i.weight, i.nameAz])).toEqual([[LEAD, '3', '2', 'LEAD az'], [TEAM, '4', '1', 'TEAM az']]);
    expect(JSON.parse(a.scaleLevels).map((l: { score: string }) => l.score)).toEqual(['1', '2', '3', '4', '5']);
    expect(a.raters.map((r) => [r.basis, r.userId])).toEqual([['REPORTS_TO', mgrUser.id]]);
    expect(a.events.map((e) => e.toStatus)).toEqual(['DRAFT']);
    expect((await A.planParticipants(db, 1, null, period.id, picks)).rows[0].block).toBe('ALREADY_IN_PERIOD');
    const { id: _id, createdAt: _c, updatedAt: _u, items: _i, raters: _r, events: _e, raterUserId: _ru, ...copy } = a;
    await expect(db.competencyAssessment.create({ data: { ...copy, status: 'DRAFT' } })).rejects.toThrow(/one_live|Unique constraint/);
  });

  it('G2.2 an abolished position is not used; one in force on the reference date and abolished later is', async () => {
    const x = await person('ABOL'), y = await person('LATER');
    const gone = pos[5];
    await place(x.id, gone, '2025-01-01');
    await db.position.update({ where: { id: gone.id }, data: { active: false, validTo: d('2026-03-31') } });
    expect((await A.planParticipants(db, 1, null, period.id, [{ employeeId: x.id, assignmentId: null }])).rows[0].block).toBe('POSITION_NOT_IN_FORCE');
    await db.position.update({ where: { id: gone.id }, data: { validTo: d('2026-12-31') } });
    const r = (await A.planParticipants(db, 1, null, period.id, [{ employeeId: x.id, assignmentId: null }])).rows[0];
    expect(r.block).toBe('NO_PROFILE'); // not refused for being inactive now: it was in force that day (it has no profile)
    expect(r.warnings).toContain('POSITION_INACTIVE_NOW');
    await db.position.update({ where: { id: gone.id }, data: { active: true, validTo: null } });
    void y;
  });

  it('G2.2 the snapshot stays when the position, PCODE, profile, competency and assignment change later', async () => {
    const before = await db.competencyAssessment.findUniqueOrThrow({ where: { id: assessmentId }, include: { items: true } });
    await db.position.update({ where: { id: pos[0].id }, data: { title: 'Renamed later', titleDetail: 'Renamed later', pcode: `${pos[0].pcode}-NEW` } });
    const lead = await db.competency.findFirstOrThrow({ where: { code: LEAD } });
    await C.saveCompetency(1, lead.id, { nameAz: 'Yeni ad', nameEn: 'New name', descriptionAz: null, descriptionEn: null, categoryId: null, scaleId: lead.scaleId, active: true }, hr);
    await db.employeeAssignment.updateMany({ where: { employeeId: emp.e.id, positionId: pos[0].id }, data: { endDate: d('2026-12-31') } });
    const after = await db.competencyAssessment.findUniqueOrThrow({ where: { id: assessmentId }, include: { items: true } });
    expect(hash([after.pcode, after.positionTitle, after.structurePath, after.items.map((i) => [i.nameAz, i.descriptionAz, i.requiredScore, i.weight])]))
      .toBe(hash([before.pcode, before.positionTitle, before.structurePath, before.items.map((i) => [i.nameAz, i.descriptionAz, i.requiredScore, i.weight])]));
    await expect(db.competencyAssessment.update({ where: { id: assessmentId }, data: { pcode: 'X' } })).rejects.toThrow('context of a competency assessment');
    await expect(db.competencyAssessmentItem.update({ where: { id: after.items[0].id }, data: { requiredScore: '5' } })).rejects.toThrow('does not change');
    await db.position.update({ where: { id: pos[0].id }, data: { pcode: pos[0].pcode } });
  });

  // ── G2.3 ─────────────────────────────────────────────────────────────────────────────────────────────────
  it('G2.3 exact score: weighted and equal averages, rounding half away from zero to 2 decimals; no answer is never 0', () => {
    expect(S.finalScore([{ score: '3', weight: '2' }, { score: '4', weight: '1' }])).toEqual({ complete: true, weightedSum: '10', weightSum: '3', finalScore: '3.33' });
    expect(S.finalScore([{ score: '3', weight: '1' }, { score: '4', weight: '1' }])).toMatchObject({ finalScore: '3.50' });
    expect(S.finalScore([{ score: '4', weight: '1' }, { score: '5', weight: '2' }])).toMatchObject({ weightedSum: '14', finalScore: '4.67' });
    expect(S.finalScore([{ score: '0.1', weight: '0.2' }, { score: '0.2', weight: '0.1' }])).toMatchObject({ weightedSum: '0.04', weightSum: '0.3', finalScore: '0.13' }); // 0.1333…, no float drift
    expect(S.divideRounded('2.005', '1')).toBe('2.01');
    expect(S.divideRounded('1', '8')).toBe('0.13');
    expect(S.divideRounded('-1', '3')).toBe('-0.33');
    expect(S.divideRounded('-1', '8')).toBe('-0.13');
    expect(S.finalScore([{ score: '5', weight: '1' }, { score: null, weight: '1' }])).toEqual({ complete: false, missing: 1 });
  });

  it('G2.3 the rater: only their own assessment; partial save; incomplete submission refused; then submitted with the score', async () => {
    const a = await db.competencyAssessment.findUniqueOrThrow({ where: { id: assessmentId }, include: { items: { orderBy: { sortOrder: 'asc' } } } });
    const [lead, team] = a.items;
    await expect(A.saveAnswers(1, assessmentId, [{ itemId: lead.id, levelId: lv('3'), comment: null }], null, hr)).rejects.toThrow('not assigned to you');
    expect(await A.saveAnswers(1, assessmentId, [{ itemId: lead.id, levelId: lv('3'), comment: 'good' }], null, mgrUser)).toEqual({ answered: 1, total: 2 });
    await expect(A.submitAssessment(1, assessmentId, mgrUser)).rejects.toThrow('One competency has no answer');
    const otherScale = await db.competencyScaleLevel.create({ data: { companyId: 1, scaleVersionId: (await C.createScale(1, { code: 'other', nameAz: 'x', nameEn: 'x', descriptionAz: null, descriptionEn: null, standardLevels: false }, hr).then((s) => db.competencyScaleVersion.findFirstOrThrow({ where: { scaleId: s.id } }))).id, score: '3', nameAz: 'x', nameEn: 'x' } });
    await expect(A.saveAnswers(1, assessmentId, [{ itemId: team.id, levelId: otherScale.id, comment: null }], null, mgrUser)).rejects.toThrow('level of the assessment’s scale');
    await expect(db.competencyAnswer.create({ data: { companyId: 1, assessmentId, itemId: team.id, levelId: otherScale.id, score: '3', authorUserId: mgrUser.id, authorName: 'x' } })).rejects.toThrow('scale version of its assessment');
    // clearing an answer removes it (never a 0)
    await A.saveAnswers(1, assessmentId, [{ itemId: lead.id, levelId: null, comment: null }], null, mgrUser);
    expect(await db.competencyAnswer.count({ where: { assessmentId, current: true } })).toBe(0);
    await A.saveAnswers(1, assessmentId, [{ itemId: lead.id, levelId: lv('3'), comment: null }, { itemId: team.id, levelId: lv('4'), comment: null }], 'Overall fine', mgrUser);
    await A.submitAssessment(1, assessmentId, mgrUser);
    const s = await db.competencyAssessment.findUniqueOrThrow({ where: { id: assessmentId } });
    expect([s.status, s.weightedSum, s.weightSum, s.finalScore]).toEqual(['SUBMITTED', '10', '3', '3.33']);
    await expect(A.saveAnswers(1, assessmentId, [{ itemId: lead.id, levelId: lv('5'), comment: null }], null, mgrUser)).rejects.toThrow('was submitted');
    const ans = await db.competencyAnswer.findFirstOrThrow({ where: { assessmentId, itemId: lead.id, current: true } });
    await expect(db.competencyAnswer.update({ where: { id: ans.id }, data: { score: '5' } })).rejects.toThrow('returned for correction');
    await expect(db.competencyAssessment.update({ where: { id: assessmentId }, data: { finalScore: '5.00' } })).rejects.toThrow('only when it is submitted');
  });

  // ── G2.4 ─────────────────────────────────────────────────────────────────────────────────────────────────
  it('G2.4 HR: return needs a reason; the rater corrects and resubmits; complete; publish; published never changes', async () => {
    await expect(A.moveAssessment(1, null, assessmentId, 'publish', null, hr)).rejects.toThrow('not possible');
    await expect(A.moveAssessment(1, null, assessmentId, 'return', ' ', hr)).rejects.toThrow('reason');
    await A.moveAssessment(1, null, assessmentId, 'return', 'Check TEAM again', hr);
    const lead = await db.competencyAssessmentItem.findFirstOrThrow({ where: { assessmentId, code: LEAD } });
    await A.saveAnswers(1, assessmentId, [{ itemId: lead.id, levelId: lv('5'), comment: null }], undefined, mgrUser);
    await A.submitAssessment(1, assessmentId, mgrUser);
    expect((await db.competencyAssessment.findUniqueOrThrow({ where: { id: assessmentId } })).finalScore).toBe('4.67'); // (5×2 + 4×1) / 3
    await A.moveAssessment(1, null, assessmentId, 'complete', null, hr);
    await A.moveAssessment(1, null, assessmentId, 'publish', null, hr);
    const p = await db.competencyAssessment.findUniqueOrThrow({ where: { id: assessmentId }, include: { events: { orderBy: { id: 'asc' } } } });
    expect(p.events.map((e) => e.toStatus)).toEqual(['DRAFT', 'SUBMITTED', 'RETURNED', 'SUBMITTED', 'COMPLETED', 'PUBLISHED']);
    expect(p.events.find((e) => e.toStatus === 'RETURNED')?.reason).toBe('Check TEAM again');
    await expect(db.competencyAssessment.update({ where: { id: assessmentId }, data: { overallComment: 'x' } })).rejects.toThrow('published');
    await expect(db.competencyAssessmentEvent.deleteMany({ where: { assessmentId } })).rejects.toThrow('stays');
    expect(await db.auditLog.count({ where: { entity: 'Competency assessment', entityId: String(assessmentId) } })).toBeGreaterThanOrEqual(8);
  });

  it('G2.4 rater change: a reason; an active account of the company, not the employee; the answers kept or cleared explicitly', async () => {
    const extra = await db.employeeAssignment.findFirstOrThrow({ where: { employeeId: emp.e.id, isPrimary: false } });
    const picks = [{ employeeId: emp.e.id, assignmentId: extra.id }];
    const [id] = await A.confirmParticipants(1, null, period.id, picks, (await A.planParticipants(db, 1, null, period.id, picks)).stamp, hr);
    const item = await db.competencyAssessmentItem.findFirstOrThrow({ where: { assessmentId: id } });
    await A.saveAnswers(1, id, [{ itemId: item.id, levelId: lv('2'), comment: 'first rater' }], null, mgrUser);
    const self = await db.user.create({ data: { companyId: 1, email: 'e.g2@test.local', name: 'E account', role: 'VIEWER', passwordHash: 'x', employeeId: emp.e.id } });
    const other = await db.user.create({ data: { companyId: 1, email: 'other.g2@test.local', name: 'Other rater', role: 'VIEWER', passwordHash: 'x' } });
    const asleep = await db.user.create({ data: { companyId: 1, email: 'asleep.g2@test.local', name: 'Inactive rater', role: 'VIEWER', passwordHash: 'x', active: false } });
    await expect(A.assignRater(1, null, id, { userId: other.id, reason: '', answers: 'KEEP' }, hr)).rejects.toThrow('reason');
    await expect(A.assignRater(1, null, id, { userId: self.id, reason: 'r', answers: 'KEEP' }, hr)).rejects.toThrow('own assessment');
    await expect(A.assignRater(1, null, id, { userId: asleep.id, reason: 'r', answers: 'KEEP' }, hr)).rejects.toThrow('inactive');
    await expect(A.assignRater(1, null, id, { userId: other.id, reason: 'r', answers: null }, hr)).rejects.toThrow('kept or cleared');
    await A.assignRater(1, null, id, { userId: other.id, reason: 'Manager on leave', answers: 'KEEP' }, hr);
    let cur = await db.competencyAnswer.findFirstOrThrow({ where: { itemId: item.id, current: true } });
    expect([cur.authorUserId, cur.comment]).toEqual([mgrUser.id, 'first rater']); // kept with its author
    await expect(A.saveAnswers(1, id, [{ itemId: item.id, levelId: lv('3'), comment: null }], null, mgrUser)).rejects.toThrow('not assigned to you');
    await A.saveAnswers(1, id, [{ itemId: item.id, levelId: lv('3'), comment: null }], null, other);
    cur = await db.competencyAnswer.findFirstOrThrow({ where: { itemId: item.id, current: true } });
    expect(cur.authorUserId).toBe(other.id);
    expect(await db.competencyAnswer.count({ where: { itemId: item.id, current: false, authorUserId: mgrUser.id } })).toBe(1); // the earlier author stays in the history
    await A.assignRater(1, null, id, { userId: mgrUser.id, reason: 'Back from leave', answers: 'CLEAR' }, hr);
    expect(await db.competencyAnswer.count({ where: { assessmentId: id, current: true } })).toBe(0);
    const hist = await db.competencyRaterAssignment.findMany({ where: { assessmentId: id }, orderBy: { id: 'asc' } });
    expect(hist.map((h) => [h.basis, h.userId, h.answersDecision, !!h.endedAt])).toEqual([['REPORTS_TO', mgrUser.id, 'KEPT', true], ['HR_CHOICE', other.id, 'CLEARED', true], ['HR_CHOICE', mgrUser.id, null, false]]);
  });

  it('G2.4 profile update of an open assessment: differences first, answers carried with their authors; not after submission', async () => {
    const extra = await db.employeeAssignment.findFirstOrThrow({ where: { employeeId: emp.e.id, isPrimary: false } });
    const a0 = await db.competencyAssessment.findFirstOrThrow({ where: { assignmentId: extra.id, status: 'DRAFT' }, include: { items: true } });
    await A.saveAnswers(1, a0.id, [{ itemId: a0.items[0].id, levelId: lv('2'), comment: null }], null, mgrUser);
    const team = await db.competency.findFirstOrThrow({ where: { code: TEAM } });
    const draft = await C.createProfileDraft(1, null, pos[3].id, hr);
    const tp = await C.planLinks(db, 1, null, team.id, [pos[3].id], lv('5'), '1');
    await C.applyLinks(1, null, team.id, [pos[3].id], lv('5'), '1', tp.stamp, hr, { onlyDraft: true });
    await C.setDraftDate(1, null, draft.id, '2026-03-01', hr); // in force on the reference date
    await C.activateProfile(1, null, draft.id, hr);
    const a = await A.hrAssessment(db, 1, null, a0.id);
    const plan = await A.planProfileUpdate(db, a);
    expect(plan.state).toBe('UPDATE');
    if (plan.state !== 'UPDATE') return;
    expect(plan.rows.map((r) => [r.code, r.kind, r.answer])).toEqual([[LEAD, 'SAME', 'CARRIED'], [TEAM, 'ADDED', null]]);
    expect((await db.competencyAssessment.findUniqueOrThrow({ where: { id: a0.id } })).profileId).toBe(a0.profileId); // nothing silent
    await expect(A.applyProfileUpdate(1, null, a0.id, 'stale', hr)).rejects.toThrow('changed since the check');
    await A.applyProfileUpdate(1, null, a0.id, plan.stamp, hr);
    const b = await A.hrAssessment(db, 1, null, a0.id);
    expect(b.items.map((i) => [i.code, i.answers[0]?.authorUserId ?? null])).toEqual([[LEAD, mgrUser.id], [TEAM, null]]);
    expect(await db.competencyAssessmentItem.count({ where: { assessmentId: a0.id, supersededAt: { not: null } } })).toBe(1);
    // once submitted, a profile change needs a return for correction first
    await A.saveAnswers(1, a0.id, [{ itemId: b.items[1].id, levelId: lv('4'), comment: null }], null, mgrUser);
    await A.submitAssessment(1, a0.id, mgrUser);
    expect((await db.competencyAssessment.findUniqueOrThrow({ where: { id: a0.id } })).finalScore).toBe('3.00'); // equal effective weights 1/1 of the profile: (2 + 4) / 2
    await expect(A.applyProfileUpdate(1, null, a0.id, plan.stamp, hr)).rejects.toThrow('returned for correction');
  });

  it('another company and the structure scope: not found', async () => {
    const scope = { unitIds: new Set<number>([-1]), grants: [] };
    await expect(A.hrAssessment(db, 1, scope, assessmentId)).rejects.toThrow('not found');
    await expect(A.hrAssessment(db, 2, null, assessmentId)).rejects.toThrow('not found');
    expect((await A.planParticipants(db, 1, scope, period.id, [{ employeeId: emp.e.id, assignmentId: null }])).rows[0].block).toBe('NOT_FOUND');
  });

  it('grading results, periods, snapshots and the structure archive are unchanged', async () => {
    expect(await untouchable()).toBe(g0);
  });
});
