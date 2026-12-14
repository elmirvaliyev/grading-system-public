// Competency periods, stage G3.2–G3.3 (docs/12 §7.3, §7.5) on an isolated test database: the archive reads closed and
// archived periods only, within company and scope; the comparison matches by employee, assessed position, assignment
// kind and competency ids; a changed position is a row of its own, never a continuation; a score difference only on
// the same scale version, weighting, competencies and weights; each reason on its own (pure step comparison).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let C: typeof import('@/core/competencies');
let P: typeof import('@/core/competency-periods');
let A: typeof import('@/core/competency-assessments');
let K: typeof import('@/core/competency-close');
let R: typeof import('@/core/competency-archive');
let X: typeof import('@/core/competency-compare');

const d = (s: string) => new Date(`${s}T00:00:00Z`);

describe('competency archive and comparison (isolated test database)', () => {
  let hr: { id: number; name: string; companyId: number };
  let mgr: { id: number; name: string; companyId: number };
  let levels: { id: number; score: string }[];
  let mv: { id: number };
  let pos: { id: number; pcode: string; orgUnitId: number | null; unit1Id: number | null; unit2Id: number | null; unit3Id: number | null }[];
  let e1: { id: number }, e2: { id: number };
  let lead: { id: number; code: string }, team: { id: number; code: string };
  const periods: Record<string, number> = {};
  const lv = (score: string) => levels.find((l) => l.score === score)!.id;

  async function profile(p: { id: number }, lines: [number, string][], from: string) {
    const existing = await db.positionCompetencyProfile.findFirst({ where: { positionId: p.id, status: 'ACTIVE' } });
    if (existing) await C.createProfileDraft(1, null, p.id, hr);
    for (const [cid, score] of lines) {
      const plan = await C.planLinks(db, 1, null, cid, [p.id], lv(score), null);
      if (plan.rows.some((r) => r.state.startsWith('ALREADY'))) continue;
      await C.applyLinks(1, null, cid, [p.id], lv(score), null, plan.stamp, hr);
    }
    const draft = await db.positionCompetencyProfile.findFirstOrThrow({ where: { positionId: p.id, status: 'DRAFT' } });
    await C.setDraftDate(1, null, draft.id, from, hr);
    await C.activateProfile(1, null, draft.id, hr);
  }
  /** An active period, its participants assessed and completed with the given score per employee, then closed. */
  async function closedPeriod(key: string, start: string, end: string, scores: [{ id: number }, string][], publish = true) {
    const p = await P.createPeriod(1, { name: key, startDate: start, endDate: end, referenceDate: null, modelVersionId: mv.id }, hr);
    await P.activatePeriod(1, p.id, hr);
    const picks = scores.map(([e]) => ({ employeeId: e.id, assignmentId: null }));
    const plan = await A.planParticipants(db, 1, null, p.id, picks);
    expect(plan.rows.map((r) => r.block)).toEqual(picks.map(() => null));
    const ids = await A.confirmParticipants(1, null, p.id, picks, plan.stamp, hr);
    for (const [i, id] of ids.entries()) {
      const a = await db.competencyAssessment.findUniqueOrThrow({ where: { id }, include: { items: { where: { supersededAt: null } } } });
      await A.saveAnswers(1, id, a.items.map((it) => ({ itemId: it.id, levelId: lv(scores[i][1]), comment: null })), null, mgr);
      await A.submitAssessment(1, id, mgr);
      await A.moveAssessment(1, null, id, 'complete', null, hr);
      if (publish) await A.moveAssessment(1, null, id, 'publish', null, hr);
    }
    await K.closePeriod(1, p.id, (await K.closePreview(db, 1, null, p.id)).stamp, hr);
    periods[key] = p.id;
    return { id: p.id, ids };
  }

  beforeAll(async () => {
    testDb = await useTestDatabase('competency_compare');
    db = (await import('@/server/db')).db;
    [C, P, A, K, R, X] = await Promise.all([import('@/core/competencies'), import('@/core/competency-periods'), import('@/core/competency-assessments'), import('@/core/competency-close'), import('@/core/competency-archive'), import('@/core/competency-compare')]);
    const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@grading.local' } });
    hr = { id: admin.id, name: admin.name, companyId: 1 };
    pos = await db.position.findMany({ where: { companyId: 1, active: true, reportsToId: null, unit1Id: { not: null } }, orderBy: { id: 'asc' }, take: 4, select: { id: true, pcode: true, orgUnitId: true, unit1Id: true, unit2Id: true, unit3Id: true } });
    for (const p of [pos[0], pos[2], pos[3]]) await db.position.update({ where: { id: p.id }, data: { reportsToId: pos[1].id } });
    const std = (await C.currentScaleVersion(db, (await db.competencyScale.findFirstOrThrow({ where: { companyId: 1, isSystem: true } })).id))!;
    levels = std.levels;
    const comp = (n: string) => C.saveCompetency(1, null, { nameAz: n, nameEn: n, descriptionAz: null, descriptionEn: null, categoryId: null, scaleId: std.scaleId, active: true }, hr);
    lead = await comp('Lead'); team = await comp('Team');
    await profile(pos[0], [[lead.id, '3']], '2026-01-01');
    await profile(pos[2], [[lead.id, '3']], '2026-01-01');
    await profile(pos[3], [[lead.id, '3']], '2026-01-01');
    const person = (no: string) => db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'C', fullName: `C ${no}` } });
    const place = (employeeId: number, p: (typeof pos)[number], start: string, end: string | null = null) => db.employeeAssignment.create({ data: { companyId: 1, employeeId, positionId: p.id, orgUnitId: p.orgUnitId!, startDate: d(start), endDate: end ? d(end) : null, isPrimary: true, status: end ? 'ENDED' : 'ACTIVE' } });
    e1 = await person('00417'); e2 = await person('00418');
    const boss = await person('00419');
    await place(e1.id, pos[0], '2025-01-01', '2026-06-30'); await place(e1.id, pos[3], '2026-07-01'); // e1 moves to another position
    await place(e2.id, pos[2], '2025-01-01');
    await place(boss.id, pos[1], '2025-01-01');
    mgr = await db.user.create({ data: { companyId: 1, email: 'mgr.cmp@test.local', name: 'Manager C', role: 'VIEWER', passwordHash: 'x', employeeId: boss.id } }).then((u) => ({ id: u.id, name: u.name, companyId: 1 }));
    const m = await P.createModel(1, { code: 'CMP', nameAz: 'Müqayisə', nameEn: 'Compare', descriptionAz: null, descriptionEn: null }, hr);
    mv = await db.competencyModelVersion.findFirstOrThrow({ where: { modelId: m.id } });
    await P.activateModelVersion(1, mv.id, hr);
    await closedPeriod('2026 H1', '2026-01-01', '2026-06-30', [[e1, '3'], [e2, '2']]);
    await closedPeriod('2026 H2', '2026-07-01', '2026-12-31', [[e1, '4'], [e2, '4']]);
    // the profile of e2's position gains a competency from 2027
    await profile(pos[2], [[lead.id, '3'], [team.id, '4']], '2027-01-01');
    await closedPeriod('2027 H1', '2027-01-01', '2027-06-30', [[e2, '5']], false);
  }, 180000);
  afterAll(async () => { await db?.$disconnect(); await testDb?.drop(); });

  it('menu: archive and comparison right after the periods, once; no right is granted for them', async () => {
    const { ensurePlatformDefaults } = await import('@/platform/defaults');
    const periodsLink = await db.menuItem.findFirstOrThrow({ where: { route: '/competencies/periods' } });
    const siblings = await db.menuItem.findMany({ where: { parentId: periodsLink.parentId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
    const at = siblings.findIndex((x) => x.id === periodsLink.id);
    expect(siblings.slice(at, at + 3).map((x) => x.route)).toEqual(['/competencies/periods', '/competencies/archive', '/competencies/compare']);
    const grants = await db.permissionGrant.count({ where: { resource: { in: ['competency:archive', 'competency:compare'] } } });
    const before = JSON.stringify([await db.menuItem.findMany({ orderBy: { id: 'asc' } }), await db.permissionGrant.findMany({ orderBy: { id: 'asc' } })]);
    expect((await ensurePlatformDefaults()).filter((x) => /competenc/.test(x))).toEqual([]);
    expect(JSON.stringify([await db.menuItem.findMany({ orderBy: { id: 'asc' } }), await db.permissionGrant.findMany({ orderBy: { id: 'asc' } })])).toBe(before);
    expect(grants).toBe(0);
    const { ROUTE_RESOURCES } = await import('@/platform/permissions');
    expect(ROUTE_RESOURCES.filter(([r]) => r === '/competencies/archive' || r === '/competencies/compare').map(([, res]) => res)).toEqual(['competency:participants', 'competency:participants']);
  });

  it('the archive lists closed and archived periods only; a result is read within company and scope', async () => {
    const open = await P.createPeriod(1, { name: 'still active', startDate: '2027-07-01', endDate: '2027-12-31', referenceDate: null, modelVersionId: mv.id }, hr);
    await P.activatePeriod(1, open.id, hr);
    const list = await R.archivePeriods(db, 1, {}, 1);
    expect(list.rows.map((p) => p.name)).toEqual(['2027 H1', '2026 H2', '2026 H1']);
    expect(await R.archivedPeriod(db, 1, open.id)).toBeNull();
    expect(await R.archivedPeriod(db, 2, periods['2026 H1'])).toBeNull(); // another company
    const rows = await R.archiveRows(db, 1, null, periods['2026 H1'], {}, 1);
    expect(rows.rows.map((r) => r.employeeNo).sort()).toEqual(['00417', '00418']);
    expect((await R.archiveRows(db, 1, null, periods['2026 H1'], { q: '00418' }, 1)).total).toBe(1);
    const one = rows.rows.find((r) => r.employeeNo === '00418')!;
    expect((await R.archivedAssessment(db, 1, null, periods['2026 H1'], one.id))?.items).toHaveLength(1);
    expect(await R.archivedAssessment(db, 1, null, periods['2026 H2'], one.id)).toBeNull(); // not this period's
    // a structure scope that does not hold e2's position sees neither the row nor the result
    const elsewhere = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, level: 1, id: { not: pos[2].unit1Id! } } });
    const scope = { unitIds: new Set([elsewhere.id]), grants: [] } as unknown as import('@/server/scope').Scope;
    expect((await R.archiveRows(db, 1, scope, periods['2026 H1'], {}, 1)).rows.map((r) => r.employeeNo)).not.toContain('00418');
    expect(await R.archivedAssessment(db, 1, scope, periods['2026 H1'], one.id)).toBeNull();
  });

  it('comparison: by employee, position and assignment kind; a changed position is a row of its own; a difference on the same basis only', async () => {
    const c = await X.comparison(db, 1, null, { periodIds: [periods['2026 H2'], periods['2026 H1'], periods['2027 H1']] });
    expect(c.periods.map((p) => p.name)).toEqual(['2026 H1', '2026 H2', '2027 H1']); // time order
    const e2row = c.rows.filter((r) => r.employeeId === e2.id);
    expect(e2row).toHaveLength(1);
    expect(e2row[0].cells.map((x) => x?.finalScore ?? null)).toEqual(['2.00', '4.00', '5.00']);
    const [h1h2, h2h3] = e2row[0].steps;
    expect([h1h2.scoreDelta, h1h2.notComparable, h1h2.competencies.map((x) => x.levelDelta)]).toEqual(['+2.00', [], ['+2']]);
    // 2027: the profile gained a competency — no final-score difference, the shared competency still compares
    expect([h2h3.scoreDelta, h2h3.notComparable, h2h3.added, h2h3.removed]).toEqual([null, ['COMPETENCIES'], [team.code], []]);
    expect(h2h3.changes).toContain('PROFILE');
    expect(h2h3.competencies.map((x) => [x.code, x.levelDelta])).toEqual([[lead.code, '+1']]);
    // e1 changed position: two rows, each marked, no difference across them
    const e1rows = c.rows.filter((r) => r.employeeId === e1.id);
    expect(e1rows.map((r) => [r.positionId, r.cells.map((x) => x?.finalScore ?? null), r.steps.length])).toEqual([[pos[0].id, ['3.00', null, null], 0], [pos[3].id, [null, '4.00', null], 0]]);
    expect(e1rows.every((r) => r.positionChanged.length === 1)).toBe(true);
    // the unpublished (completed) result of 2027 is in the HR comparison, never in what the employee sees
    expect(await db.competencyAssessment.count({ where: { employeeId: e2.id, status: 'PUBLISHED' } })).toBe(2);
    // search and paging run on the employees in the database
    expect((await X.comparison(db, 1, null, { periodIds: [periods['2026 H1'], periods['2026 H2']], q: '00418' })).rows.map((r) => r.employeeNo)).toEqual(['00418']);
    const paged = await X.comparison(db, 1, null, { periodIds: [periods['2026 H1'], periods['2026 H2']] }, 2, 1);
    expect([paged.employees, paged.pages, paged.current, paged.rows.map((r) => r.employeeNo)]).toEqual([2, 2, 2, ['00418']]);
  });

  it('only closed or archived periods, at least two, of the company', async () => {
    const open = await db.competencyPeriod.findFirstOrThrow({ where: { name: 'still active' } });
    await expect(X.comparison(db, 1, null, { periodIds: [periods['2026 H1']] })).rejects.toThrow('at least two');
    await expect(X.comparison(db, 1, null, { periodIds: [periods['2026 H1'], open.id] })).rejects.toThrow('Only closed or archived');
    await expect(X.comparison(db, 2, null, { periodIds: [periods['2026 H1'], periods['2026 H2']] })).rejects.toThrow('Only closed or archived');
  });

  it('each reason on its own: scale version, weighting, competencies, weights — and the same model version is not enough', () => {
    const item = (competencyId: number, score: string | null, weight = '1', required = '3') => ({ competencyId, code: `SR${competencyId}`, nameAz: '', nameEn: '', required, weight, score });
    const cell = (over: Partial<import('@/core/competency-compare').CompareCell>) => ({ periodId: 1, assessmentId: 1, status: 'PUBLISHED', finalScore: '3.00', pcode: 'P', positionTitle: 'T', profileNo: 1, modelVersionId: 7, scaleVersionId: 1, scaleLabel: 'S v1', weighted: false, rater: 'M', items: [item(1, '3')], ...over });
    const base = cell({});
    expect(X.compareStep(base, cell({ periodId: 2, finalScore: '4.00', items: [item(1, '4')] }))).toMatchObject({ scoreDelta: '+1.00', notComparable: [], changes: [] });
    const scale = X.compareStep(base, cell({ periodId: 2, scaleVersionId: 2, finalScore: '4.00', items: [item(1, '4')] }));
    expect([scale.scoreDelta, scale.notComparable, scale.competencies[0].levelDelta, scale.competencies[0].reason]).toEqual([null, ['SCALE_VERSION'], null, 'SCALE_VERSION']);
    expect(X.compareStep(base, cell({ periodId: 2, weighted: true })).notComparable).toEqual(['WEIGHTING']);
    expect(X.compareStep(cell({ items: [item(1, '3', '2'), item(2, '3', '1')] }), cell({ periodId: 2, items: [item(1, '3', '1'), item(2, '3', '1')] })).notComparable).toEqual(['WEIGHTS']);
    const comps = X.compareStep(base, cell({ periodId: 2, items: [item(2, '3')] }));
    expect([comps.notComparable, comps.added, comps.removed, comps.competencies]).toEqual([['COMPETENCIES'], ['SR2'], ['SR1'], []]);
    // same model version (7) on both sides, but another profile with other required levels: still compared on the basis
    const req = X.compareStep(base, cell({ periodId: 2, profileNo: 2, items: [item(1, '3', '1', '4')] }));
    expect([req.scoreDelta, req.changes, req.competencies[0].requiredTo]).toEqual(['0.00', ['PROFILE'], '4']);
    expect(X.compareStep(base, cell({ periodId: 2, rater: 'Other', pcode: 'P2' })).changes).toEqual(['POSITION_RECORD', 'RATER']);
    expect(X.compareStep(base, cell({ periodId: 2, items: [item(1, null)] })).competencies[0].reason).toBe('NO_ANSWER');
  });
});
