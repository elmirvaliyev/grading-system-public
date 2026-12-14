// Roadmap B2 — the structure rule of a position, shared by the position form and the import:
// existing units only, one chain, the company's own units, no newly assigned inactive unit.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { useTestDatabase } from './helpers/database';
import { checkUnitChain, type ChainUnit } from '../src/core/position-rules';

const u = (id: number, level: number, parentId: number | null, o: Partial<ChainUnit> = {}): ChainUnit => ({ id, companyId: 1, parentId, level, active: true, deletedAt: null, ...o });
const map = (...units: ChainUnit[]) => new Map(units.map((x) => [x.id, x]));
const UNITS = map(u(1, 1, null), u(2, 2, 1), u(3, 3, 2), u(4, 3, 1), u(5, 1, null), u(6, 2, 5), u(7, 2, 1, { active: false }), u(8, 1, null, { companyId: 2 }), u(9, 2, 1, { deletedAt: new Date() }));
const chain = (unit1Id: number | null, unit2Id: number | null = null, unit3Id: number | null = null) => ({ unit1Id, unit2Id, unit3Id });
const problem = (c: ReturnType<typeof chain>, current: ReturnType<typeof chain> | null = null) => { const r = checkUnitChain(c, UNITS, 1, current); return r.ok ? `ok:${r.orgUnitId}` : `${r.field}:${r.problem}`; };

describe('structure rule', () => {
  it('accepts a chain of existing units; the home unit is the deepest one; level 3 may sit directly under level 1', () => {
    expect(problem(chain(1, 2, 3))).toBe('ok:3');
    expect(problem(chain(1, 2))).toBe('ok:2');
    expect(problem(chain(1))).toBe('ok:1');
    expect(problem(chain(1, null, 4))).toBe('ok:4');
  });
  it('refuses a missing level 1, unknown or deleted ids, another company, wrong levels and broken chains', () => {
    expect(problem(chain(null, 2))).toBe('unit1Id:REQUIRED');
    expect(problem(chain(99))).toBe('unit1Id:NOT_FOUND');
    expect(problem(chain(1, 9))).toBe('unit2Id:NOT_FOUND');             // soft-deleted
    expect(problem(chain(8))).toBe('unit1Id:OTHER_COMPANY');
    expect(problem(chain(2))).toBe('unit1Id:WRONG_LEVEL');              // a level 2 unit in the level 1 slot
    expect(problem(chain(1, 6))).toBe('unit2Id:WRONG_PARENT');          // unit 6 is below unit 5, not unit 1
    expect(problem(chain(1, 2, 4))).toBe('unit3Id:WRONG_PARENT');       // unit 4 is directly under unit 1, not under unit 2
    expect(problem(chain(5, null, 3))).toBe('unit3Id:WRONG_PARENT');
  });
  it('an inactive unit cannot be newly assigned, but a position that already sits on it keeps it', () => {
    expect(problem(chain(1, 7))).toBe('unit2Id:INACTIVE');
    expect(problem(chain(1, 7), chain(1, 7))).toBe('ok:7');
    expect(problem(chain(1, 7), chain(1, 2))).toBe('unit2Id:INACTIVE');
  });
});

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let I: typeof import('@/server/import/engine');
const sheet = async (rows: (string | number)[][]) => {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Import'); rows.forEach((r) => ws.addRow(r));
  const b = new Uint8Array(await wb.xlsx.writeBuffer()); return I.readSheet(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
};
const plan = async (rows: (string | number)[][], mode: 'SKIP' | 'UPDATE' = 'SKIP') => { const s = await sheet(rows); return I.buildPlan({ type: 'positions', mode, allowScored: true, mapping: I.autoMap(s.headers, await I.fieldsFor('positions')), sheet: s, companyId: 1 }); };

describe('the import applies the same rule', () => {
  beforeAll(async () => {
    testDb = await useTestDatabase('position_rules');
    db = (await import('@/server/db')).db;
    I = await import('@/server/import/engine');
  });
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });
  it('refuses a newly assigned inactive unit with the same reason as the form, keeps it for a position already on it, creates nothing', async () => {
    const target = await db.position.findFirstOrThrow({ where: { active: true, unit2Id: { not: null }, unit3Id: null }, include: { unit1: true, unit2: true }, orderBy: { id: 'asc' } });
    await db.orgUnit.update({ where: { id: target.unit2Id! }, data: { active: false } });
    const unitsBefore = await db.orgUnit.count();
    const fresh = await plan([['External key', 'Position title', 'Organisational unit code'], ['B2-NEW-1', 'New', target.unit2!.code!]]);
    expect(fresh.items[0].action).toBe('error');
    expect(fresh.issues[0]).toMatchObject({ code: 'UNIT_INACTIVE', reason: 'Organisational unit is inactive — choose an active unit' });
    const units = new Map((await db.orgUnit.findMany()).map((x) => [x.id, x]));
    const form = checkUnitChain({ unit1Id: target.unit1Id, unit2Id: target.unit2Id, unit3Id: null }, units, 1, null);
    expect(form.ok ? '' : form.reason).toBe(fresh.issues[0].reason); // one rule, one message
    // the position already on the inactive unit is updated normally
    const kept = await plan([['Pcode', 'Position title', 'Organisational unit code'], [target.pcode, `${target.title} (B2)`, target.unit2!.code!]], 'UPDATE');
    expect(kept.items[0].action).toBe('update');
    expect(await db.orgUnit.count()).toBe(unitsBefore);
    await db.orgUnit.update({ where: { id: target.unit2Id! }, data: { active: true } });
  });
});
