// Activating a structure draft, step E (docs/11-structure-versions-plan.md). The whole flow on an isolated database
// with employees and assignments: draft → Excel import of units and positions → codes → export → employee transfer
// import → preview → activation. Checked: the archived old version is complete and unchanged afterwards, the live
// data follows the draft, ids and the code history stay, assignments end on D-1 and start on D, an employee who
// stays gets no artificial change, blocks (additional assignment, curation, access), the stamp, a rollback at
// several points, a second activation refused, a parallel live save, grading results and snapshots untouched
// (assessments only marked), and a SECOND structure change that freezes and archives the version activated first.

import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';

const user = { id: 1, name: 'Activation test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let D: typeof import('@/core/structure-drafts');
let C: typeof import('@/core/structure-draft-codes');
let T: typeof import('@/core/structure-transfers');
let A: typeof import('@/core/structure-activation');
let I: typeof import('@/server/import/structure-draft');
let P: typeof import('@/core/position-codes');
let K: typeof import('@/core/curation');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const day = (s: string) => new Date(`${s}T00:00:00Z`);
/** What an activation must never touch: results, snapshots, closed periods, employees. */
const untouchable = async () => hash([
  await db.assessmentResult.findMany({ orderBy: { id: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }),
  await db.evaluationPeriod.findMany({ orderBy: { id: 'asc' }, omit: { updatedAt: true } }), await db.employee.findMany({ orderBy: { id: 'asc' }, omit: { updatedAt: true } }),
]);
/** The live structure, codes and assignments (an activation changes them on purpose). */
const liveState = async () => hash([
  await db.orgUnit.findMany({ orderBy: { id: 'asc' }, omit: { updatedAt: true } }), await db.position.findMany({ orderBy: { id: 'asc' }, omit: { updatedAt: true } }),
  await db.positionCodeLedger.findMany({ orderBy: { id: 'asc' } }), await db.unitCodeLedger.findMany({ orderBy: { id: 'asc' } }), await db.unitCodeCounter.findMany({ orderBy: { id: 'asc' } }),
  await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } }), await db.curationAssignment.findMany({ orderBy: { id: 'asc' } }), await db.positionTransfer.findMany({ orderBy: { id: 'asc' } }),
  await db.structureVersion.findMany({ orderBy: { id: 'asc' }, select: { id: true, status: true, frozenAt: true } }), await db.assessment.findMany({ orderBy: { id: 'asc' }, select: { id: true, reviewReason: true } }),
]);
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

describe('activating a structure draft (isolated test database)', () => {
  let v: { id: number };
  let v1: { id: number };
  let unitA: { id: number; code: string | null; name: string }, unitB: { id: number; code: string | null; name: string };
  let kept: { id: number; pcode: string }, keptB: { id: number; pcode: string }, gone: { id: number; pcode: string };
  let emp: Record<string, { id: number }>;
  let asg: Record<string, { id: number }>;
  let untouched0: string;
  let typeCode: string;

  beforeAll(async () => {
    testDb = await useTestDatabase('structure_activation');
    process.env.NEXORA_BUSINESS_DAY = '2027-01-01';
    db = (await import('@/server/db')).db;
    D = await import('@/core/structure-drafts');
    C = await import('@/core/structure-draft-codes');
    T = await import('@/core/structure-transfers');
    A = await import('@/core/structure-activation');
    I = await import('@/server/import/structure-draft');
    P = await import('@/core/position-codes');
    K = await import('@/core/curation');
    await enableTestCoding(db);
    // two coded top units with positions of their own; A has at least two
    const coded = (await db.orgUnit.findMany({ where: { companyId: 1, level: 1, segmentCode: { not: null }, homePositions: { some: {} } }, orderBy: { id: 'asc' }, include: { _count: { select: { homePositions: true } } } }));
    unitA = coded.find((u) => u._count.homePositions >= 2)!;
    unitB = coded.find((u) => u.id !== unitA.id)!;
    kept = await db.position.findFirstOrThrow({ where: { orgUnitId: unitA.id }, orderBy: { id: 'asc' } });
    keptB = await db.position.findFirstOrThrow({ where: { orgUnitId: unitB.id }, orderBy: { id: 'asc' } });
    gone = await db.position.findFirstOrThrow({ where: { orgUnitId: unitA.id, NOT: { id: kept.id } }, orderBy: { id: 'asc' } });
    typeCode = (await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, active: true } })).code;
    const mk = (no: string) => db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'Test', fullName: `Test ${no}` } });
    emp = { stay: await mk('A-1'), stayB: await mk('A-2'), move: await mk('A-3'), first: await mk('A-4'), extra: await mk('A-5') };
    const assign = (e: { id: number }, p: { id: number; orgUnitId?: number | null }, isPrimary = true) => db.employeeAssignment.create({ data: { companyId: 1, employeeId: e.id, positionId: p.id, orgUnitId: (p as { orgUnitId: number }).orgUnitId, startDate: day('2024-03-01'), isPrimary } });
    const full = async (id: number) => db.position.findUniqueOrThrow({ where: { id } });
    asg = { stay: await assign(emp.stay, await full(kept.id)), stayB: await assign(emp.stayB, await full(keptB.id)), move: await assign(emp.move, await full(gone.id)), extra: await assign(emp.extra, await full(kept.id), true) };
    asg.extraAdd = await assign(emp.extra, await full(gone.id), false);
    v1 = (await db.structureVersion.findFirstOrThrow({ where: { companyId: 1, status: 'ACTIVE' } }));
    untouched0 = await untouchable();
  }, 240000);
  afterAll(async () => { delete process.env.NEXORA_BUSINESS_DAY; delete process.env.NEXORA_ACTIVATION_FAIL_AT; await db?.$disconnect(); await testDb?.drop(); });

  it('prepares the draft: Excel units and positions, a moved coded unit, codes, export, transfers', async () => {
    v = await D.createDraft(1, { name: 'Version 2', note: null, from: 'EMPTY' }, user);
    await D.updateDraftInfo(1, v.id, { name: 'Version 2', note: null, effectiveFrom: day('2027-01-01') }, user);
    // A stays (no curation), B moves under A as a section, a new section N with a new sub-unit S under A
    await importDraft(v.id, [
      { type: 'Unit', key: 'A', id: unitA.code!, name: `${unitA.name} (v2)` },
      { type: 'Unit', key: 'B', id: unitB.code!, name: unitB.name, parent: 'A', level: 'SS' },
      { type: 'Unit', key: 'N', name: 'New section', parent: 'A', unitType: typeCode, level: 'SS' },
      { type: 'Unit', key: 'S', name: 'New sub-unit', parent: 'N', unitType: typeCode, level: 'BB' },
      { type: 'Position', key: 'PK', id: kept.pcode, name: 'Kept position', parent: 'A', headcount: '2' },
      { type: 'Position', key: 'PB', id: keptB.pcode, name: 'Kept in B', parent: 'B', headcount: '1' },
      { type: 'Position', key: 'N1', name: 'New one', parent: 'N', reports: 'PK', headcount: '1' },
      { type: 'Position', key: 'N2', name: 'New two', parent: 'S', reports: 'N1', headcount: '1' },
    ]);
    const a = await db.unitVersion.findFirstOrThrow({ where: { versionId: v.id, externalRef: 'A' } });
    const typeId = a.unitTypeId;
    await D.saveUnitRow(1, v.id, { id: a.id, name: a.name, nameEn: null, unitTypeId: typeId, segmentId: a.segmentId, parentRowId: null, externalRef: 'A', orgUnitId: null, curation: 'NONE' }, user);
    const pre = await C.codePreview(1, v.id);
    expect(pre.blocks).toEqual([]);
    await C.issueDraftCodes(1, v.id, user);
    expect((await C.codePreview(1, v.id)).positions.every((l) => l.state === 'VALID')).toBe(true);
    await C.exportRows(1, v.id);
    const rows = await db.positionVersion.findMany({ where: { versionId: v.id } });
    const code = (k: string) => rows.find((r) => r.externalRef === k)!.pcode!;
    expect(await importTransfers(v.id, [{ no: 'A-3', pcode: code('N1') }, { no: 'A-4', pcode: code('N2') }])).toMatchObject({ created: 2 });
  });

  it('the preview lists the changes and the blocks: an additional assignment and a curation of a unit that ends, an access grant', async () => {
    // an open curation assignment and an access grant on a unit that is not continued
    const goneUnit = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, active: true, level: 1, NOT: { id: { in: [unitA.id, unitB.id] } } }, orderBy: { id: 'asc' } });
    const e = await db.employee.create({ data: { companyId: 1, employeeNo: 'HEAD-1', firstName: 'H', lastName: 'H', fullName: 'Head Test' } });
    const head = await K.createHead(1, e.id, null, user);
    const cur = await K.assignUnit(1, { orgUnitId: goneUnit.id, headId: head.id, validFrom: day('2026-11-01'), validTo: null, reason: 'test' }, user);
    const viewer = await db.user.findFirstOrThrow({ where: { email: 'viewer@grading.local' } });
    const grant = await db.userStructureAccess.create({ data: { userId: viewer.id, orgUnitId: goneUnit.id, includeChildren: true } });
    const p = await A.activationPreview(1, v.id);
    expect(p.version.effectiveFrom).toBe('2027-01-01');
    expect(p.units.created.map((u) => u.name).sort()).toEqual(['New section', 'New sub-unit']);
    expect(p.units.continued.find((u) => u.orgUnitId === unitB.id)!.changes).toEqual(expect.arrayContaining(['parent', 'code', 'level']));
    expect(p.pcodeChanges.map((c) => c.positionId).sort()).toEqual([kept.id, keptB.id].sort());
    expect(p.transfers.length).toBe(2);
    expect(p.staying.map((s) => s.employee)).toEqual(expect.arrayContaining(['A-1 Test A-1', 'A-2 Test A-2', 'A-5 Test A-5']));
    const blocks = p.blocks.join(' | ');
    expect(blocks).toMatch(/additional assignment/);
    expect(blocks).toMatch(/curation assignment of ".+" \(a unit not continued\)/);
    expect(blocks).toMatch(/has access to/);
    expect(p.grading.review.length).toBeGreaterThan(0);
    await expect(A.activateDraft(1, v.id, { stamp: p.stamp, gradingAck: true }, user)).rejects.toThrow(/blocked/);
    // the administrator resolves them: the additional assignment ends, the curation ends, the access goes
    await db.employeeAssignment.update({ where: { id: asg.extraAdd.id }, data: { endDate: day('2026-12-31'), status: 'ENDED' } });
    await K.endAssignment(1, cur.id, day('2026-12-31'), 'structure change', user);
    await db.userStructureAccess.delete({ where: { id: grant.id } });
    const q = await A.activationPreview(1, v.id);
    expect(q.blocks).toEqual([]);
  });

  it('the day: only today; a future or past day waits or is refused', async () => {
    process.env.NEXORA_BUSINESS_DAY = '2026-12-31';
    expect((await A.activationPreview(1, v.id)).blocks.join(' ')).toMatch(/has not come yet/);
    process.env.NEXORA_BUSINESS_DAY = '2027-01-02';
    expect((await A.activationPreview(1, v.id)).blocks.join(' ')).toMatch(/in the past/);
    process.env.NEXORA_BUSINESS_DAY = '2027-01-01';
  });

  it('a stale approval, a missing grading approval and a failure at any point change nothing', async () => {
    untouched0 = await untouchable(); // after the curation head's employee made in the previous test
    const s0 = await liveState();
    const p = await A.activationPreview(1, v.id);
    await expect(A.activateDraft(1, v.id, { stamp: p.stamp, gradingAck: false }, user)).rejects.toThrow(/Approve separately/);
    // something changes after the preview
    const detail0 = (await db.position.findUniqueOrThrow({ where: { id: gone.id } })).titleDetail;
    await db.position.update({ where: { id: gone.id }, data: { titleDetail: 'touched' } });
    await expect(A.activateDraft(1, v.id, { stamp: p.stamp, gradingAck: true }, user)).rejects.toThrow(/changed after the preview/);
    await db.position.update({ where: { id: gone.id }, data: { titleDetail: detail0 } });
    for (const point of ['units', 'positions', 'transfers', 'final']) {
      process.env.NEXORA_ACTIVATION_FAIL_AT = point;
      const q = await A.activationPreview(1, v.id);
      const before = await liveState();
      await expect(A.activateDraft(1, v.id, { stamp: q.stamp, gradingAck: true }, user)).rejects.toThrow(`Test failure at ${point}`);
      expect(await liveState()).toBe(before);
    }
    delete process.env.NEXORA_ACTIVATION_FAIL_AT;
    expect((await db.structureVersion.findUniqueOrThrow({ where: { id: v.id } })).status).toBe('DRAFT');
    expect((await db.structureVersion.findUniqueOrThrow({ where: { id: v1.id } })).status).toBe('ACTIVE');
    void s0;
  });

  it('the activation: archive, new live structure, ids and code history, assignments on D-1 / D, review marks, nothing else', async () => {
    const liveUnits0 = await db.orgUnit.findMany({ where: { companyId: 1, deletedAt: null } });
    const livePositions0 = await db.position.findMany({ where: { companyId: 1, deletedAt: null } });
    const p = await A.activationPreview(1, v.id);
    // two approvals at the same time: one activates, the other finds no draft any more
    const both = await Promise.allSettled([A.activateDraft(1, v.id, { stamp: p.stamp, gradingAck: true }, user), A.activateDraft(1, v.id, { stamp: p.stamp, gradingAck: true }, user)]);
    expect(both.filter((x) => x.status === 'fulfilled').length).toBe(1);
    expect(String((both.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason)).toMatch(/Only a draft|blocked|changed after the preview/);
    const counts = (both.find((x) => x.status === 'fulfilled') as PromiseFulfilledResult<Awaited<ReturnType<typeof A.activateDraft>>>).value;
    expect(counts).toMatchObject({ unitsCreated: 2, transfers: 2, codesChanged: 2 });
    // the old version: archived, its full content frozen as it was
    const old = await db.structureVersion.findUniqueOrThrow({ where: { id: v1.id } });
    expect([old.status, old.effectiveTo?.toISOString().slice(0, 10)]).toEqual(['ARCHIVED', '2026-12-31']);
    const frozenUnits = await db.unitVersion.findMany({ where: { versionId: v1.id }, include: { parent: true } });
    expect(frozenUnits.length).toBe(liveUnits0.length);
    const fb = frozenUnits.find((u) => u.orgUnitId === unitB.id)!;
    const lb0 = liveUnits0.find((u) => u.id === unitB.id)!;
    expect([fb.parent?.orgUnitId ?? null, fb.segmentCode, fb.level]).toEqual([lb0.parentId, lb0.segmentCode, lb0.level]);
    expect((await db.positionVersion.findMany({ where: { versionId: v1.id } })).length).toBe(livePositions0.length);
    expect((await db.positionVersion.findFirstOrThrow({ where: { versionId: v1.id, positionId: kept.id } })).pcode).toBe(kept.pcode); // the old (letter) code stays in the archive
    // the new version is active; the live structure follows the draft
    expect((await db.structureVersion.findUniqueOrThrow({ where: { id: v.id } }))).toMatchObject({ status: 'ACTIVE', activationToken: null });
    const b = await db.orgUnit.findUniqueOrThrow({ where: { id: unitB.id } });
    const rowB = await db.unitVersion.findFirstOrThrow({ where: { versionId: v.id, orgUnitId: unitB.id } });
    expect([b.parentId, b.level, b.segmentCode]).toEqual([unitA.id, 2, rowB.segmentCode]);
    const n = await db.unitVersion.findFirstOrThrow({ where: { versionId: v.id, externalRef: 'N' } });
    const s = await db.unitVersion.findFirstOrThrow({ where: { versionId: v.id, externalRef: 'S' } });
    const liveN = await db.orgUnit.findUniqueOrThrow({ where: { id: n.orgUnitId! } });
    expect([liveN.parentId, liveN.validFrom?.toISOString().slice(0, 10), /^OU\d+$/.test(liveN.code ?? '')]).toEqual([unitA.id, '2027-01-01', true]);
    // the counter of the new parent moved to its real id; the next code there continues after the draft's
    const counter = await db.unitCodeCounter.findFirstOrThrow({ where: { companyId: 1, parentKey: liveN.id, segmentId: s.segmentId! } });
    expect(counter.lastCode).toBe(Number(s.segmentCode));
    expect((await db.unitCodeLedger.findFirstOrThrow({ where: { unitVersionId: s.id } })).orgUnitId).toBe(s.orgUnitId);
    // ids and code history: the kept position keeps its id and gets the draft code; the old auto code would be retired
    const k = await db.position.findUniqueOrThrow({ where: { id: kept.id } });
    const rowK = await db.positionVersion.findFirstOrThrow({ where: { versionId: v.id, positionId: kept.id } });
    expect([k.pcode, k.orgUnitId, k.active]).toEqual([rowK.pcode, unitA.id, true]);
    expect((await db.positionCodeLedger.findUniqueOrThrow({ where: { id: rowK.ledgerId! } })).positionId).toBe(kept.id);
    expect(await P.isIssued(db, kept.id)).toBe(true);
    const n1 = await db.positionVersion.findFirstOrThrow({ where: { versionId: v.id, externalRef: 'N1' } });
    const liveN1 = await db.position.findUniqueOrThrow({ where: { id: n1.positionId! } });
    expect([liveN1.pcode, liveN1.orgUnitId, liveN1.reportsToId]).toEqual([n1.pcode, liveN.id, kept.id]);
    expect(await db.positionCodeLedger.count({ where: { code: n1.pcode! } })).toBe(1); // one position per code
    // what is not continued: deactivated on D-1, never deleted
    const g = await db.position.findUniqueOrThrow({ where: { id: gone.id } });
    expect([g.active, g.validTo?.toISOString().slice(0, 10)]).toEqual([false, '2026-12-31']);
    // assignments: the old primary ends on D-1, the new one starts on D; a first one has no old one
    const old3 = await db.employeeAssignment.findUniqueOrThrow({ where: { id: asg.move.id } });
    expect([old3.status, old3.endDate?.toISOString().slice(0, 10)]).toEqual(['ENDED', '2026-12-31']);
    const new3 = await db.employeeAssignment.findFirstOrThrow({ where: { employeeId: emp.move.id, status: 'ACTIVE' } });
    expect([new3.positionId, new3.startDate.toISOString().slice(0, 10), new3.isPrimary, new3.transferId !== null]).toEqual([liveN1.id, '2027-01-01', true, true]);
    expect(await db.employeeAssignment.count({ where: { employeeId: emp.first.id } })).toBe(1);
    // those who stay: the same assignment, no artificial change (B's employee follows B's unit, which kept its id)
    const st = await db.employeeAssignment.findUniqueOrThrow({ where: { id: asg.stay.id } });
    expect([st.status, st.endDate, st.positionId]).toEqual(['ACTIVE', null, kept.id]);
    expect(await db.employeeAssignment.count({ where: { employeeId: emp.stayB.id } })).toBe(1);
    expect(await db.positionTransfer.count({ where: { versionId: v.id, status: 'APPLIED' } })).toBe(2);
    // grading: nothing recalculated; assessments of positions that moved or ended are marked
    expect(await untouchable()).toBe(untouched0);
    expect(await db.assessment.count({ where: { reviewReason: { not: null } } })).toBe(p.grading.review.length);
    // twice: refused, nothing more is written
    const s1 = await liveState();
    await expect(A.activateDraft(1, v.id, { stamp: p.stamp, gradingAck: true }, user)).rejects.toThrow(/Only a draft/);
    expect(await liveState()).toBe(s1);
    // the exceptions were for that transaction only: a coded unit does not move by a plain update now
    await expect(db.orgUnit.update({ where: { id: unitB.id }, data: { parentId: null } })).rejects.toThrow(/coded organisational unit/);
  });

  it('after the activation: the live form issues codes after the draft ones, never the same', async () => {
    const r = await db.$transaction((tx) => P.issuePcode(tx, { companyId: 1, orgUnitId: unitA.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'After activation', orgUnitId: unitA.id, unit1Id: unitA.id } })));
    expect(await db.positionCodeLedger.count({ where: { code: r.code } })).toBe(1);
    expect(r.code).not.toBe((await db.position.findUniqueOrThrow({ where: { id: kept.id } })).pcode);
  });

  it('a second structure change: the version activated from a draft is frozen and archived as well', async () => {
    process.env.NEXORA_BUSINESS_DAY = '2027-03-01';
    const w = await D.createDraft(1, { name: 'Version 3', note: null, from: 'ACTIVE' }, user);
    // the copy holds only what is part of version 2 (not what version 2 ended)
    expect(await db.positionVersion.count({ where: { versionId: w.id, positionId: gone.id } })).toBe(0);
    await D.updateDraftInfo(1, w.id, { name: 'Version 3', note: null, effectiveFrom: day('2027-03-01') }, user);
    const rowN = await db.unitVersion.findFirstOrThrow({ where: { versionId: w.id, name: 'New section' } });
    await D.saveUnitRow(1, w.id, { id: rowN.id, name: 'Renamed section', nameEn: null, unitTypeId: rowN.unitTypeId, segmentId: rowN.segmentId, parentRowId: rowN.parentRowId, externalRef: null, orgUnitId: null }, user);
    // the positions copied from version 2 keep their codes; the one made by the form after the activation too
    const codes = await C.codePreview(1, w.id);
    const open = codes.positions.filter((l) => l.state !== 'VALID');
    if (open.length) await C.issueDraftCodes(1, w.id, user);
    const p = await A.activationPreview(1, w.id);
    expect(p.blocks).toEqual([]);
    // a position saved by the live form at the same time: it waits for the activation, or the activation sees the change
    const [act, form] = await Promise.allSettled([
      A.activateDraft(1, w.id, { stamp: p.stamp, gradingAck: true }, user),
      db.$transaction((tx) => P.issuePcode(tx, { companyId: 1, orgUnitId: unitA.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'Parallel to the activation', orgUnitId: unitA.id, unit1Id: unitA.id } }))),
    ]);
    expect(form.status).toBe('fulfilled');
    if (act.status === 'rejected') {
      expect(String(act.reason)).toMatch(/changed after the preview|changed after the draft/);
      await D.resolveStale(1, w.id, 'position', (form as PromiseFulfilledResult<{ positionId: number }>).value.positionId, 'IGNORE', user).catch(() => undefined);
      const again = await A.activationPreview(1, w.id);
      await A.activateDraft(1, w.id, { stamp: again.stamp, gradingAck: true }, user);
    }
    const code = (form as PromiseFulfilledResult<{ code: string }>).value.code;
    expect(await db.position.count({ where: { companyId: 1, pcode: code } })).toBe(1);
    expect(await db.positionCodeLedger.count({ where: { code } })).toBe(1);
    const v2 = await db.structureVersion.findUniqueOrThrow({ where: { id: v.id } });
    expect([v2.status, v2.effectiveTo?.toISOString().slice(0, 10), v2.frozenAt !== null]).toEqual(['ARCHIVED', '2027-02-28', true]);
    // version 2's rows now show version 2 as it ended: the section with its version-2 name, the form's new position
    const frozenN = await db.unitVersion.findFirstOrThrow({ where: { versionId: v.id, externalRef: 'N' } });
    expect(frozenN.name).toBe('New section');
    expect(await db.positionVersion.count({ where: { versionId: v.id, title: 'After activation' } })).toBe(1);
    expect((await db.orgUnit.findUniqueOrThrow({ where: { id: frozenN.orgUnitId! } })).name).toBe('Renamed section');
    // the archived rows of version 2 are read only, and do not follow later changes
    await expect(db.unitVersion.update({ where: { id: frozenN.id }, data: { name: 'x' } })).rejects.toThrow(/archived or discarded/);
    expect(await untouchable()).toBe(untouched0);
  });
});
