// Acceptance of the structure versions (docs/11) on an isolated database, two questions:
//  1. history inside one version: an employee moves twice while version 1 is in force (the ordinary assignment flow),
//     and a position with a hand-typed code moves to another unit. The archive of version 1 shows for each day the
//     position the employee held (exact, from the assignment's dates); the unit is the position's unit of the last day,
//     and where the assignment recorded another unit the dialog names it — never today's data.
//  2. grading after an activation: the activation marks results for a review and recalculates nothing; a later change
//     the methodology reads is refused until its effect is approved (nothing saved, review marks kept); with the
//     approval the period is recalculated and the marks answered; closed-period snapshots never change.

import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';

const user = { id: 1, name: 'History test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let D: typeof import('@/core/structure-drafts');
let C: typeof import('@/core/structure-draft-codes');
let A: typeof import('@/core/structure-activation');
let I: typeof import('@/server/import/structure-draft');
let R: typeof import('@/core/structure-archive');
let E: typeof import('@/core/employees');
let G: typeof import('@/server/recalc-guard');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const FULL = { scope: null, employees: true } as const;
const HEAD = ['Record type', 'External key', 'Existing ID', 'Action', 'Name', 'Name (EN)', 'Parent unit (external key)', 'Reports to (external key)', 'Organisational unit type', 'Coding level', 'Job family', 'Position category', 'Headcount', 'Source row number'];
type L = Partial<Record<'type' | 'key' | 'id' | 'name' | 'parent' | 'headcount', string>>;
const sheet = (lines: L[]) => ({ headers: HEAD, rows: lines.map((l, i) => ({ n: i + 2, c: [l.type ?? '', l.key ?? '', l.id ?? '', '', l.name ?? '', '', l.parent ?? '', '', '', '', '', '', l.headcount ?? '', ''] })) });
const results = async () => hash((await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => `${r.totalScore}|${r.grade}|${r.salaryMid}`));
const snapshots = async () => hash(await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }));
const marks = () => db.assessment.count({ where: { reviewReason: { not: null } } });

describe('acceptance: history inside a version, grading after an activation (isolated test database)', () => {
  type U = { id: number; code: string | null; name: string };
  let uA: U, uB: U, uC: U, uX: U;
  let pA: { id: number; pcode: string }, pB: { id: number; pcode: string }, pC: { id: number; pcode: string }, pL: { id: number; pcode: string };
  let v1: { id: number };
  let s0: string, r0: string;

  beforeAll(async () => {
    testDb = await useTestDatabase('archive_history');
    process.env.NEXORA_BUSINESS_DAY = '2027-01-01';
    db = (await import('@/server/db')).db;
    D = await import('@/core/structure-drafts');
    C = await import('@/core/structure-draft-codes');
    A = await import('@/core/structure-activation');
    I = await import('@/server/import/structure-draft');
    R = await import('@/core/structure-archive');
    E = await import('@/core/employees');
    G = await import('@/server/recalc-guard');
    await enableTestCoding(db);
    const coded = await db.orgUnit.findMany({ where: { companyId: 1, level: 1, segmentCode: { not: null }, homePositions: { some: { active: true } } }, orderBy: { id: 'asc' } });
    expect(coded.length).toBeGreaterThanOrEqual(4);
    [uA, uB, uC, uX] = coded;
    const first = (u: U, not: number[] = []) => db.position.findFirstOrThrow({ where: { orgUnitId: u.id, active: true, unit2Id: null, NOT: { id: { in: not } } }, orderBy: { id: 'asc' } });
    pA = await first(uA); pB = await first(uB); pC = await first(uC); pL = await first(uX);
    s0 = await snapshots();
    r0 = await results();
    v1 = await db.structureVersion.findFirstOrThrow({ where: { companyId: 1, status: 'ACTIVE' } });
  }, 240000);
  afterAll(async () => { delete process.env.NEXORA_BUSINESS_DAY; await db?.$disconnect(); await testDb?.drop(); });

  it('while version 1 is in force: an employee moves A → B → C, and a position with a typed code moves X → C', async () => {
    const mk = (no: string) => db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'History', fullName: `History ${no}` } });
    const e = await mk('HI-1'), f = await mk('HI-2');
    const place = (emp: { id: number }, positionId: number, start: string) => E.addAssignment(1, null, emp.id, { positionId, startDate: day(start), employmentTypeId: null, isPrimary: true }, user);
    await place(e, pA.id, '2026-10-01');
    await place(e, pB.id, '2026-11-10');
    await place(e, pC.id, '2026-12-05');
    await place(f, pL.id, '2026-10-01');
    // the position form moves a position with a hand-typed code; the assignment keeps the unit it recorded
    await db.position.update({ where: { id: pL.id }, data: { unit1Id: uC.id, unit2Id: null, unit3Id: null, orgUnitId: uC.id } });
    const rows = await db.employeeAssignment.findMany({ where: { employeeId: { in: [e.id, f.id] } }, orderBy: { id: 'asc' } });
    expect(rows.map((a) => [a.positionId, a.startDate.toISOString().slice(0, 10), a.endDate?.toISOString().slice(0, 10) ?? null])).toEqual([
      [pA.id, '2026-10-01', '2026-11-09'], [pB.id, '2026-11-10', '2026-12-04'], [pC.id, '2026-12-05', null], [pL.id, '2026-10-01', null],
    ]);
    expect(rows[3].orgUnitId).toBe(uX.id);
  });

  it('version 2 is activated; the activation recalculates nothing and marks the moved results for a review', async () => {
    const v2 = await D.createDraft(1, { name: 'Version 2', note: null, from: 'EMPTY' }, user);
    await D.updateDraftInfo(1, v2.id, { name: 'Version 2', note: null, effectiveFrom: day('2027-01-01') }, user);
    const s = sheet([
      ...[uA, uB, uC, uX].map((u, i) => ({ type: 'Unit', key: `U${i}`, id: u.code!, name: u.name })),
      { type: 'Position', key: 'PA', id: pA.pcode, name: 'A position', parent: 'U0', headcount: '1' },
      { type: 'Position', key: 'PB', id: pB.pcode, name: 'B position', parent: 'U1', headcount: '1' },
      { type: 'Position', key: 'PC', id: pC.pcode, name: 'C position', parent: 'U2', headcount: '1' },
      { type: 'Position', key: 'PL', id: pL.pcode, name: 'Moved position', parent: 'U2', headcount: '1' },
    ]);
    const run = await db.importRun.create({ data: { type: I.DRAFT_IMPORT_TYPE, fileName: 'v2.xlsx', mode: 'UPDATE', atomic: true, companyId: 1, headers: JSON.stringify(s.headers), mapping: JSON.stringify(I.draftAutoMap(s.headers)), staged: JSON.stringify(s.rows), rowsRead: s.rows.length, userName: 't', result: JSON.stringify({ structureVersionId: v2.id }) } });
    const plan = await I.planDraftImport(1, v2.id, s, I.draftAutoMap(s.headers));
    expect(plan.issues.filter((i) => i.level === 'error').map((i) => i.reason)).toEqual([]);
    await I.commitDraftImport(1, v2.id, run.id, D.draftRevision(await db.structureVersion.findUniqueOrThrow({ where: { id: v2.id } })), user);
    await C.issueDraftCodes(1, v2.id, user);
    const p = await A.activationPreview(1, v2.id);
    expect(p.blocks).toEqual([]);
    expect(p.grading.period).not.toBeNull();
    await A.activateDraft(1, v2.id, { stamp: p.stamp, gradingAck: true }, user);
    expect(await results()).toBe(r0);
    expect(await marks()).toBe(p.grading.review.length);
    expect(p.grading.review.length).toBeGreaterThan(0);
  });

  it('the archive of version 1 shows the position each employee held on each day (exact)', async () => {
    const row = async (u: U) => (await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: u.id } })).id;
    const on = async (u: U, d: string) => {
      const r = (await R.archivePositions(1, v1.id, await row(u), { children: false, q: '', page: 1, day: d, ...FULL }))!;
      expect(r.day).toBe(d);
      return r.items.flatMap((i) => (i.employees ?? []).filter((x) => x.employeeNo.startsWith('HI-')).map((x) => ({ pcode: i.pcode, no: x.employeeNo, recorded: x.recordedUnit })));
    };
    // HI-1: A until 9 Nov, B until 4 Dec, C after — one place on each day, by the assignment's own dates
    expect(await on(uA, '2026-10-15')).toEqual([{ pcode: pA.pcode, no: 'HI-1', recorded: null }]);
    expect(await on(uB, '2026-10-15')).toEqual([]);
    expect(await on(uA, '2026-11-09')).toEqual([{ pcode: pA.pcode, no: 'HI-1', recorded: null }]);
    expect(await on(uB, '2026-11-10')).toEqual([{ pcode: pB.pcode, no: 'HI-1', recorded: null }]);
    expect(await on(uA, '2026-11-10')).toEqual([]);
    expect(await on(uB, '2026-12-04')).toEqual([{ pcode: pB.pcode, no: 'HI-1', recorded: null }]);
    expect((await on(uC, '2026-12-05')).filter((x) => x.no === 'HI-1')).toEqual([{ pcode: pC.pcode, no: 'HI-1', recorded: null }]);
    // the moved position: its unit is the one of the last day (C) for every day — the assignment's own unit (X) is named
    for (const d of ['2026-10-15', '2026-12-31']) expect((await on(uC, d)).filter((x) => x.no === 'HI-2')).toEqual([{ pcode: pL.pcode, no: 'HI-2', recorded: uX.name }]);
    expect(await on(uX, '2026-10-15')).toEqual([]);
    // the tree counts follow the same placement
    const tree = async (d: string) => new Map((await R.archiveTree(1, v1.id, FULL, d))!.units.map((u) => [u.orgUnitId, u.employees]));
    const t1 = await tree('2026-10-15'), t2 = await tree('2026-11-20'), t3 = await tree('2026-12-20');
    expect([t1.get(uA.id), t1.get(uB.id), t1.get(uX.id)]).toEqual([1, 0, 0]);
    expect([t2.get(uA.id), t2.get(uB.id)]).toEqual([0, 1]);
    expect([t3.get(uB.id), t3.get(uC.id)! - t1.get(uC.id)!]).toEqual([0, 1]);
    // the export names both units of the moved position's assignment
    const ex = (await R.archiveExport(1, v1.id, FULL))!;
    const moved = ex.assignments!.find((a) => a.employee.employeeNo === 'HI-2')!;
    expect([moved.unitRow?.name, ex.byRow.get(moved.positionRow!.unitRowId!)?.name]).toEqual([uX.name, uC.name]);
  });

  it('later live changes and new assignments do not reach the archive of version 1', async () => {
    const before = hash([await R.archiveTree(1, v1.id, FULL, '2026-11-20'), await R.archiveExport(1, v1.id, FULL)]);
    const e = await db.employee.findFirstOrThrow({ where: { employeeNo: 'HI-1' } });
    await E.addAssignment(1, null, e.id, { positionId: pA.id, startDate: day('2027-01-02'), employmentTypeId: null, isPrimary: true }, user);
    await db.orgUnit.update({ where: { id: uB.id }, data: { name: `${uB.name} (today)` } });
    expect(hash([await R.archiveTree(1, v1.id, FULL, '2026-11-20'), await R.archiveExport(1, v1.id, FULL)])).toBe(before);
  });

  it('the default methodology reads the unit types, not the unit names', async () => {
    const read = await G.activeAttributesRead();
    expect(['unit1_type', 'unit2_type', 'unit3_type'].every((k) => read.has(k as never))).toBe(true);
    expect(['unit1_name', 'unit2_name', 'unit3_name'].some((k) => read.has(k as never))).toBe(false);
  });

  it('a recalculation is refused without the approval (rolled back, review marks kept); with it, applied and audited', async () => {
    const m0 = await marks(), rBefore = await results();
    expect(m0).toBeGreaterThan(0);
    const probe = await db.orgUnit.findUniqueOrThrow({ where: { id: uA.id } });
    await expect(db.$transaction(async (tx) => {
      await tx.orgUnit.update({ where: { id: uA.id }, data: { nameEn: 'probe' } });
      await G.recalcAfterChange(tx, false, user, 'probe');
    }, { timeout: 120000 })).rejects.toBeInstanceOf(G.GradingAckError);
    expect([(await db.orgUnit.findUniqueOrThrow({ where: { id: uA.id } })).nameEn, await marks(), await results()]).toEqual([probe.nameEn, m0, rBefore]);
    const impact = await db.$transaction((tx) => G.recalcAfterChange(tx, true, user, 'probe'), { timeout: 120000 });
    expect(impact).toMatchObject({ review: m0 });
    expect(impact!.changed).toBeGreaterThan(0);
    expect(await marks()).toBe(0);
    expect(await results()).not.toBe(rBefore);
    expect(await db.auditLog.count({ where: { field: 'Recalculation (approved)' } })).toBe(1);
    // nothing left to store: no refusal, no recalculation, no audit line
    expect(await db.$transaction((tx) => G.recalcAfterChange(tx, false, user, 'again'), { timeout: 120000 })).toMatchObject({ changed: 0, review: 0 });
    expect(await db.auditLog.count({ where: { field: 'Recalculation (approved)' } })).toBe(1);
    expect(await snapshots()).toBe(s0);
  });
});
