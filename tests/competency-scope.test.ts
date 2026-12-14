// After G3 (docs/12 §7.9) on an isolated test database: the structure an assessment was created in is recorded by the
// database and fixed; the archive applies the user's CURRENT grants to those RECORDED units — a later move of the
// position or its unit, an abolished unit, a granted or revoked access; an assessment without recorded units is
// outside every structure scope (company-wide access sees it); another company; the list, the counts, the detail and
// the comparison read one set. In a closed period only the publication of a completed result changes (and its audit);
// publication and archiving racing each other; the comparison keeps a row across a new assignment record on the same
// position, and leaves a period with several results for the same position and kind unmatched, with the reason.

import { createHash } from 'node:crypto';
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
let S: typeof import('@/server/scope');

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
type Pos = { id: number; pcode: string; orgUnitId: number | null; unit1Id: number | null; unit2Id: number | null; unit3Id: number | null };

describe('archive scope by the recorded structure, the publication exception, comparison matching (isolated test database)', () => {
  let hr: { id: number; name: string; companyId: number };
  let mgr: { id: number; name: string; companyId: number };
  let levels: { id: number; score: string }[];
  let mv: { id: number };
  let pos: Pos, other: Pos, boss: Pos, side: Pos;
  let e: { id: number }, e2: { id: number };
  let sm: { id: number };
  const lv = (score: string) => levels.find((l) => l.score === score)!.id;
  const home = (p: Pos) => p.unit3Id ?? p.unit2Id ?? p.unit1Id;
  const chain = async (unitId: number) => { const out: number[] = []; let u: number | null = unitId; while (u) { out.unshift(u); u = (await db.orgUnit.findUniqueOrThrow({ where: { id: u } })).parentId; } return out; };
  const scopeOf = async () => S.resolveScope(sm.id, 'STRUCTURE');
  /** gives (or gives again) the structure manager a grant on a unit */
  const grant = async (orgUnitId: number, includeChildren = true) => {
    const was = await db.userStructureAccess.findFirst({ where: { userId: sm.id, orgUnitId } });
    return was ? db.userStructureAccess.update({ where: { id: was.id }, data: { active: true, includeChildren } }) : db.userStructureAccess.create({ data: { userId: sm.id, orgUnitId, includeChildren } });
  };

  async function period(name: string, start: string, end: string, picks: { employeeId: number; assignmentId: number | null }[], opts: { publish?: boolean; close?: boolean } = {}) {
    const p = await P.createPeriod(1, { name, startDate: start, endDate: end, referenceDate: null, modelVersionId: mv.id }, hr);
    await P.activatePeriod(1, p.id, hr);
    const plan = await A.planParticipants(db, 1, null, p.id, picks);
    expect(plan.rows.map((r) => r.block)).toEqual(picks.map(() => null));
    const ids = await A.confirmParticipants(1, null, p.id, picks, plan.stamp, hr);
    for (const id of ids) {
      const a = await db.competencyAssessment.findUniqueOrThrow({ where: { id }, include: { items: { where: { supersededAt: null } } } });
      await A.saveAnswers(1, id, a.items.map((it) => ({ itemId: it.id, levelId: lv('3'), comment: null })), null, mgr);
      await A.submitAssessment(1, id, mgr);
      await A.moveAssessment(1, null, id, 'complete', null, hr);
      if (opts.publish) await A.moveAssessment(1, null, id, 'publish', null, hr);
    }
    if (opts.close !== false) await K.closePeriod(1, p.id, (await K.closePreview(db, 1, null, p.id)).stamp, hr);
    return { id: p.id, ids };
  }

  beforeAll(async () => {
    testDb = await useTestDatabase('competency_scope');
    db = (await import('@/server/db')).db;
    [C, P, A, K, R, X, S] = await Promise.all([import('@/core/competencies'), import('@/core/competency-periods'), import('@/core/competency-assessments'), import('@/core/competency-close'), import('@/core/competency-archive'), import('@/core/competency-compare'), import('@/server/scope')]);
    const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@grading.local' } });
    hr = { id: admin.id, name: admin.name, companyId: 1 };
    const sel = { id: true, pcode: true, orgUnitId: true, unit1Id: true, unit2Id: true, unit3Id: true } as const;
    // a position two levels deep, another under a different top unit, a manager position and a spare one
    pos = await db.position.findFirstOrThrow({ where: { companyId: 1, active: true, reportsToId: null, unit2Id: { not: null }, unit3Id: null }, orderBy: { id: 'asc' }, select: sel });
    other = await db.position.findFirstOrThrow({ where: { companyId: 1, active: true, reportsToId: null, unit2Id: { not: null }, unit3Id: null, unit1Id: { not: pos.unit1Id } }, orderBy: { id: 'asc' }, select: sel });
    [boss, side] = await db.position.findMany({ where: { companyId: 1, active: true, reportsToId: null, id: { notIn: [pos.id, other.id] }, unit1Id: { not: null } }, orderBy: { id: 'asc' }, take: 2, select: sel });
    for (const p of [pos, other, side]) await db.position.update({ where: { id: p.id }, data: { reportsToId: boss.id } });
    const std = (await C.currentScaleVersion(db, (await db.competencyScale.findFirstOrThrow({ where: { companyId: 1, isSystem: true } })).id))!;
    levels = std.levels;
    const c = await C.saveCompetency(1, null, { nameAz: 'Scope', nameEn: 'Scope', descriptionAz: null, descriptionEn: null, categoryId: null, scaleId: std.scaleId, active: true }, hr);
    for (const p of [pos, other, side]) {
      const plan = await C.planLinks(db, 1, null, c.id, [p.id], lv('3'), null);
      await C.applyLinks(1, null, c.id, [p.id], lv('3'), null, plan.stamp, hr);
      const dr = await db.positionCompetencyProfile.findFirstOrThrow({ where: { positionId: p.id, status: 'DRAFT' } });
      await C.setDraftDate(1, null, dr.id, '2026-01-01', hr); await C.activateProfile(1, null, dr.id, hr);
    }
    const person = (no: string) => db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'S', fullName: `S ${no}` } });
    const place = (employeeId: number, p: Pos, start: string, end: string | null = null, isPrimary = true) => db.employeeAssignment.create({ data: { companyId: 1, employeeId, positionId: p.id, orgUnitId: p.orgUnitId!, startDate: d(start), endDate: end ? d(end) : null, isPrimary, status: end ? 'ENDED' : 'ACTIVE' } });
    e = await person('S-E'); e2 = await person('S-E2');
    const b = await person('S-BOSS');
    // e: a primary assignment on pos that is ended and replaced by a NEW record on the same position (technical re-entry)
    await place(e.id, pos, '2025-01-01', '2026-06-30'); await place(e.id, pos, '2026-07-01');
    await place(e2.id, other, '2025-01-01');
    // e2 also holds two additional assignments on the side position (ambiguous for the comparison)
    await place(e2.id, side, '2025-01-01', null, false); await place(e2.id, side, '2025-02-01', null, false);
    await place(b.id, boss, '2025-01-01');
    mgr = await db.user.create({ data: { companyId: 1, email: 'mgr.scope@test.local', name: 'Manager S', role: 'VIEWER', passwordHash: 'x', employeeId: b.id } }).then((u) => ({ id: u.id, name: u.name, companyId: 1 }));
    sm = await db.user.create({ data: { companyId: 1, email: 'sm.scope@test.local', name: 'Structure S', role: 'STRUCTURE_MANAGER', passwordHash: 'x' } });
    const m = await P.createModel(1, { code: 'SCOPE', nameAz: 'S', nameEn: 'S', descriptionAz: null, descriptionEn: null }, hr);
    mv = await db.competencyModelVersion.findFirstOrThrow({ where: { modelId: m.id } });
    await P.activateModelVersion(1, mv.id, hr);
  }, 180000);
  afterAll(async () => { await db?.$disconnect(); await testDb?.drop(); });

  let h1: { id: number; ids: number[] };
  it('the database records the units at creation, whatever the request sent, and keeps them', async () => {
    h1 = await period('S 2026 H1', '2026-01-01', '2026-06-30', [{ employeeId: e.id, assignmentId: null }, { employeeId: e2.id, assignmentId: null }], { publish: true });
    const a = await db.competencyAssessment.findUniqueOrThrow({ where: { id: h1.ids[0] } });
    expect([a.homeUnitId, a.unitPathIds, a.companyId]).toEqual([home(pos), await chain(home(pos)!), 1]);
    expect(a.scopeRecordedAt).not.toBeNull();
    const active = await db.structureVersion.findFirst({ where: { companyId: 1, status: 'ACTIVE' } });
    expect(a.structureVersionId).toBe(active?.id ?? null);
    await expect(db.competencyAssessment.update({ where: { id: a.id }, data: { homeUnitId: home(other) } })).rejects.toThrow();
    await expect(db.$executeRaw`UPDATE "CompetencyAssessment" SET "unitPathIds" = '{}' WHERE "id" = ${a.id}`).rejects.toThrow();
    // a value sent with the insert is replaced by what the database finds
    const p2 = await P.createPeriod(1, { name: 'S insert', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: null, modelVersionId: mv.id }, hr);
    await P.activatePeriod(1, p2.id, hr);
    const src = await db.competencyAssessment.findUniqueOrThrow({ where: { id: h1.ids[1] } });
    const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = src;
    const forged = await db.competencyAssessment.create({ data: { ...rest, periodId: p2.id, status: 'DRAFT', finalScore: null, weightedSum: null, weightSum: null, submittedAt: null, submittedBy: null, completedAt: null, completedBy: null, publishedAt: null, publishedBy: null, homeUnitId: 999999, unitPathIds: [999999] } });
    expect([forged.homeUnitId, forged.unitPathIds]).toEqual([home(other), await chain(home(other)!)]);
  });

  it('scope by the recorded units: a later move of the position or its unit, an abolished unit, a grant given and revoked', async () => {
    const [ae, ae2] = h1.ids;
    const visible = async () => (await R.archiveRows(db, 1, await scopeOf(), h1.id, {}, 1)).rows.map((r) => r.id);
    expect(await visible()).toEqual([]); // no grant: nothing
    const top = (await chain(home(pos)!))[0];
    const g = await grant(top);
    expect(await visible()).toEqual([ae]);
    // the position moves under the other top unit today: the archive still places it where it was
    await db.position.update({ where: { id: pos.id }, data: { unit1Id: other.unit1Id, unit2Id: other.unit2Id, orgUnitId: other.orgUnitId } });
    expect(await visible()).toEqual([ae]);
    const otherTop = (await chain(home(other)!))[0];
    const g2 = await grant(otherTop);
    expect((await visible()).sort()).toEqual([ae, ae2].sort()); // e2 was there; e only moved there today
    await db.userStructureAccess.update({ where: { id: g2.id }, data: { active: false } });
    expect(await visible()).toEqual([ae]);
    await db.position.update({ where: { id: pos.id }, data: { unit1Id: pos.unit1Id, unit2Id: pos.unit2Id, orgUnitId: pos.orgUnitId } });
    // the home unit is abolished today: the grant on its parent still covers what was recorded under it
    await db.orgUnit.update({ where: { id: home(pos)! }, data: { active: false } });
    expect(await visible()).toEqual([ae]);
    expect(await R.archivedAssessment(db, 1, await scopeOf(), h1.id, ae)).not.toBeNull();
    await db.orgUnit.update({ where: { id: home(pos)! }, data: { active: true } });
    // a grant on the home unit alone (no children) covers it; on another unit it does not
    await db.userStructureAccess.update({ where: { id: g.id }, data: { active: false } });
    expect(await visible()).toEqual([]);
    expect(await R.archivedAssessment(db, 1, await scopeOf(), h1.id, ae)).toBeNull();
    const own = await grant(home(pos)!, false);
    expect(await visible()).toEqual([ae]);
    await db.userStructureAccess.update({ where: { id: own.id }, data: { active: false } });
    // company-wide access sees both
    expect((await R.archiveRows(db, 1, null, h1.id, {}, 1)).rows).toHaveLength(2);
  });

  it('an assessment without recorded units is outside every structure scope; company-wide access sees it; another company sees nothing', async () => {
    const [ae] = h1.ids;
    const top = (await chain(home(pos)!))[0];
    const g = await grant(top);
    // simulate an assessment from before the migration (the guard is set aside on this throw-away copy only)
    await db.$executeRawUnsafe('ALTER TABLE "CompetencyAssessment" DISABLE TRIGGER "CompetencyAssessment_guard"');
    await db.$executeRaw`UPDATE "CompetencyAssessment" SET "homeUnitId" = NULL, "unitPathIds" = '{}', "structureVersionId" = NULL, "scopeRecordedAt" = NULL WHERE "id" = ${ae}`;
    await db.$executeRawUnsafe('ALTER TABLE "CompetencyAssessment" ENABLE TRIGGER "CompetencyAssessment_guard"');
    const scope = await scopeOf();
    expect((await R.archiveRows(db, 1, scope, h1.id, {}, 1)).rows).toEqual([]);
    expect(await R.archivedAssessment(db, 1, scope, h1.id, ae)).toBeNull();
    expect(await R.unrecordedCount(db, 1, scope, h1.id)).toBe(1);
    expect(await R.unrecordedCount(db, 1, null, h1.id)).toBe(0);
    expect(await R.archivedAssessment(db, 1, null, h1.id, ae)).not.toBeNull();
    // the HR assessment page of a closed period follows the same rule
    await expect(A.hrAssessment(db, 1, scope, ae)).rejects.toThrow('not found');
    expect((await A.hrAssessment(db, 1, null, ae)).id).toBe(ae);
    await db.userStructureAccess.update({ where: { id: g.id }, data: { active: false } });
    expect(await R.archivedPeriod(db, 2, h1.id)).toBeNull();
    expect((await R.archiveRows(db, 2, null, h1.id, {}, 1)).rows).toEqual([]);
  });

  it('the list, its counts, the detail and the comparison read one set for a scoped user', async () => {
    const otherTop = (await chain(home(other)!))[0];
    const g = await grant(otherTop);
    const h2 = await period('S 2026 H2', '2026-07-01', '2026-12-31', [{ employeeId: e.id, assignmentId: null }, { employeeId: e2.id, assignmentId: null }], { publish: true });
    const scope = await scopeOf();
    const rows = await R.archiveRows(db, 1, scope, h2.id, {}, 1);
    const ids = rows.rows.map((r) => r.id);
    expect(ids).toEqual([h2.ids[1]]);
    expect(rows.total).toBe(1);
    expect(Object.values(rows.byStatus).reduce((n, v) => n + v, 0)).toBe(1);
    expect(await db.competencyAssessment.count({ where: R.archiveRowsWhere(1, scope, h2.id, {}) })).toBe(1); // the export's where
    const cmp = await X.comparison(db, 1, scope, { periodIds: [h1.id, h2.id] });
    expect(cmp.rows.map((r) => r.employeeId)).toEqual([e2.id]);
    await db.userStructureAccess.update({ where: { id: g.id }, data: { active: false } });
  });

  it('comparison: a new assignment record on the same position continues the row; several results for one position and kind are not matched', async () => {
    const [h2] = await db.competencyPeriod.findMany({ where: { name: 'S 2026 H2' } });
    const c = await X.comparison(db, 1, null, { periodIds: [h1.id, h2.id] });
    const eRows = c.rows.filter((r) => r.employeeId === e.id);
    const [a1, a2] = await Promise.all([db.competencyAssessment.findFirstOrThrow({ where: { periodId: h1.id, employeeId: e.id } }), db.competencyAssessment.findFirstOrThrow({ where: { periodId: h2.id, employeeId: e.id } })]);
    expect(a1.assignmentId).not.toBe(a2.assignmentId); // two assignment records
    expect(eRows).toHaveLength(1);
    expect([eRows[0].positionChanged, eRows[0].steps.map((s) => s.scoreDelta)]).toEqual([[], ['0.00']]);
    // two additional assignments of e2 on the side position, both assessed in one period
    const extras = await db.employeeAssignment.findMany({ where: { employeeId: e2.id, positionId: side.id }, orderBy: { id: 'asc' } });
    const h3 = await period('S 2027 H1', '2027-01-01', '2027-06-30', extras.map((x) => ({ employeeId: e2.id, assignmentId: x.id })));
    const h4 = await period('S 2027 H2', '2027-07-01', '2027-12-31', [{ employeeId: e2.id, assignmentId: extras[0].id }]);
    const amb = (await X.comparison(db, 1, null, { periodIds: [h3.id, h4.id] })).rows.filter((r) => r.employeeId === e2.id && r.positionId === side.id);
    expect(amb).toHaveLength(1);
    expect([amb[0].isPrimary, amb[0].ambiguous, amb[0].cells[0], amb[0].steps]).toEqual([false, [{ periodId: h3.id, count: 2 }], null, []]);
    expect(amb[0].cells[1]?.finalScore).toBe('3.00');
  });

  it('in a closed period only the publication of a completed result changes — and its status history and audit', async () => {
    const p = await period('S publish', '2026-01-01', '2026-06-30', [{ employeeId: e2.id, assignmentId: null }]);
    const [id] = p.ids;
    const strip = (a: Record<string, unknown>) => { const { status, publishedAt, publishedBy, updatedAt, ...rest } = a; return rest; };
    const by = { where: { assessmentId: id }, orderBy: { id: 'asc' as const } };
    const others = async () => hash([await db.competencyAssessmentItem.findMany(by), await db.competencyAnswer.findMany(by), await db.competencyRaterAssignment.findMany(by)]);
    const before = await db.competencyAssessment.findUniqueOrThrow({ where: { id } }), o0 = await others(), ev0 = await db.competencyAssessmentEvent.count({ where: { assessmentId: id } });
    // publishing together with anything else is refused
    for (const extra of [{ overallComment: 'x' }, { finalScore: '5.00' }, { raterUserId: hr.id }, { returnReason: 'x' }]) {
      await expect(db.competencyAssessment.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: new Date(), publishedBy: 'sql', ...extra } })).rejects.toThrow('does not change');
    }
    await expect(db.competencyAssessment.update({ where: { id }, data: { status: 'PUBLISHED', publishedAt: new Date(), publishedBy: ' ' } })).rejects.toThrow('does not change');
    await A.moveAssessment(1, null, id, 'publish', null, hr);
    const after = await db.competencyAssessment.findUniqueOrThrow({ where: { id } });
    expect(strip(after)).toEqual(strip(before));
    expect(after.status).toBe('PUBLISHED');
    expect(await others()).toBe(o0);
    expect(await db.competencyAssessmentEvent.count({ where: { assessmentId: id } })).toBe(ev0 + 1);
    expect(await db.auditLog.count({ where: { entity: 'Competency assessment', entityId: String(id), newValue: 'PUBLISHED' } })).toBe(1);
  });

  it('publication and archiving racing: both orders forced with locks, and in parallel — never a stale confirmation', async () => {
    // 1. a publication holds its locks; the archive waits, recounts, finds its preview stale and is refused
    const p1 = await period('S race 1', '2026-01-01', '2026-06-30', [{ employeeId: e2.id, assignmentId: null }]);
    const seen = (await K.closePreview(db, 1, null, p1.id)).archiveStamp;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const pub = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CompetencyAssessment" WHERE "id" = ${p1.ids[0]} FOR UPDATE`;
      await A.lockPeriodOf(tx, p1.ids[0], 'PUBLISH');
      await tx.competencyAssessment.update({ where: { id: p1.ids[0] }, data: { status: 'PUBLISHED', publishedAt: new Date(), publishedBy: hr.name } });
      await gate;
    }, { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 300));
    const arch = K.archivePeriod(1, p1.id, seen, hr);
    await new Promise((r) => setTimeout(r, 500));
    release(); await pub;
    await expect(arch).rejects.toThrow('changed since the check');
    expect((await db.competencyPeriod.findUniqueOrThrow({ where: { id: p1.id } })).status).toBe('CLOSED');
    // 2. the archive holds the period; a publication that comes during it waits and is refused
    const p2 = await period('S race 2', '2026-01-01', '2026-06-30', [{ employeeId: e2.id, assignmentId: null }]);
    let release2!: () => void;
    const gate2 = new Promise<void>((r) => { release2 = r; });
    const archiver = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CompetencyPeriod" WHERE "id" = ${p2.id} FOR UPDATE`;
      await tx.competencyPeriod.update({ where: { id: p2.id }, data: { status: 'ARCHIVED', archivedAt: new Date(), archivedBy: hr.name, archiveSummary: '{"unpublished":1}' } });
      await gate2;
    }, { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 300));
    const late = A.moveAssessment(1, null, p2.ids[0], 'publish', null, hr);
    await new Promise((r) => setTimeout(r, 500));
    release2(); await archiver;
    await expect(late).rejects.toThrow('The period is archived');
    expect((await db.competencyAssessment.findUniqueOrThrow({ where: { id: p2.ids[0] } })).status).toBe('COMPLETED');
    // 3. in parallel: exactly one succeeds; an archived period never has a result published after its confirmation
    for (let round = 0; round < 4; round++) {
      const p = await period(`S race 3.${round}`, '2026-01-01', '2026-06-30', [{ employeeId: e2.id, assignmentId: null }]);
      const stamp = (await K.closePreview(db, 1, null, p.id)).archiveStamp;
      const [a, b] = await Promise.allSettled([K.archivePeriod(1, p.id, stamp, hr), A.moveAssessment(1, null, p.ids[0], 'publish', null, hr)]);
      expect([a.status, b.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
      const row = await db.competencyPeriod.findUniqueOrThrow({ where: { id: p.id } });
      const published = await db.competencyAssessment.count({ where: { periodId: p.id, status: 'PUBLISHED' } });
      expect(row.status === 'ARCHIVED' ? [K.archiveSummaryOf(row)?.unpublished, published] : [row.status, published]).toEqual(row.status === 'ARCHIVED' ? [1, 0] : ['CLOSED', 1]);
    }
  }, 90000);
});
