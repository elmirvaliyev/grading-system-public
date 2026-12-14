// Structure archive, step F (docs/11-structure-versions-plan.md §2.8). On an isolated database with employees, curation
// and a restricted user: version 1 is replaced by version 2 (a position moves to another unit with its employee, who
// stays; another employee is transferred), then version 2 by version 3. Checked: what the freeze keeps (lookup names,
// curation head and KK, assignments as recorded — the earlier unit of the employee who stays), the date lookup and an
// unknown start, the employees of a day before and after the change, later live changes (names, lookups, curation,
// assignments) that never reach the archive or its export, the scope applied to the ARCHIVED tree (not today's), write
// guards, reads that write nothing, grading snapshots, and the time of the archive reads.

import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';

const user = { id: 1, name: 'Archive test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let D: typeof import('@/core/structure-drafts');
let C: typeof import('@/core/structure-draft-codes');
let T: typeof import('@/core/structure-transfers');
let A: typeof import('@/core/structure-activation');
let I: typeof import('@/server/import/structure-draft');
let K: typeof import('@/core/curation');
let R: typeof import('@/core/structure-archive');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const FULL = { scope: null, employees: true } as const;
const HEAD = ['Record type', 'External key', 'Existing ID', 'Action', 'Name', 'Name (EN)', 'Parent unit (external key)', 'Reports to (external key)', 'Organisational unit type', 'Coding level', 'Job family', 'Position category', 'Headcount', 'Source row number'];
type L = Partial<Record<'type' | 'key' | 'id' | 'name' | 'parent' | 'reports' | 'unitType' | 'level' | 'headcount', string>>;
const sheet = (lines: L[]) => ({ headers: HEAD, rows: lines.map((l, i) => ({ n: i + 2, c: [l.type ?? '', l.key ?? '', l.id ?? '', '', l.name ?? '', '', l.parent ?? '', l.reports ?? '', l.unitType ?? '', l.level ?? '', '', '', l.headcount ?? '', ''] })) });
const THEAD = ['Employee ID', 'TabelNo', 'Employee (for information)', 'Current assignment ID', 'Current position (for information)', 'Current PCODE (for information)', 'Current structure (for information)', 'Target structure version ID', 'New PCODE', 'Target position version row ID', 'Effective date', 'Reason for the change'];
const tmap = Object.fromEntries(['employeeId', 'employeeNo', 'fullName', 'currentAssignmentId', 'currentPosition', 'currentPcode', 'currentUnit', 'versionId', 'pcode', 'rowId', 'effectiveDate', 'reason'].map((k, i) => [k, i]));

async function importDraft(versionId: number, lines: L[]) {
  const s = sheet(lines);
  const run = await db.importRun.create({ data: { type: I.DRAFT_IMPORT_TYPE, fileName: 'units.xlsx', mode: 'UPDATE', atomic: true, companyId: 1, headers: JSON.stringify(s.headers), mapping: JSON.stringify(I.draftAutoMap(s.headers)), staged: JSON.stringify(s.rows), rowsRead: s.rows.length, userName: 't', result: JSON.stringify({ structureVersionId: versionId }) } });
  const p = await I.planDraftImport(1, versionId, s, I.draftAutoMap(s.headers));
  expect(p.issues.filter((i) => i.level === 'error').map((i) => i.reason)).toEqual([]);
  return I.commitDraftImport(1, versionId, run.id, D.draftRevision(await db.structureVersion.findUniqueOrThrow({ where: { id: versionId } })), user);
}
async function importTransfers(versionId: number, rows: { no: string; pcode: string }[]) {
  const s = { headers: THEAD, rows: rows.map((r, i) => ({ n: i + 2, c: ['', r.no, '', '', '', '', '', '', r.pcode, '', '', ''] })) };
  const run = await db.importRun.create({ data: { type: T.TRANSFER_IMPORT_TYPE, fileName: 'transfers.xlsx', mode: 'UPDATE', atomic: true, companyId: 1, headers: JSON.stringify(s.headers), mapping: JSON.stringify(tmap), staged: JSON.stringify(s.rows), rowsRead: s.rows.length, userName: 't', result: JSON.stringify({ structureVersionId: versionId }) } });
  return T.commitTransferImport(1, versionId, run.id, D.draftRevision(await db.structureVersion.findUniqueOrThrow({ where: { id: versionId } })), user);
}
async function activate(versionId: number) {
  const p = await A.activationPreview(1, versionId);
  expect(p.blocks).toEqual([]);
  return A.activateDraft(1, versionId, { stamp: p.stamp, gradingAck: true }, user);
}
/** Everything the archive shows of a version: tree, the positions of each unit with employees on a day, the export data. */
async function archiveView(versionId: number, access: { scope: import('@/server/scope').Scope; employees: boolean }, on: string) {
  const tree = (await R.archiveTree(1, versionId, access, on))!;
  const popups = [];
  for (const u of tree.units) popups.push(await R.archivePositions(1, versionId, u.rowId, { children: false, q: '', page: 1, day: on, ...access }));
  const ex = (await R.archiveExport(1, versionId, access))!;
  return { tree, popups, ex: { units: ex.units, positions: ex.positions, assignments: ex.assignments } };
}

describe('structure archive (isolated test database)', () => {
  let v1: { id: number }, v2: { id: number }, v3: { id: number };
  let unitA: { id: number; code: string | null; name: string }, unitB: { id: number; code: string | null; name: string }, unitX: { id: number; name: string };
  let kept: { id: number; pcode: string }, keptB: { id: number; pcode: string }, gone: { id: number; pcode: string };
  let emp: Record<string, { id: number }>, asg: Record<string, { id: number }>;
  let head1: { id: number; code: string }, head2: { id: number; code: string };
  let sm: { id: number };
  let snapshots0: string;
  let v1View: string;

  beforeAll(async () => {
    testDb = await useTestDatabase('structure_archive');
    process.env.NEXORA_BUSINESS_DAY = '2027-01-01';
    db = (await import('@/server/db')).db;
    D = await import('@/core/structure-drafts');
    C = await import('@/core/structure-draft-codes');
    T = await import('@/core/structure-transfers');
    A = await import('@/core/structure-activation');
    I = await import('@/server/import/structure-draft');
    K = await import('@/core/curation');
    R = await import('@/core/structure-archive');
    await enableTestCoding(db);
    const coded = await db.orgUnit.findMany({ where: { companyId: 1, level: 1, segmentCode: { not: null }, homePositions: { some: {} } }, orderBy: { id: 'asc' }, include: { _count: { select: { homePositions: true } } } });
    unitA = coded.find((u) => u._count.homePositions >= 2)!;
    unitB = coded.find((u) => u.id !== unitA.id)!;
    unitX = coded.find((u) => u.id !== unitA.id && u.id !== unitB.id)!;
    kept = await db.position.findFirstOrThrow({ where: { orgUnitId: unitA.id }, orderBy: { id: 'asc' } });
    keptB = await db.position.findFirstOrThrow({ where: { orgUnitId: unitB.id }, orderBy: { id: 'asc' } });
    gone = await db.position.findFirstOrThrow({ where: { orgUnitId: unitA.id, NOT: { id: kept.id } }, orderBy: { id: 'asc' } });
    const mk = (no: string) => db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'Test', fullName: `Test ${no}` } });
    emp = { stay: await mk('R-1'), stayB: await mk('R-2'), move: await mk('R-3'), h1: await mk('H-1'), h2: await mk('H-2') };
    const assign = async (e: { id: number }, positionId: number) => { const p = await db.position.findUniqueOrThrow({ where: { id: positionId } }); return db.employeeAssignment.create({ data: { companyId: 1, employeeId: e.id, positionId, orgUnitId: p.orgUnitId!, startDate: day('2024-03-01') } }); };
    asg = { stay: await assign(emp.stay, kept.id), stayB: await assign(emp.stayB, keptB.id), move: await assign(emp.move, gone.id) };
    // the curation head of A (live, from before version 2)
    head1 = await K.createHead(1, emp.h1.id, null, user);
    head2 = await K.createHead(1, emp.h2.id, null, user);
    await K.assignUnit(1, { orgUnitId: unitA.id, headId: head1.id, validFrom: day('2026-11-01'), validTo: null, reason: 'test' }, user);
    // a restricted user with a grant on A (and its sub-units)
    sm = await db.user.create({ data: { email: 'sm.archive@test.local', name: 'SM archive', role: 'STRUCTURE_MANAGER', passwordHash: 'x' } });
    await db.userStructureAccess.create({ data: { userId: sm.id, orgUnitId: unitA.id, includeChildren: true } });
    v1 = await db.structureVersion.findFirstOrThrow({ where: { companyId: 1, status: 'ACTIVE' } });
    snapshots0 = hash([await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }), await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })]);
  }, 240000);
  afterAll(async () => { delete process.env.NEXORA_BUSINESS_DAY; await db?.$disconnect(); await testDb?.drop(); });

  it('an archive with nothing replaced yet is empty; a day is found only where a version covers it', async () => {
    expect((await R.archiveList(1, FULL)).items).toEqual([]);
    // the initial version: start unknown, no archive — it covers its days as the active one, never an archived one
    expect((await R.versionForDate(1, '2020-01-01', '2027-01-01')).kind).toBe('active');
    expect((await R.versionForDate(1, '2027-05-01', '2027-01-01')).kind).toBe('future');
    expect((await R.versionForDate(1, '2027-02-30', '2027-01-01')).kind).toBe('invalid');
  });

  it('version 2: a position moves to B with its employee (who stays), another employee is transferred, X ends', async () => {
    v2 = await D.createDraft(1, { name: 'Version 2', note: null, from: 'EMPTY' }, user);
    await D.updateDraftInfo(1, v2.id, { name: 'Version 2', note: null, effectiveFrom: day('2027-01-01') }, user);
    const typeCode = (await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, active: true } })).code;
    await importDraft(v2.id, [
      { type: 'Unit', key: 'A', id: unitA.code!, name: unitA.name },
      { type: 'Unit', key: 'B', id: unitB.code!, name: unitB.name, parent: 'A', level: 'SS' },
      { type: 'Unit', key: 'N', name: 'New section', parent: 'A', unitType: typeCode, level: 'SS' },
      { type: 'Position', key: 'PK', id: kept.pcode, name: 'Kept position', parent: 'B', headcount: '2' },
      { type: 'Position', key: 'PB', id: keptB.pcode, name: 'Kept in B', parent: 'B', headcount: '1' },
      { type: 'Position', key: 'N1', name: 'New one', parent: 'N', reports: 'PK', headcount: '1' },
    ]);
    const a = await db.unitVersion.findFirstOrThrow({ where: { versionId: v2.id, externalRef: 'A' } });
    await D.saveUnitRow(1, v2.id, { id: a.id, name: a.name, nameEn: null, unitTypeId: a.unitTypeId, segmentId: a.segmentId, parentRowId: null, externalRef: 'A', orgUnitId: null, curation: head1.id }, user);
    await C.issueDraftCodes(1, v2.id, user);
    await C.exportRows(1, v2.id);
    const n1 = await db.positionVersion.findFirstOrThrow({ where: { versionId: v2.id, externalRef: 'N1' } });
    expect(await importTransfers(v2.id, [{ no: 'R-3', pcode: n1.pcode! }])).toMatchObject({ created: 1 });
    const counts = await activate(v2.id);
    expect(counts).toMatchObject({ transfers: 1, assignmentsFollowed: 1 });
  });

  it('the freeze kept the lookup names, curation head and KK, and the assignments as recorded', async () => {
    const old = await db.structureVersion.findUniqueOrThrow({ where: { id: v1.id } });
    expect([old.status, old.frozenDetail, old.effectiveFrom, old.effectiveTo?.toISOString().slice(0, 10)]).toEqual(['ARCHIVED', true, null, '2026-12-31']);
    const rowA = await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: unitA.id } });
    const liveA = await db.orgUnit.findUniqueOrThrow({ where: { id: unitA.id }, include: { unitType: true, segment: true } });
    expect([rowA.typeNameAz, rowA.segmentNameAz, rowA.frozenKk, rowA.frozenHeadId]).toEqual([liveA.unitType?.nameAz ?? null, liveA.segment?.nameAz ?? null, head1.code, head1.id]);
    // B was a top unit without curation in version 1: KK 00
    expect((await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: unitB.id } })).frozenKk).toBe('00');
    // the employee who stays: today's assignment follows the moved position (B), the frozen one keeps A
    const live = await db.employeeAssignment.findUniqueOrThrow({ where: { id: asg.stay.id } });
    expect([live.orgUnitId, live.status, live.positionId]).toEqual([unitB.id, 'ACTIVE', kept.id]);
    const frozen = await db.assignmentVersion.findFirstOrThrow({ where: { versionId: v1.id, assignmentId: asg.stay.id }, include: { unitRow: true, positionRow: { include: { unit: true } } } });
    expect([frozen.orgUnitId, frozen.unitRow?.orgUnitId, frozen.positionRow?.unit?.orgUnitId, frozen.positionRow?.pcode]).toEqual([unitA.id, unitA.id, unitA.id, kept.pcode]);
    expect(await db.assignmentVersion.count({ where: { versionId: v1.id } })).toBe(3);
  });

  it('employee history: before the change in the archived old structure, after it in the new one', async () => {
    const rowA = await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: unitA.id } });
    const rowB = await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: unitB.id } });
    // the day before: under A in version 1 (with the employee transferred on D, who was still on his old position)
    const inA = (await R.archivePositions(1, v1.id, rowA.id, { children: false, q: '', page: 1, day: '2026-12-31', ...FULL }))!;
    const people = inA.items.flatMap((p) => (p.employees ?? []).map((e) => `${p.positionId}:${e.employeeNo}`));
    expect(people.sort()).toEqual([`${gone.id}:R-3`, `${kept.id}:R-1`].sort());
    const inB = (await R.archivePositions(1, v1.id, rowB.id, { children: false, q: '', page: 1, day: '2026-12-31', ...FULL }))!;
    expect(inB.items.flatMap((p) => (p.employees ?? []).map((e) => e.employeeNo))).toEqual(['R-2']);
    const tree = (await R.archiveTree(1, v1.id, FULL, '2026-12-31'))!;
    expect(tree.units.find((u) => u.rowId === rowA.id)!.employees).toBe(2);
    // a day outside the version is not used: its last day is shown, and said so
    const after = (await R.archiveTree(1, v1.id, FULL, '2027-01-05'))!;
    expect([after.day, after.outside]).toEqual(['2026-12-31', true]);
    // the day of the change: the live structure (version 2) — the employee who stays is under B there
    expect((await R.versionForDate(1, '2027-01-01', '2027-01-01')).kind).toBe('active');
    const m = await R.versionForDate(1, '2026-06-01', '2027-01-01');
    expect(m).toMatchObject({ kind: 'archived', startUnknown: true });
    expect((await db.employeeAssignment.findFirstOrThrow({ where: { employeeId: emp.stay.id, status: 'ACTIVE' } })).orgUnitId).toBe(unitB.id);
    expect((await db.employeeAssignment.findFirstOrThrow({ where: { employeeId: emp.move.id, status: 'ACTIVE' } })).startDate.toISOString().slice(0, 10)).toBe('2027-01-01');
  });

  it('the scope is today\'s grants applied to the ARCHIVED tree, not to today\'s tree', async () => {
    const scope = await (await import('@/server/scope')).resolveScope(sm.id, 'STRUCTURE');
    // today B is under A, so the user sees B live …
    expect(scope!.unitIds.has(unitB.id)).toBe(true);
    // … but in version 1 B was not under A: not visible there, nor its positions or employees
    const tree = (await R.archiveTree(1, v1.id, { scope, employees: true }, '2026-12-31'))!;
    expect(tree.units.map((u) => u.orgUnitId)).toContain(unitA.id);
    expect(tree.units.map((u) => u.orgUnitId)).not.toContain(unitB.id);
    const rowB = await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: unitB.id } });
    expect(await R.archivePositions(1, v1.id, rowB.id, { children: false, q: '', page: 1, day: null, scope, employees: true })).toBeNull();
    const ex = (await R.archiveExport(1, v1.id, { scope, employees: true }))!;
    expect(ex.positions.some((p) => p.positionId === keptB.id)).toBe(false);
    expect(ex.assignments!.map((a) => a.employeeId)).not.toContain(emp.stayB.id);
    const list = (await R.archiveList(1, { scope, employees: true })).items.find((i) => i.version.id === v1.id)!;
    expect([list.units, list.positions]).toEqual([tree.totals.units, tree.totals.positions]);
    // without a grant on X nothing of X; a current grant on the ended unit X opens X in version 1 — nothing else
    const rowX = await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: unitX.id } });
    expect(await R.archivePositions(1, v1.id, rowX.id, { children: false, q: '', page: 1, day: null, scope, employees: true })).toBeNull();
    const gx = await db.userStructureAccess.create({ data: { userId: sm.id, orgUnitId: unitX.id, includeChildren: true } });
    const withX = await (await import('@/server/scope')).resolveScope(sm.id, 'STRUCTURE');
    expect(await R.archivePositions(1, v1.id, rowX.id, { children: false, q: '', page: 1, day: null, scope: withX, employees: true })).not.toBeNull();
    const ids = (await R.archiveTree(1, v1.id, { scope: withX, employees: true }))!.units.map((u) => u.orgUnitId);
    expect([ids.includes(unitX.id), ids.includes(unitB.id)]).toEqual([true, false]);
    await db.userStructureAccess.delete({ where: { id: gx.id } });
    // a past curation head gets nothing by it: head1's employee has no account and no grant — the archive is by grant only
    expect(R.archiveScope({ unitIds: new Set(), grants: [] }, await db.unitVersion.findMany({ where: { versionId: v1.id } }))!.size).toBe(0);
    // no employee right: no employees, no head names
    const plain = (await R.archiveTree(1, v1.id, { scope: null, employees: false }, '2026-12-31'))!;
    expect(plain.units.every((u) => u.employees === null && u.head === null)).toBe(true);
    // another company: not found
    expect(await R.archiveTree(2, v1.id, FULL)).toBeNull();
  });

  it('later live changes never reach the archive or its export: names, lookups, curation, assignments', async () => {
    v1View = hash(await archiveView(v1.id, FULL, '2026-12-31'));
    const audit0 = await db.auditLog.count();
    // reading changes nothing (not even the audit)
    await archiveView(v1.id, FULL, '2026-12-31');
    await R.archiveList(1, FULL);
    expect(await db.auditLog.count()).toBe(audit0);
    const liveA = await db.orgUnit.findUniqueOrThrow({ where: { id: unitA.id } });
    await db.orgUnit.update({ where: { id: unitA.id }, data: { name: `${liveA.name} (renamed)` } });
    await db.position.update({ where: { id: kept.id }, data: { title: 'Renamed position', headcount: 9 } });
    if (liveA.unitTypeId) await db.organisationalUnitType.update({ where: { id: liveA.unitTypeId }, data: { nameAz: 'Dəyişdirilmiş növ', nameEn: 'Renamed type' } });
    if (liveA.segmentId) await db.codeSegment.update({ where: { id: liveA.segmentId }, data: { nameAz: 'Dəyişdirilmiş pillə' } });
    // another curation head for A from February
    const cur = await db.curationAssignment.findFirstOrThrow({ where: { orgUnitId: unitA.id, validTo: null } });
    await K.endAssignment(1, cur.id, day('2027-01-31'), 'test', user);
    await K.assignUnit(1, { orgUnitId: unitA.id, headId: head2.id, validFrom: day('2027-02-01'), validTo: null, reason: 'test' }, user);
    // the employee who stayed leaves
    await db.employeeAssignment.update({ where: { id: asg.stay.id }, data: { endDate: day('2027-01-20'), status: 'ENDED' } });
    expect(hash(await archiveView(v1.id, FULL, '2026-12-31'))).toBe(v1View);
  });

  it('write guards: archived rows, frozen assignments and frozen details are written only by the freeze', async () => {
    const rowA = await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: unitA.id } });
    await expect(db.unitVersion.update({ where: { id: rowA.id }, data: { frozenKk: '99' } })).rejects.toThrow();
    const fa = await db.assignmentVersion.findFirstOrThrow({ where: { versionId: v1.id } });
    await expect(db.assignmentVersion.update({ where: { id: fa.id }, data: { orgUnitId: unitB.id } })).rejects.toThrow(/archived or discarded|only when/);
    await expect(db.assignmentVersion.delete({ where: { id: fa.id } })).rejects.toThrow(/archived or discarded/);
    // a draft takes no frozen details and no frozen assignments
    const w = await D.createDraft(1, { name: 'Guard draft', note: null, from: 'EMPTY' }, user);
    const row = await db.unitVersion.create({ data: { companyId: 1, versionId: w.id, draftKey: 'G1', name: 'g', type: 'x', level: 1, matchBasis: 'NEW' } });
    await expect(db.unitVersion.update({ where: { id: row.id }, data: { frozenKk: '01' } })).rejects.toThrow(/only by the freeze/);
    await expect(db.assignmentVersion.create({ data: { companyId: 1, versionId: w.id, assignmentId: asg.stayB.id, employeeId: emp.stayB.id, positionId: keptB.id, orgUnitId: unitB.id, startDate: day('2024-03-01'), isPrimary: true, status: 'ACTIVE' } })).rejects.toThrow(/only when their structure version is frozen/);
    const active = await db.structureVersion.findFirstOrThrow({ where: { companyId: 1, status: 'ACTIVE' } });
    await expect(db.structureVersion.update({ where: { id: active.id }, data: { frozenDetail: true } })).rejects.toThrow(/written once, by the freeze/);
    await D.discardDraft(1, w.id, 'test', user);
  });

  it('a second change: version 2 is archived with its own days, details and assignments; version 1 stays as it was', async () => {
    process.env.NEXORA_BUSINESS_DAY = '2027-03-01';
    v3 = await D.createDraft(1, { name: 'Version 3', note: null, from: 'ACTIVE' }, user);
    await D.updateDraftInfo(1, v3.id, { name: 'Version 3', note: null, effectiveFrom: day('2027-03-01') }, user);
    if ((await C.codePreview(1, v3.id)).positions.some((l) => l.state !== 'VALID')) await C.issueDraftCodes(1, v3.id, user);
    await activate(v3.id);
    const two = await db.structureVersion.findUniqueOrThrow({ where: { id: v2.id } });
    expect([two.status, two.frozenDetail, two.effectiveFrom?.toISOString().slice(0, 10), two.effectiveTo?.toISOString().slice(0, 10)]).toEqual(['ARCHIVED', true, '2027-01-01', '2027-02-28']);
    // its assignments: the transfer's new one and those who stayed; not the one that ended before it began
    const frozen = await db.assignmentVersion.findMany({ where: { versionId: v2.id } });
    expect(frozen.some((a) => a.assignmentId === asg.move.id)).toBe(false);
    expect(frozen.some((a) => a.employeeId === emp.move.id && a.startDate.toISOString().slice(0, 10) === '2027-01-01')).toBe(true);
    expect(frozen.find((a) => a.assignmentId === asg.stay.id)?.orgUnitId).toBe(unitB.id);
    // in version 2: the employee who stayed is under B (until he left on 20 January), A's head changes on 1 February —
    // the archive keeps the head of the last day (head2) and says that it is the last day's
    const rowB2 = await db.unitVersion.findFirstOrThrow({ where: { versionId: v2.id, orgUnitId: unitB.id } });
    const inB = (await R.archivePositions(1, v2.id, rowB2.id, { children: false, q: '', page: 1, day: '2027-01-15', ...FULL }))!;
    expect(inB.items.flatMap((p) => (p.employees ?? []).map((e) => e.employeeNo)).sort()).toEqual(['R-1', 'R-2']);
    const late = (await R.archivePositions(1, v2.id, rowB2.id, { children: false, q: '', page: 1, day: '2027-02-15', ...FULL }))!;
    expect(late.items.flatMap((p) => (p.employees ?? []).map((e) => e.employeeNo))).toEqual(['R-2']);
    expect((await db.unitVersion.findFirstOrThrow({ where: { versionId: v2.id, orgUnitId: unitA.id } })).frozenKk).toBe(head2.code);
    // the date lookup: version 2's days are known; version 1's start is not
    expect(await R.versionForDate(1, '2027-01-15', '2027-03-01')).toMatchObject({ kind: 'archived', startUnknown: false, version: { id: v2.id } });
    expect(await R.versionForDate(1, '2026-12-31', '2027-03-01')).toMatchObject({ kind: 'archived', version: { id: v1.id } });
    // the restricted user sees B in version 2 (it was under A then)
    const scope = await (await import('@/server/scope')).resolveScope(sm.id, 'STRUCTURE');
    expect((await R.archiveTree(1, v2.id, { scope, employees: true }))!.units.map((u) => u.orgUnitId)).toContain(unitB.id);
    // version 1 did not change
    expect(hash(await archiveView(v1.id, FULL, '2026-12-31'))).toBe(v1View);
    expect((await R.archiveList(1, FULL)).items.map((i) => i.version.id)).toEqual([v2.id, v1.id]);
  });

  it('grading snapshots and results are untouched; the archive reads are fast enough', async () => {
    expect(hash([await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }), await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })])).toBe(snapshots0);
    const t0 = Date.now();
    await R.archiveList(1, FULL);
    const tree = (await R.archiveTree(1, v1.id, FULL, '2026-12-31'))!;
    const top = tree.units.find((u) => u.depth === 0)!;
    await R.archivePositions(1, v1.id, top.rowId, { children: true, q: '', page: 1, day: '2026-12-31', ...FULL });
    await R.archiveExport(1, v1.id, FULL);
    const ms = Date.now() - t0;
    console.log(`archive reads (list + tree of ${tree.units.length} units / ${tree.totals.positions} positions + popup + export data): ${ms} ms`);
    expect(ms).toBeLessThan(5000);
  });
});
