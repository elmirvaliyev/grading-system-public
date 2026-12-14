// Roadmap B4.5 — automatic PCODE (src/core/position-codes.ts) and the position import in file order
// (src/server/import/engine.ts). Counter under a row lock, ledger, never-reused numbers, limits, the
// prefix of a mapped path (skipped levels 00, no curation KK = 00) and the refusal of a path that is not
// mapped. Isolated test database only; the existing codes and grading results must not move.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { useTestDatabase } from './helpers/database';

const user = { id: 1, name: 'B4.5 codes test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let C: typeof import('@/core/position-codes');
let I: typeof import('@/server/import/engine');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const existingCodes = async (ids?: number[]) => hash(await db.position.findMany({ where: { companyId: 1, ...(ids ? { id: { in: ids } } : {}) }, orderBy: { id: 'asc' }, select: { id: true, pcode: true, title: true, unit1Id: true, unit2Id: true, unit3Id: true, orgUnitId: true, headcount: true } }));
const results = async () => hash(await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, breakdown: true } }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What the form does: issue the code and save the position in one transaction. */
const create = (orgUnitId: number | null, title = 'B4.5 position', companyId = 1, hold = 0) => db.$transaction(async (tx) => {
  const r = await C.issuePcode(tx, { companyId, orgUnitId, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId, pcode, title, unit1Id: orgUnitId, orgUnitId } }));
  if (hold) await sleep(hold);
  return r;
}, { timeout: 30000 });

async function stage(rows: (string | number | null)[][], mode: 'SKIP' | 'UPDATE' = 'SKIP') {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Import'); rows.forEach((r) => ws.addRow(r));
  const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
  const s = await I.readSheet(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const mapping = I.autoMap(s.headers, await I.fieldsFor('positions'));
  const run = await db.importRun.create({ data: { type: 'positions', fileName: 'b45.xlsx', mode, headers: JSON.stringify(s.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(s.rows), userId: user.id, userName: user.name } });
  return { run, plan: await I.buildPlan({ type: 'positions', mode, allowScored: false, mapping, sheet: s, companyId: 1 }) };
}

describe('automatic PCODE (isolated test database)', () => {
  let codes0: string, results0: string, startIds: number[];
  let seg: Record<string, number>;
  let root: { id: number; code: string | null; name: string }, child: { id: number; code: string | null; name: string };
  const prefixOf = async (unitId: number) => { const r = C.prefixFor(await C.loadCodingContext(db, 1), unitId); if (!r.ok) throw new Error(C.problemText(r.problem)); return r.prefix; };

  beforeAll(async () => {
    testDb = await useTestDatabase('position_codes');
    db = (await import('@/server/db')).db;
    C = await import('@/core/position-codes');
    I = await import('@/server/import/engine');
    codes0 = await existingCodes(); results0 = await results();
    startIds = (await db.position.findMany({ where: { companyId: 1 }, select: { id: true } })).map((x) => x.id);
    root = await db.orgUnit.create({ data: { companyId: 1, name: 'B45 Departament', type: 'Departament', level: 1 } });
    child = await db.orgUnit.create({ data: { companyId: 1, name: 'B45 Şöbə', type: 'Şöbə', level: 2, parentId: root.id } });
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('nothing is issued without a scheme, while it is switched off, or for a path that is not mapped', async () => {
    await expect(create(root.id)).rejects.toThrow('no coding scheme');
    const { APPROVED_LEVELS } = await import('@/core/coding');
    await db.codeScheme.create({ data: { companyId: 1, segments: { create: APPROVED_LEVELS.map((l) => ({ ...l })) } } });
    await expect(create(root.id)).rejects.toThrow('not switched on');
    await expect(C.enableAutoPcode(1, user)).rejects.toThrow('No unit has a coding level yet');
    seg = Object.fromEntries((await db.codeSegment.findMany()).map((s) => [s.code, s.id]));
    // only the Departament is mapped: its Şöbə is not — never turned into 00
    await db.orgUnit.update({ where: { id: root.id }, data: { segmentId: seg.DD, segmentCode: '77' } });
    await C.enableAutoPcode(1, user);
    await expect(create(child.id)).rejects.toThrow(`these units on the structure path have no coding level yet: ${child.code ?? `#${child.id}`} B45 Şöbə`);
    expect(await db.positionCodeLedger.count()).toBe(0);
    expect(await db.positionCodeCounter.count()).toBe(0);
  });

  it('a mapped path gives KK DD SS BB AA + VVV: no curation is KK = 00, a missing level is 00', async () => {
    await db.orgUnit.update({ where: { id: child.id }, data: { segmentId: seg.SS, segmentCode: '03' } });
    const a = await create(child.id), b = await create(child.id);
    expect([a.code, b.code]).toEqual(['0077030000001', '0077030000002']);
    expect(a.prefix).toBe('0077030000');
    // a Bölmə directly below the Departament: SS = 00 (a skipped level)
    const section = await db.orgUnit.create({ data: { companyId: 1, name: 'B45 Bölmə', type: 'Bölmə', level: 2, parentId: root.id, segmentId: seg.BB, segmentCode: '05' } });
    expect((await create(section.id)).code).toBe('0077000500001');
    // a position without a unit (for example directly below the director general): every level 00
    expect(C.prefixFor(await C.loadCodingContext(db, 1), null)).toEqual({ ok: true, prefix: '0000000000' });
    const ledger = await db.positionCodeLedger.findFirstOrThrow({ where: { code: a.code } });
    expect([ledger.positionId, ledger.orgUnitId, ledger.prefix, ledger.seq, ledger.source]).toEqual([a.positionId, child.id, '0077030000', 1, 'FORM']);
  });

  it('parallel saves in one prefix wait for each other: no number twice, none lost', async () => {
    const fresh = await db.orgUnit.create({ data: { companyId: 1, name: 'B45 parallel', type: 'Şöbə', level: 2, parentId: root.id, segmentId: seg.SS, segmentCode: '09' } });
    // the first holds its transaction open after taking a number; the others queue on the counter row
    const got = await Promise.all([create(fresh.id, 'p1', 1, 400), sleep(50).then(() => create(fresh.id, 'p2')), sleep(80).then(() => create(fresh.id, 'p3'))]);
    expect(got.map((g) => g.code).sort()).toEqual(['0077090000001', '0077090000002', '0077090000003']);
  });

  it('a rolled-back save gives its number back; deactivated and deleted codes are never issued again', async () => {
    await expect(db.$transaction(async (tx) => {
      await C.issuePcode(tx, { companyId: 1, orgUnitId: child.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'rolled back', orgUnitId: child.id } }));
      throw new Error('save failed later');
    })).rejects.toThrow('save failed later');
    const third = await create(child.id);
    expect(third.code).toBe('0077030000003');
    await db.position.update({ where: { id: third.positionId }, data: { active: false } });
    expect((await create(child.id)).code).toBe('0077030000004');
    await db.position.delete({ where: { id: third.positionId } });
    expect((await create(child.id)).code).toBe('0077030000005');
    const kept = await db.positionCodeLedger.findFirstOrThrow({ where: { code: third.code } });
    expect(kept.positionId).toBeNull(); // the code stays in the history
    await expect(db.positionCodeLedger.delete({ where: { id: kept.id } })).rejects.toThrow(/stays in the history/);
    await expect(db.positionCodeLedger.update({ where: { id: kept.id }, data: { code: '0077030000099' } })).rejects.toThrow(/stays in the history/);
    await expect(db.positionCodeCounter.updateMany({ where: { prefix: '0077030000' }, data: { lastSeq: 1 } })).rejects.toThrow(/only counts up/);
  });

  it('codes that exist already in a prefix are continued; a typed code never takes an issued one', async () => {
    const other = await db.orgUnit.create({ data: { companyId: 1, name: 'B45 continued', type: 'Şöbə', level: 2, parentId: root.id, segmentId: seg.SS, segmentCode: '11' } });
    await db.position.create({ data: { companyId: 1, pcode: '0077110000007', title: 'entered before', orgUnitId: other.id } });
    expect((await create(other.id)).code).toBe('0077110000008');
    expect(C.looksAutomatic('0077110000009')).toBe(true);
    expect(C.looksAutomatic('TMİA00IAM')).toBe(false);
  });

  it('when the numbers of a prefix are used up the save is refused — no longer code, no repeat', async () => {
    const full = await db.orgUnit.create({ data: { companyId: 1, name: 'B45 full', type: 'Şöbə', level: 2, parentId: root.id, segmentId: seg.SS, segmentCode: '12' } });
    await create(full.id);
    await db.positionCodeCounter.update({ where: { companyId_prefix: { companyId: 1, prefix: '0077120000' } }, data: { lastSeq: 999 } });
    const before = await db.position.count();
    await expect(create(full.id)).rejects.toThrow('are used up (999)');
    expect(await db.position.count()).toBe(before);
    const peek = await C.peekNext(db, await C.loadCodingContext(db, 1), '0077120000');
    expect(peek.ok).toBe(false);
  });

  it('companies are apart: own counters and codes; a unit or position of another company is refused', async () => {
    const co = await db.company.create({ data: { name: 'B45 Other', code: 'B45OTHER', status: 'ACTIVE', plan: 'STARTER', licensedUsers: 1 } });
    const { APPROVED_LEVELS } = await import('@/core/coding');
    const s2 = await db.codeScheme.create({ data: { companyId: co.id, enabled: true, segments: { create: APPROVED_LEVELS.map((l) => ({ ...l })) } }, include: { segments: true } });
    const dd = s2.segments.find((x) => x.code === 'DD')!.id, ss = s2.segments.find((x) => x.code === 'SS')!.id;
    const r2 = await db.orgUnit.create({ data: { companyId: co.id, name: 'Other dep', type: 'Departament', level: 1, segmentId: dd, segmentCode: '77' } });
    const c2 = await db.orgUnit.create({ data: { companyId: co.id, name: 'Other div', type: 'Şöbə', level: 2, parentId: r2.id, segmentId: ss, segmentCode: '03' } });
    // the same prefix in another company starts at 001 and may repeat a code of company 1
    expect((await create(c2.id, 'other', co.id)).code).toBe('0077030000001');
    await expect(create(c2.id, 'cross', 1)).rejects.toThrow('was not found in this company');
    const p1 = await db.position.findFirstOrThrow({ where: { companyId: 1, pcode: '0077030000001' } });
    await expect(db.positionCodeLedger.create({ data: { companyId: co.id, code: '0077030000001', prefix: '0077030000', seq: 1, positionId: p1.id, source: 'FORM', issuedBy: 'x' } })).rejects.toThrow(/one company|unique/i);
  });

  it('import: new positions are coded in the order of the rows, per prefix; empty rows count for nothing', async () => {
    const a = await db.orgUnit.create({ data: { companyId: 1, code: 'B45-A', name: 'B45 A', type: 'Şöbə', level: 2, parentId: root.id, segmentId: seg.SS, segmentCode: '21' } });
    const b = await db.orgUnit.create({ data: { companyId: 1, code: 'B45-B', name: 'B45 B', type: 'Şöbə', level: 2, parentId: root.id, segmentId: seg.SS, segmentCode: '22' } });
    const head = ['External key', 'Position title', 'Organisational unit code', 'Headcount'];
    const { run, plan } = await stage([head, ['V-3', 'Zeta role', a.code!, 1], ['V-1', 'Alpha role', b.code!, 2], [null, null, null, null], ['V-2', 'Beta role', a.code!, 1]]);
    expect(plan.counts).toMatchObject({ read: 3, create: 3, error: 0 }); // the empty row is not a row
    // the preview: per prefix in row order — not by title or key; nothing is reserved
    expect(plan.items.map((i) => i.note)).toEqual(['0077210000001', '0077220000001', '0077210000002']);
    expect(await db.positionCodeCounter.count({ where: { prefix: { in: ['0077210000', '0077220000'] } } })).toBe(0);
    // meanwhile a form save takes the first number of A: the import continues after it and reports what it issued
    await create(a.id, 'saved in between');
    const res = await I.commitImport(run.id, user, async () => {});
    expect(res).toMatchObject({ rowsCreated: 3, rejected: false });
    const issued = JSON.parse((await db.importRun.findUniqueOrThrow({ where: { id: run.id } })).result!).codes as { row: number; pcode: string; externalRef: string }[];
    expect(issued.map((c) => [c.row, c.externalRef, c.pcode])).toEqual([[2, 'V-3', '0077210000002'], [3, 'V-1', '0077220000001'], [5, 'V-2', '0077210000003']]);
    const ledger = await db.positionCodeLedger.findMany({ where: { importRunId: run.id }, orderBy: { id: 'asc' } });
    expect(ledger.map((l) => l.source)).toEqual(['IMPORT', 'IMPORT', 'IMPORT']);
  });

  it('import again: the external key finds the positions — updated, never created twice; more headcount or a new title keeps the code', async () => {
    const before = await db.position.count(), ledgerBefore = await db.positionCodeLedger.count();
    const a = await db.orgUnit.findFirstOrThrow({ where: { name: 'B45 A' } }), b = await db.orgUnit.findFirstOrThrow({ where: { name: 'B45 B' } });
    const v3 = await db.position.findFirstOrThrow({ where: { externalRef: 'V-3' } });
    const { run, plan } = await stage([['External key', 'Position title', 'Organisational unit code', 'Headcount'], ['V-3', 'Zeta role (renamed)', a.code!, 5], ['V-1', 'Alpha role', b.code!, 2]], 'UPDATE');
    expect(plan.items.map((i) => i.action)).toEqual(['update', 'update']);
    await I.commitImport(run.id, user, async () => {});
    expect(await db.position.count()).toBe(before);
    expect(await db.positionCodeLedger.count()).toBe(ledgerBefore);
    const after = await db.position.findUniqueOrThrow({ where: { id: v3.id } });
    expect([after.title, after.headcount, after.pcode, after.id]).toEqual(['Zeta role (renamed)', 5, v3.pcode, v3.id]);
  });

  it('import: a typed Pcode for a new position, a row without a key that matches a position, and an error refuse the whole file', async () => {
    const before = await db.position.count(), ledgerBefore = await db.positionCodeLedger.count();
    const a = await db.orgUnit.findFirstOrThrow({ where: { name: 'B45 A' } });
    const v2 = await db.position.findFirstOrThrow({ where: { externalRef: 'V-2' } });
    const { run, plan } = await stage([['Pcode', 'External key', 'Position title', 'Organisational unit code'],
      ['', 'V-9', 'New one', a.code!],
      ['NEW-TYPED', '', 'Typed code', a.code!],
      ['', '', v2.title, a.code!],
      ['', '', 'Twin', a.code!], ['', '', 'Twin', a.code!],
      ['', '', 'Lonely without key', a.code!],
      ['', 'V-10', 'No unit', 'NO-SUCH-UNIT']]);
    const errorOf = (row: number) => plan.issues.find((i) => i.row === row && i.level === 'error');
    expect(plan.items.map((i) => i.action)).toEqual(['create', 'error', 'error', 'create', 'error', 'create', 'error']);
    expect(errorOf(3)!.code).toBe('PCODE_NOT_ALLOWED');
    expect(errorOf(4)!.code).toBe('ROW_AMBIGUOUS');
    expect(errorOf(6)!.reason).toContain('row 5');
    expect(errorOf(8)!.code).toBe('UNIT_NOT_FOUND');
    expect(plan.issues.find((i) => i.row === 7)).toMatchObject({ level: 'warning', code: 'NO_EXTERNAL_KEY' });
    expect(I.autoCoded('positions', plan)).toBe(true);
    const res = await I.commitImport(run.id, user, async () => {});
    expect(res).toMatchObject({ rowsCreated: 0, rejected: true });
    expect(await db.position.count()).toBe(before);
    expect(await db.positionCodeLedger.count()).toBe(ledgerBefore);
  });

  it('import: a failure while saving undoes every row, codes and counters included', async () => {
    const a = await db.orgUnit.findFirstOrThrow({ where: { name: 'B45 A' } });
    const { run } = await stage([['External key', 'Position title', 'Organisational unit code'], ['W-1', 'first', a.code!], ['W-2', 'B45 boom', a.code!]]);
    // only in this throw-away database: the second insert fails after the first row got its code
    await db.$executeRawUnsafe(`CREATE FUNCTION b45_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.title = 'B45 boom' THEN RAISE EXCEPTION 'b45 boom'; END IF; RETURN NEW; END $$`);
    await db.$executeRawUnsafe('CREATE TRIGGER b45_boom BEFORE INSERT ON "Position" FOR EACH ROW EXECUTE FUNCTION b45_boom()');
    const counter = async () => (await db.positionCodeCounter.findUniqueOrThrow({ where: { companyId_prefix: { companyId: 1, prefix: '0077210000' } } })).lastSeq;
    const before = { positions: await db.position.count(), ledger: await db.positionCodeLedger.count(), counter: await counter() };
    await expect(I.commitImport(run.id, user, async () => {})).rejects.toThrow(/Row 3/);
    await db.$executeRawUnsafe('DROP TRIGGER b45_boom ON "Position"');
    await db.$executeRawUnsafe('DROP FUNCTION b45_boom()');
    expect({ positions: await db.position.count(), ledger: await db.positionCodeLedger.count(), counter: await counter() }).toEqual(before);
    expect((await db.importRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('PREVIEW');
  });

  it('existing codes, unit chains and grading results did not move', async () => {
    expect(await existingCodes(startIds)).toBe(codes0);
    expect(await results()).toBe(results0);
  });
});
