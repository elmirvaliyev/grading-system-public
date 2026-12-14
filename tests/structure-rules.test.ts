// Roadmap B3.1 — moving a unit or changing its level must not leave positions, assignments or
// structure access behind (src/core/structure-rules.ts). Isolated test database only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let R: typeof import('@/core/structure-rules');
const user = { id: 1, name: 'B3.1 test', companyId: 1 };
const resultsHash = async () => createHash('sha256').update(JSON.stringify(await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, breakdown: true } }))).digest('hex');
const units = async () => JSON.stringify(await db.orgUnit.findMany({ orderBy: { id: 'asc' }, select: { id: true, parentId: true, level: true, name: true, type: true } }));
/** the rule as the structure page runs it: locked, in one transaction, reading only */
const check = (unitId: number | null, level: number, parentId: number | null, companyId = 1) =>
  db.$transaction(async (tx) => { await R.lockStructure(tx, companyId, 'UPDATE'); return R.checkPlacement(tx, { companyId, unitId, level, parentId }); });
const unit = (name: string, level: number, parentId: number | null, type = level === 1 ? 'Departament' : level === 2 ? 'Şöbə' : 'Bölmə', companyId = 1) =>
  db.orgUnit.create({ data: { companyId, name, type, level, parentId, code: `B31-${name.replace(/\W/g, '')}` } });
let resultsBefore: string;

describe('structure integrity (isolated test database)', () => {
  beforeAll(async () => {
    testDb = await useTestDatabase('structure_rules');
    db = (await import('@/server/db')).db;
    R = await import('@/core/structure-rules');
    resultsBefore = await resultsHash();
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('a unit with positions cannot move or change level; positions in its sub-units count too', async () => {
    // a level 2 unit whose level 3 sub-units hold positions, moved below another level 1 unit (level unchanged)
    const top = await db.orgUnit.findFirstOrThrow({ where: { level: 2, children: { some: { homePositions: { some: {} } } } }, orderBy: { id: 'asc' } });
    const other = await db.orgUnit.findFirstOrThrow({ where: { level: 1, id: { not: top.parentId! } }, orderBy: { id: 'asc' } });
    const ids = [top.id, ...(await db.orgUnit.findMany({ where: { parentId: top.id } })).map((u) => u.id)];
    const expected = await db.position.count({ where: { deletedAt: null, OR: [{ unit1Id: { in: ids } }, { unit2Id: { in: ids } }, { unit3Id: { in: ids } }, { orgUnitId: { in: ids } }] } });
    const ownHome = await db.position.count({ where: { orgUnitId: top.id } });
    const r = await check(top.id, 2, other.id);
    expect(r).toMatchObject({ ok: false, problem: 'HAS_POSITIONS', count: expected });
    expect(expected).toBeGreaterThan(ownHome); // the positions homed in its sub-units are counted
    expect(!r.ok && r.reason).toContain(`${expected} position(s)`);
    // a level 2 unit with positions keeps its place too, also when only the level would change
    const div = await db.orgUnit.findFirstOrThrow({ where: { level: 2, homePositions: { some: {} }, children: { none: {} } } });
    expect(await check(div.id, 3, div.parentId)).toMatchObject({ ok: false, problem: 'HAS_POSITIONS' });
    // no move: name/type edits stay possible (the placement is unchanged)
    expect(await check(div.id, div.level, div.parentId)).toEqual({ ok: true, moved: false });
  });

  it('a unit without dependants moves; wrong level, circular placement, sub-unit levels and another company are refused', async () => {
    const a = await unit('B31 A', 1, null), b = await unit('B31 B', 1, null);
    const c = await unit('B31 C', 2, a.id), d = await unit('B31 D', 3, c.id);
    expect(await check(c.id, 2, b.id)).toEqual({ ok: true, moved: true });      // C (with D) to another parent
    expect(await check(d.id, 3, a.id)).toEqual({ ok: true, moved: true });      // level 3 directly under level 1
    expect(await check(a.id, 3, c.id)).toMatchObject({ ok: false, problem: 'CIRCULAR' });   // A below its own sub-unit C
    expect(await check(a.id, 2, b.id)).toMatchObject({ ok: false, problem: 'CHILD_LEVEL' }); // C is on level 2
    expect(await check(c.id, 2, d.id)).toMatchObject({ ok: false, problem: 'PARENT_LEVEL' });
    expect(await check(c.id, 1, a.id)).toMatchObject({ ok: false, problem: 'LEVEL1_NO_PARENT' });
    expect(await check(c.id, 2, null)).toMatchObject({ ok: false, problem: 'PARENT_REQUIRED' });
    expect(await check(c.id, 2, 999999)).toMatchObject({ ok: false, problem: 'PARENT_NOT_FOUND' });
    const co = await db.company.create({ data: { code: 'B31CO', name: 'B3.1 other company', licensedUsers: 1 } });
    const foreign = await unit('B31 foreign', 1, null, 'Departament', co.id);
    expect(await check(c.id, 2, foreign.id)).toMatchObject({ ok: false, problem: 'PARENT_OTHER_COMPANY' });
    expect(await check(null, 2, foreign.id)).toMatchObject({ ok: false, problem: 'PARENT_OTHER_COMPANY' }); // also for a new unit
  });

  it('assignments in the sub-tree and access "with sub-units" on an old or new upper unit block a move', async () => {
    const a = await unit('B31 E', 1, null), b = await unit('B31 F', 1, null), c = await unit('B31 G', 2, a.id);
    const grantee = await db.user.findFirstOrThrow({ where: { email: 'viewer@grading.local' } });
    const grant = await db.userStructureAccess.create({ data: { userId: grantee.id, orgUnitId: b.id, includeChildren: true } });
    expect(await check(c.id, 2, b.id)).toMatchObject({ ok: false, problem: 'ACCESS_CHANGES', count: 1 });
    await db.userStructureAccess.update({ where: { id: grant.id }, data: { includeChildren: false } });
    expect(await check(c.id, 2, b.id)).toEqual({ ok: true, moved: true });      // access to the unit only: unaffected
    const pos = await db.position.findFirstOrThrow({ where: { active: true } });
    const emp = await db.employee.create({ data: { employeeNo: 'B31-1', firstName: 'B', lastName: 'Test', fullName: 'Test B' } });
    await db.employeeAssignment.create({ data: { employeeId: emp.id, positionId: pos.id, orgUnitId: c.id, startDate: new Date('2026-01-01') } });
    expect(await check(c.id, 2, b.id)).toMatchObject({ ok: false, problem: 'HAS_ASSIGNMENTS', count: 1 });
  });

  it('the unit import applies the same rule; a refusal at write time undoes the whole import', async () => {
    const I = await import('@/server/import/engine');
    const stage = async (rows: (string | number)[][]) => {
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Import'); rows.forEach((r) => ws.addRow(r));
      const b = new Uint8Array(await wb.xlsx.writeBuffer());
      const s = await I.readSheet(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
      const mapping = I.autoMap(s.headers, await I.fieldsFor('units'));
      const run = await db.importRun.create({ data: { type: 'units', fileName: 'b31.xlsx', mode: 'UPDATE', allowScored: true, headers: JSON.stringify(s.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(s.rows), userId: user.id, userName: user.name } });
      return { run, plan: await I.buildPlan({ type: 'units', mode: 'UPDATE', allowScored: true, mapping, sheet: s, companyId: 1 }) };
    };
    const head = ['Unit code', 'Name', 'Type', 'Level', 'Parent unit code'];
    // a unit with positions: refused in the preview with the reason of the structure page
    const div = await db.orgUnit.findFirstOrThrow({ where: { level: 2, homePositions: { some: {} } }, include: { parent: true } });
    const other = await db.orgUnit.findFirstOrThrow({ where: { level: 1, id: { not: div.parentId! } } });
    const refused = await stage([head, [div.code!, div.name, div.type, 2, other.code!]]);
    expect(refused.plan.items[0].action).toBe('error');
    const form = await check(div.id, 2, other.id);
    expect(refused.plan.issues[0]).toMatchObject({ code: 'UNIT_HAS_DEPENDANTS', reason: !form.ok ? form.reason : '' });
    // allowed: an empty unit moves through the import as on the page, audited
    const a = await unit('B31 H', 1, null), b = await unit('B31 I', 1, null), c = await unit('B31 J', 2, a.id);
    const ok = await stage([head, [c.code!, c.name, c.type, 2, b.code!]]);
    expect(ok.plan.items[0].action).toBe('update');
    await I.commitImport(ok.run.id, user, async () => {});
    expect((await db.orgUnit.findUniqueOrThrow({ where: { id: c.id } })).parentId).toBe(b.id);
    expect(await db.auditLog.count({ where: { entity: 'Organisational unit', entityId: String(c.id), field: 'parentId' } })).toBe(1);
    // row 1 moves J below K (fine); row 2 moves K below H on level 2 — fine in the preview, but after row 1 K has a
    // level 2 sub-unit: refused while writing, and row 1 is undone with it
    const k = await unit('B31 K', 1, null);
    const before = await units();
    const two = await stage([head, [c.code!, c.name, c.type, 2, k.code!], [k.code!, k.name, k.type, 2, a.code!]]);
    expect(two.plan.items.map((i) => i.action)).toEqual(['update', 'update']);
    await expect(I.commitImport(two.run.id, user, async () => {})).rejects.toThrow('Row 3: The unit has sub-units on this level');
    expect(await units()).toBe(before);
    expect((await db.importRun.findUniqueOrThrow({ where: { id: two.run.id } })).status).toBe('PREVIEW');
  }, 120000);

  it('a position saved while a unit of its chain moves waits for the move and then sees the new structure', async () => {
    const { checkUnitChain, loadChainUnits } = await import('@/core/position-rules');
    const a = await unit('B31 L', 1, null), b = await unit('B31 M', 1, null), c = await unit('B31 N', 2, a.id);
    const order: string[] = [];
    const move = db.$transaction(async (tx) => {
      await R.lockStructure(tx, 1, 'UPDATE');
      const r = await R.checkPlacement(tx, { companyId: 1, unitId: c.id, level: 2, parentId: b.id });
      expect(r).toEqual({ ok: true, moved: true }); // no position yet
      await new Promise((res) => setTimeout(res, 600));
      await tx.orgUnit.update({ where: { id: c.id }, data: { parentId: b.id } });
      order.push('move committed');
    }, { timeout: 20000 });
    await new Promise((res) => setTimeout(res, 150));
    const save = db.$transaction(async (tx) => {
      const chain = { unit1Id: a.id, unit2Id: c.id, unit3Id: null };
      const found = await loadChainUnits(tx, chain); // waits for the move (FOR SHARE)
      order.push('position checked');
      return checkUnitChain(chain, found, 1, null);
    }, { timeout: 20000 });
    const [, result] = await Promise.all([move, save]);
    expect(order).toEqual(['move committed', 'position checked']);
    expect(result).toMatchObject({ ok: false, problem: 'WRONG_PARENT' });
  }, 30000);

  it('grading results are unchanged by all of the above', async () => {
    expect(await resultsHash()).toBe(resultsBefore);
  });
});
