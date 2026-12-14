// Roadmap B4.4 foundation — the structure coding model: scheme and levels, a unit's coding level and
// code, curations (docs/09 §2.4–§2.6, §6.0). Database rules and the read-only prefix helpers.
// Isolated test database only; nothing here produces a PCODE.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { useTestDatabase } from './helpers/database';
import { formatPcode, prefixCollisions, prefixOf, type CodedUnit } from '../src/core/coding';

describe('prefix helpers', () => {
  const u = (id: number, parentId: number | null, pos: number | null, code: string | null): CodedUnit => ({ id, parentId, segmentPosition: pos, segmentCode: code });
  it('a missing level is 00; levels may be skipped; the prefix needs every unit above to be mapped', () => {
    const m = new Map([u(1, null, 1, '01'), u(2, 1, 2, '02'), u(3, 2, 3, '02'), u(4, 1, 3, '05'), u(5, null, 2, '07'), u(6, null, null, null), u(7, 6, 3, '01')].map((x) => [x.id, x]));
    expect(prefixOf(3, m)).toEqual({ ok: true, prefix: '0102020000' });   // KK DD SS
    expect(prefixOf(4, m)).toEqual({ ok: true, prefix: '0100050000' });   // a Şöbə directly below the curation
    expect(prefixOf(5, m)).toEqual({ ok: true, prefix: '0007000000' });   // no curation: KK = 00
    expect(prefixOf(7, m)).toMatchObject({ ok: false, problem: 'ANCESTOR_NOT_MAPPED' });
    expect(formatPcode('0102020000002')).toBe('01 | 02 | 02 | 00 | 00 | 002');
  });
  it('per parent and level unique codes give unique prefixes — except below a unit that is not mapped', () => {
    const units = [u(1, null, 1, '01'), u(2, 1, null, null), u(3, 1, null, null), u(4, 2, 3, '03'), u(5, 3, 3, '03'), u(6, 1, 2, '01'), u(7, 1, 3, '01')];
    const r = prefixCollisions(units);
    expect(r.duplicates).toEqual([]);              // DD 01 and SS 01 below the same curation differ: 0101… / 0100 01…
    expect(r.unmappedAbove.sort()).toEqual([4, 5]); // both would be 01 00 03 00 00: their parents A and B are not mapped
  });
});

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
const results = async () => createHash('sha256').update(JSON.stringify(await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, breakdown: true, calculatedAt: true } }))).digest('hex');
const chains = async () => createHash('sha256').update(JSON.stringify(await db.position.findMany({ where: { companyId: 1 }, orderBy: { id: 'asc' }, select: { id: true, unit1Id: true, unit2Id: true, unit3Id: true, orgUnitId: true } }))).digest('hex');

describe('coding model in the database (isolated test database)', () => {
  let r0: string, c0: string;
  let seg: Record<string, number>;
  beforeAll(async () => {
    testDb = await useTestDatabase('structure_coding');
    db = (await import('@/server/db')).db;
    r0 = await results(); c0 = await chains();
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('after the migration nothing is mapped: no scheme, no curation, every unit without a level or code', async () => {
    expect(await db.codeScheme.count()).toBe(0);
    expect(await db.curation.count()).toBe(0);
    expect(await db.orgUnit.count({ where: { OR: [{ segmentId: { not: null } }, { segmentCode: { not: null } }] } })).toBe(0);
  });

  it('a scheme with the five approved levels can be configured per company', async () => {
    const { APPROVED_LEVELS } = await import('@/core/coding');
    const scheme = await db.codeScheme.create({ data: { companyId: 1, segments: { create: APPROVED_LEVELS.map((l) => ({ ...l })) } }, include: { segments: true } });
    seg = Object.fromEntries(scheme.segments.map((s) => [s.code, s.id]));
    expect(scheme.enabled).toBe(false);
    await expect(db.codeSegment.create({ data: { schemeId: scheme.id, position: 6, code: 'x1', nameAz: 'x', nameEn: 'x' } })).rejects.toThrow(/CodeSegment_values_check/);
  });

  it('codes: two digits, never 00, unique per parent and level (roots included); a level needs to be set for a code', async () => {
    const [a, b] = await db.orgUnit.findMany({ where: { level: 1, parentId: null }, orderBy: { id: 'asc' }, take: 2 });
    await expect(db.orgUnit.update({ where: { id: a.id }, data: { segmentId: seg.DD, segmentCode: '00' } })).rejects.toThrow(/segmentCode_check/);
    await expect(db.orgUnit.update({ where: { id: a.id }, data: { segmentId: seg.DD, segmentCode: '1' } })).rejects.toThrow(/segmentCode_check/);
    await expect(db.orgUnit.update({ where: { id: a.id }, data: { segmentCode: '01' } })).rejects.toThrow(/segmentCode_level_check/);
    await db.orgUnit.update({ where: { id: a.id }, data: { segmentId: seg.DD, segmentCode: '01' } });
    await expect(db.orgUnit.update({ where: { id: b.id }, data: { segmentId: seg.DD, segmentCode: '01' } })).rejects.toThrow(/segment_code_unique|Unique constraint/);
    await db.orgUnit.update({ where: { id: b.id }, data: { segmentId: seg.SS, segmentCode: '01' } }); // another level: allowed
    // (B4.4 apply step: a coded unit keeps its level, code and place — undoing it is refused as well)
    await expect(db.orgUnit.update({ where: { id: b.id }, data: { segmentId: null, segmentCode: null } })).rejects.toThrow(/keeps its coding level, code and place/);
    // below one parent, the same code twice on one level is refused; on another level it is fine
    const [c1, c2] = await db.orgUnit.findMany({ where: { parentId: a.id }, orderBy: { id: 'asc' }, take: 2 });
    await db.orgUnit.update({ where: { id: c1.id }, data: { segmentId: seg.SS, segmentCode: '01' } });
    await expect(db.orgUnit.update({ where: { id: c2.id }, data: { segmentId: seg.SS, segmentCode: '01' } })).rejects.toThrow(/segment_code_unique|Unique constraint/);
    await db.orgUnit.update({ where: { id: c2.id }, data: { segmentId: seg.BB, segmentCode: '01' } });   // a Bölmə directly below the Departament (Şöbə skipped)
    const { prefixOf } = await import('@/core/coding');
    const all = await db.orgUnit.findMany({ select: { id: true, parentId: true, segmentCode: true, segment: { select: { position: true } } } });
    const map = new Map(all.map((x) => [x.id, { id: x.id, parentId: x.parentId, segmentCode: x.segmentCode, segmentPosition: x.segment?.position ?? null }]));
    expect(prefixOf(c1.id, map)).toEqual({ ok: true, prefix: '0001010000' });
    expect(prefixOf(c2.id, map)).toEqual({ ok: true, prefix: '0001000100' });
  });

  it('the coding level follows the tree: below the parent’s, above the sub-units’; one company', async () => {
    const parent = await db.orgUnit.findFirstOrThrow({ where: { segmentId: seg.DD } });
    const child = await db.orgUnit.findFirstOrThrow({ where: { parentId: parent.id, segmentId: null } });
    await expect(db.orgUnit.update({ where: { id: child.id }, data: { segmentId: seg.DD, segmentCode: '09' } })).rejects.toThrow(/below the coding level of its parent/);
    await expect(db.orgUnit.update({ where: { id: parent.id }, data: { segmentId: seg.BB } })).rejects.toThrow(/above the coding levels of its sub-units|keeps its coding level, code and place/);
    const other = await db.company.create({ data: { code: 'COD2', name: 'Coding other', licensedUsers: 1 } });
    const foreignScheme = await db.codeScheme.create({ data: { companyId: other.id, segments: { create: [{ position: 3, code: 'SS', nameAz: 'S', nameEn: 'S' }] } }, include: { segments: true } });
    await expect(db.orgUnit.update({ where: { id: child.id }, data: { segmentId: foreignScheme.segments[0].id, segmentCode: '01' } })).rejects.toThrow(/one company/);
    // the existing hierarchy guard still refuses a circle
    await expect(db.orgUnit.update({ where: { id: parent.id }, data: { parentId: child.id } })).rejects.toThrow(/circular|keeps its coding level, code and place/);
  });

  // (changed with the person-based curation of 2026-10-27: a curation is a person with dated assignments —
  // tests/curation.test.ts; the earlier unit-based model takes no new rows, KK is never a unit's level)
  it('the earlier curation model takes no new rows; KK is never the coding level of a unit', async () => {
    const top = await db.orgUnit.create({ data: { companyId: 1, name: 'Test kurasiyası', type: 'Rəhbərlik', level: 1, code: 'CUR-T' } });
    await expect(db.curation.create({ data: { companyId: 1, orgUnitId: top.id } })).rejects.toThrow(/curation heads/);
    await expect(db.orgUnit.update({ where: { id: top.id }, data: { segmentId: seg.KK, segmentCode: '01' } })).rejects.toThrow(/code of a curation head/);
    const dep = await db.orgUnit.findFirstOrThrow({ where: { segmentId: seg.DD } });
    expect(dep.parentId).toBeNull();
  });

  it('B3.1 placement refuses a move that breaks the coding order; the 3-level rules stay as they are', async () => {
    const { checkPlacement, lockStructure } = await import('@/core/structure-rules');
    const dd = await db.orgUnit.findFirstOrThrow({ where: { segmentId: seg.DD, children: { none: {} }, homePositions: { none: {} } } }).catch(() => null);
    const bb = await db.orgUnit.findFirstOrThrow({ where: { segmentId: seg.BB } });
    const freshDep = dd ?? await db.orgUnit.create({ data: { companyId: 1, name: 'Coding dep', type: 'Departament', level: 1, segmentId: seg.DD, segmentCode: '42' } });
    // a mapped Departament placed below a Bölmə's parent level: the Bölmə (BB) cannot be a parent of a DD unit
    const r = await db.$transaction(async (tx) => { await lockStructure(tx, 1, 'UPDATE'); return checkPlacement(tx, { companyId: 1, unitId: freshDep.id, level: 2, parentId: bb.id }); });
    expect(r.ok ? 'ok' : r.problem).toMatch(/SEGMENT_ORDER|PARENT_LEVEL|HAS_POSITIONS|CODED/);
    const unmapped = await db.$transaction(async (tx) => checkPlacement(tx, { companyId: 1, unitId: null, level: 4, parentId: null }));
    expect(unmapped).toMatchObject({ ok: false, problem: 'LEVEL_RANGE' }); // still three levels
  });

  it('positions’ structure chains and every grading result are unchanged', async () => {
    expect(await chains()).toBe(c0);
    expect(await results()).toBe(r0);
  });
});
