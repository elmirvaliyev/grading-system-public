// Employee transfers to a structure draft, step D (docs/11-structure-versions-plan.md): the template with the current
// primary assignments, the import that finds the target from the PCODE (leading zeros kept), refusals (wrong or
// foreign employee, foreign or not-fixed codes, row id against PCODE, day, current assignment changed, duplicates),
// re-import and correction, out-of-date transfers and previews, a first assignment, untouched additional assignments,
// the completeness (an abolished position without a transfer blocks), headcount as a warning — and no assignment,
// employee or active record changes. Isolated test database only, with employees and assignments made here.

import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';

const user = { id: 1, name: 'Transfer test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let D: typeof import('@/core/structure-drafts');
let C: typeof import('@/core/structure-draft-codes');
let T: typeof import('@/core/structure-transfers');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const live = async () => hash([
  await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } }), await db.employee.findMany({ orderBy: { id: 'asc' } }),
  await db.position.findMany({ orderBy: { id: 'asc' }, select: { id: true, pcode: true, orgUnitId: true, active: true, headcount: true } }),
  await db.positionCodeLedger.findMany({ where: { positionId: { not: null } }, orderBy: { id: 'asc' } }), await db.assessmentResult.findMany({ orderBy: { id: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }),
]);
const D1 = new Date('2027-01-01T00:00:00Z');
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const HEAD = ['Employee ID', 'TabelNo', 'Employee (for information)', 'Current assignment ID', 'Current position (for information)', 'Current PCODE (for information)', 'Current structure (for information)', 'Target structure version ID', 'New PCODE', 'Target position version row ID', 'Effective date', 'Reason for the change'];
type L = Partial<Record<'id' | 'no' | 'cur' | 'ver' | 'pcode' | 'row' | 'date' | 'reason', string>>;
const sheet = (lines: L[]) => ({ headers: HEAD, rows: lines.map((l, i) => ({ n: i + 2, c: [l.id ?? '', l.no ?? '', '', l.cur ?? '', '', '', '', l.ver ?? '', l.pcode ?? '', l.row ?? '', l.date ?? '', l.reason ?? ''] })) });
const mapping = Object.fromEntries(['employeeId', 'employeeNo', 'fullName', 'currentAssignmentId', 'currentPosition', 'currentPcode', 'currentUnit', 'versionId', 'pcode', 'rowId', 'effectiveDate', 'reason'].map((k, i) => [k, i]));

describe('employee transfers to a structure draft (isolated test database)', () => {
  let v: { id: number };
  let emp: Record<string, { id: number; employeeNo: string }>;
  let primary: Record<string, { id: number }>;
  let codeN1: string, codeN2: string, codeKept: string, rowN1: number;
  let live0: string;
  let foreign: { id: number };
  const plan = (lines: L[]) => T.planTransferImport(1, v.id, sheet(lines), mapping);
  const commit = async (lines: L[]) => {
    const s = sheet(lines);
    const run = await db.importRun.create({ data: { type: T.TRANSFER_IMPORT_TYPE, fileName: 't.xlsx', mode: 'UPDATE', atomic: true, companyId: 1, headers: JSON.stringify(s.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(s.rows), rowsRead: s.rows.length, userName: 't', result: JSON.stringify({ structureVersionId: v.id }) } });
    return T.commitTransferImport(1, v.id, run.id, D.draftRevision(await db.structureVersion.findUniqueOrThrow({ where: { id: v.id } })), user);
  };
  const errs = (p: { issues: { level: string; reason: string }[] }) => p.issues.filter((i) => i.level === 'error').map((i) => i.reason).join(' | ');

  beforeAll(async () => {
    testDb = await useTestDatabase('structure_transfers');
    db = (await import('@/server/db')).db;
    D = await import('@/core/structure-drafts');
    C = await import('@/core/structure-draft-codes');
    T = await import('@/core/structure-transfers');
    await enableTestCoding(db);
    const unitA = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, level: 1, segmentCode: { not: null }, homePositions: { some: {} } }, orderBy: { id: 'asc' } });
    const [kept, gone1, gone2] = await db.position.findMany({ where: { companyId: 1, deletedAt: null, NOT: { orgUnitId: unitA.id } }, orderBy: { id: 'asc' }, take: 3 });
    const keptLive = await db.position.findFirstOrThrow({ where: { companyId: 1, orgUnitId: unitA.id, deletedAt: null }, orderBy: { id: 'asc' } });
    void kept;
    // employees: on a continued position, on positions not continued (one with an additional assignment), none, inactive
    const mk = (no: string, active = true) => db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'Test', fullName: `Test ${no}`, active } });
    emp = { stay: await mk('00101'), move: await mk('00102'), extra: await mk('00103'), first: await mk('00104'), off: await mk('00105', false) };
    const assign = (e: { id: number }, p: { id: number; orgUnitId: number | null }, isPrimary = true, start = '2024-03-01') => db.employeeAssignment.create({ data: { companyId: 1, employeeId: e.id, positionId: p.id, orgUnitId: p.orgUnitId!, startDate: day(start), isPrimary } });
    primary = { stay: await assign(emp.stay, keptLive), move: await assign(emp.move, gone1), extra: await assign(emp.extra, gone1) };
    await assign(emp.extra, gone2, false);
    // the draft: unit A kept with one live position and two new ones; nothing else is continued
    v = await D.createDraft(1, { name: 'Transfers', note: null, from: 'EMPTY' }, user);
    await D.updateDraftInfo(1, v.id, { name: 'Transfers', note: null, effectiveFrom: D1 }, user);
    const typeId = (await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, active: true } })).id;
    const u = await D.saveUnitRow(1, v.id, { id: null, name: unitA.name, nameEn: null, unitTypeId: typeId, segmentId: unitA.segmentId, parentRowId: null, externalRef: null, orgUnitId: unitA.id }, user);
    const pos = (title: string, positionId: number | null, headcount = 1) => D.savePositionRow(1, v.id, { id: null, title, titleEn: null, titleDetail: '', unitRowId: u.id, headcount, approvedHeadcount: null, jobFamilyId: null, jobCategoryId: null, reportsToRowId: null, externalRef: null, positionId }, user);
    await pos(keptLive.title, keptLive.id, 1);
    const n1 = await pos('New one', null, 1); rowN1 = n1.id;
    await pos('New two', null, 2);
    await pos('Never staffed', null, 3);
    await C.issueDraftCodes(1, v.id, user);
    const rows = await db.positionVersion.findMany({ where: { versionId: v.id } });
    codeN1 = rows.find((r) => r.title === 'New one')!.pcode!; codeN2 = rows.find((r) => r.title === 'New two')!.pcode!; codeKept = rows.find((r) => r.positionId === keptLive.id)!.pcode!;
    const other = await db.company.create({ data: { code: 'TR2', name: 'Transfer other', licensedUsers: 1 } });
    foreign = await db.employee.create({ data: { companyId: other.id, employeeNo: '00102', firstName: 'x', lastName: 'y', fullName: 'Foreign' } });
    live0 = await live();
  }, 180000);
  afterAll(async () => { await db?.$disconnect(); await testDb?.drop(); });

  it('the template: active employees with their current primary assignment; inactive ones on request; TabelNo and codes as text', async () => {
    const { wb } = await T.transferTemplate(1, v.id, false, (k) => k);
    const ws = wb.worksheets[0];
    const nos = ws.getColumn(2).values.slice(2).map(String);
    expect(nos).toEqual(expect.arrayContaining(['00101', '00102', '00103', '00104']));
    expect(nos).not.toContain('00105');
    const r = ws.getRow(nos.indexOf('00102') + 2);
    expect([r.getCell(2).value, r.getCell(2).numFmt, Number(r.getCell(4).value), Number(r.getCell(8).value), r.getCell(11).value]).toEqual(['00102', '@', primary.move.id, v.id, '2027-01-01']);
    expect(String(wb.worksheets[1].getRow(4).getCell(2).value)).toMatch(/^SV\d+-/);
    // a written and read-back file keeps the leading zeros of TabelNo and PCODE
    ws.getRow(nos.indexOf('00102') + 2).getCell(9).value = codeN1;
    const back = new ExcelJS.Workbook();
    await back.xlsx.load(await wb.xlsx.writeBuffer());
    const { readSheet } = await import('@/server/import/engine');
    const s = await readSheet(await back.xlsx.writeBuffer() as ArrayBuffer);
    const line = s.rows.find((x) => x.c[1] === '00102')!;
    expect(line.c[8]).toBe(codeN1);
    expect((await T.transferTemplate(1, v.id, true, (k) => k)).wb.worksheets[0].getColumn(2).values.slice(2).map(String)).toContain('00105');
  });

  it('import: the target is found from the PCODE alone; the preview shows current and new; nothing changes until saved', async () => {
    const p = await plan([{ no: '00102', pcode: codeN1 }, { no: '00104', pcode: codeN2, reason: 'first' }, { no: '00101' }]);
    expect(errs(p)).toBe('');
    expect(p.counts).toMatchObject({ create: 2, skip: 1, error: 0 });
    const move = p.items.find((i) => i.employeeId === emp.move.id)!;
    expect(move.target).toContain(codeN1);
    expect(move.date).toBe('2027-01-01');
    expect(p.issues.some((i) => i.level === 'warning' && /no primary assignment/.test(i.reason))).toBe(true);
    expect(await db.positionTransfer.count()).toBe(0);
    expect(await live()).toBe(live0);
  });

  it('refusals: wrong or foreign employee, id against TabelNo, codes not fixed in this draft, row id, day, changed assignment, duplicates', async () => {
    const livePcode = (await db.position.findFirstOrThrow({ where: { companyId: 1, deletedAt: null } })).pcode;
    const cases: [L, RegExp][] = [
      [{ no: '99999', pcode: codeN1 }, /No employee of this company has this TabelNo/],
      [{ id: String(foreign.id), pcode: codeN1 }, /No employee of this company has this ID/],
      [{ id: String(emp.stay.id), no: '00102', pcode: codeN1 }, /two different employees/],
      [{ no: '00102', pcode: livePcode }, /active position/],
      [{ no: '00102', pcode: codeN1.replace(/^0+/, '') }, /leading zeros/],
      [{ no: '00102', pcode: '0000000000999' }, /not a position of this draft/],
      [{ no: '00102', pcode: codeN1, row: String(rowN1 + 1) }, /is not the row of PCODE/],
      [{ no: '00102', pcode: codeN1, ver: String(v.id + 100) }, /not this draft/],
      [{ no: '00102', pcode: codeN1, date: '2027-02-01' }, /differs from the effective date/],
      [{ no: '00102', pcode: codeN1, cur: String(primary.stay.id) }, /changed since the file was made/],
    ];
    for (const [l, re] of cases) expect(errs(await plan([l]))).toMatch(re);
    expect(errs(await plan([{ no: '00102', pcode: codeN1 }, { id: String(emp.move.id), pcode: codeN2 }]))).toMatch(/in the file twice/);
    expect(errs(await plan([{ no: '00102', pcode: codeN1, row: String(rowN1), cur: String(primary.move.id), date: '01.01.2027' }]))).toBe('');
    await expect(T.saveTransfer(2, v.id, { employeeId: emp.move.id, pcode: codeN1, reason: 'x' }, user)).rejects.toThrow(/not found/);
    await expect(db.positionTransfer.create({ data: { companyId: 1, versionId: v.id, employeeId: foreign.id, fromStamp: 'NONE', targetRowId: rowN1, targetPcode: codeN1, targetStamp: 'x', effectiveDate: D1, reason: 'x', createdBy: 't' } })).rejects.toThrow(/one company/);
  });

  it('saving, the same file again, a correction file; employees not in the file keep their transfer; no assignment changes', async () => {
    expect(await commit([{ no: '00102', pcode: codeN1 }, { no: '00104', pcode: codeN2 }])).toEqual({ created: 2, updated: 0, unchanged: 0 });
    expect((await plan([{ no: '00102', pcode: codeN1 }, { no: '00104', pcode: codeN2 }])).counts).toMatchObject({ create: 0, update: 0, unchanged: 2 });
    expect(await commit([{ no: '00102', pcode: codeN1 }, { no: '00104', pcode: codeN2 }])).toEqual({ created: 0, updated: 0, unchanged: 2 });
    const fix = await plan([{ no: '00102', pcode: codeN2, reason: 'corrected' }]);
    expect(fix.counts).toMatchObject({ update: 1 });
    expect(fix.items[0].changes).toEqual(expect.arrayContaining(['target', 'reason']));
    expect(fix.untouched).toBe(1);
    await commit([{ no: '00102', pcode: codeN2, reason: 'corrected' }]);
    expect(await db.positionTransfer.count({ where: { versionId: v.id, status: 'PLANNED' } })).toBe(2);
    const first = await db.positionTransfer.findFirstOrThrow({ where: { employeeId: emp.first.id } });
    expect([first.fromAssignmentId, first.fromStamp, first.effectiveDate.toISOString()]).toEqual([null, 'NONE', D1.toISOString()]);
    expect(await live()).toBe(live0);
  });

  it('completeness: a position not continued without a transfer blocks; an additional assignment there blocks; headcount is only a warning', async () => {
    let s = await T.transferSummary(1, v.id);
    expect(s.ending.map((x) => x.e.id)).toEqual([emp.extra.id]);
    expect(s.staying.map((x) => x.e.id)).toEqual([emp.stay.id]);
    expect(s.additionalEnding.length).toBe(1);
    expect(s.blocks.join(' ')).toMatch(/00103.*no transfer/);
    expect(s.vacant.map((p) => p.title)).toEqual(expect.arrayContaining(['New one', 'Never staffed']));
    // three on a position of headcount 2: a warning, saved anyway
    const p = await plan([{ no: '00103', pcode: codeN2 }]);
    expect(errs(p)).toBe('');
    expect(p.issues.some((i) => i.level === 'warning' && /headcount is 2/.test(i.reason))).toBe(true);
    await commit([{ no: '00103', pcode: codeN2 }]);
    s = await T.transferSummary(1, v.id);
    expect(s.ending.length).toBe(0);
    expect(s.over.map((x) => x.title)).toEqual(['New two']);
    expect(await db.employeeAssignment.count({ where: { employeeId: emp.extra.id, isPrimary: false, status: 'ACTIVE' } })).toBe(1); // untouched
    expect(s.blocks.join(' ')).toMatch(/additional assignment/);
  });

  it('out of date: a changed current assignment, a changed day, a changed target; a preview made before a draft change is refused', async () => {
    await db.employeeAssignment.update({ where: { id: primary.move.id }, data: { createdBy: 'touched' } });
    live0 = await live(); // the change made on purpose here
    let s = await T.transferSummary(1, v.id);
    expect(s.stale.map((x) => x.employee.id)).toEqual([emp.move.id]);
    expect(s.stale[0].stale.join(' ')).toMatch(/current primary assignment changed/);
    await T.saveTransfer(1, v.id, { employeeId: emp.move.id, pcode: codeN2, reason: 'corrected' }, user);
    expect((await T.transferSummary(1, v.id)).stale.length).toBe(0);
    await D.updateDraftInfo(1, v.id, { name: 'Transfers', note: null, effectiveFrom: day('2027-02-01') }, user);
    s = await T.transferSummary(1, v.id);
    expect(s.stale.length).toBe(3);
    expect(s.stale[0].stale.join(' ')).toMatch(/effective date of the draft changed/);
    await D.updateDraftInfo(1, v.id, { name: 'Transfers', note: null, effectiveFrom: D1 }, user);
    // the target's headcount changes: its transfers are out of date
    const n2 = await db.positionVersion.findFirstOrThrow({ where: { versionId: v.id, title: 'New two' } });
    await D.savePositionRow(1, v.id, { id: n2.id, title: n2.title, titleEn: null, titleDetail: '', unitRowId: n2.unitRowId, headcount: 5, approvedHeadcount: null, jobFamilyId: null, jobCategoryId: null, reportsToRowId: null, externalRef: null, positionId: null }, user);
    expect((await T.transferSummary(1, v.id)).stale.every((x) => /path, activity or headcount/.test(x.stale.join(' ')))).toBe(true);
    // a preview of a file, then the draft changes: saving it is refused
    const st = sheet([{ no: '00101', pcode: codeKept }]);
    const run = await db.importRun.create({ data: { type: T.TRANSFER_IMPORT_TYPE, fileName: 't.xlsx', mode: 'UPDATE', atomic: true, companyId: 1, headers: JSON.stringify(st.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(st.rows), rowsRead: 1, userName: 't', result: JSON.stringify({ structureVersionId: v.id }) } });
    const rev = D.draftRevision(await db.structureVersion.findUniqueOrThrow({ where: { id: v.id } }));
    await D.updateDraftInfo(1, v.id, { name: 'Transfers (renamed)', note: null }, user);
    await expect(T.commitTransferImport(1, v.id, run.id, rev, user)).rejects.toThrow(/changed after the preview/);
  });

  it('a transfer is cancelled, never deleted; a planned transfer keeps its target in the draft; audit', async () => {
    const t = await db.positionTransfer.findFirstOrThrow({ where: { employeeId: emp.first.id, status: 'PLANNED' } });
    await expect(D.removeRow(1, v.id, 'position', t.targetRowId!, user)).rejects.toThrow(/transfers are planned/);
    await T.cancelTransfer(1, v.id, t.id, user);
    expect((await db.positionTransfer.findUniqueOrThrow({ where: { id: t.id } })).status).toBe('CANCELLED');
    await expect(db.positionTransfer.delete({ where: { id: t.id } })).rejects.toThrow(/cancelled, not deleted/);
    const actions = new Set((await db.auditLog.findMany({ where: { entity: 'Structure draft', action: { startsWith: 'DRAFT_TRANSFER' } } })).map((a) => a.action));
    expect([...actions].sort()).toEqual(['DRAFT_TRANSFER_CANCEL', 'DRAFT_TRANSFER_CREATE', 'DRAFT_TRANSFER_IMPORT', 'DRAFT_TRANSFER_UPDATE']);
    expect(await live()).toBe(live0);
  });
});
