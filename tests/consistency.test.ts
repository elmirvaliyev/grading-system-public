// Roadmap B0 — text ↔ ID consistency of the shared HR data. Read-only checks: the rules themselves,
// the reference data (must be consistent), deliberately broken examples on a throw-away database,
// company and scope limits, and proof that nothing is written and grading results do not change.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let K: typeof import('@/core/consistency');
let G: typeof import('@/setup/integrity');

const results = async () => (await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => `${r.assessmentId}|${r.totalScore}|${r.grade}|${r.salaryMid}|${r.breakdown}`).join('\n');
const masterData = async () => JSON.stringify([
  await db.position.findMany({ orderBy: { id: 'asc' } }), await db.orgUnit.findMany({ orderBy: { id: 'asc' } }),
  await db.jobCategory.findMany({ orderBy: { id: 'asc' } }), await db.jobFamily.findMany({ orderBy: { id: 'asc' } }),
  await db.organisationalUnitType.findMany({ orderBy: { id: 'asc' } }), await db.auditLog.count(),
]);

beforeAll(async () => {
  testDb = await useTestDatabase('consistency');
  db = (await import('@/server/db')).db;
  [K, G] = await Promise.all([import('@/core/consistency'), import('@/setup/integrity')]);
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('rules', () => {
  const unit = (id: number, level: number, parentId: number | null, o: Partial<{ companyId: number; type: string; unitTypeId: number | null; deletedAt: Date | null }> = {}) =>
    ({ id, companyId: 1, parentId, level, name: `U${id}`, code: `OU${id}`, type: 'Departament', unitTypeId: 1, deletedAt: null, ...o });
  const pos = (o: Partial<Parameters<typeof K.findInconsistencies>[0]['positions'][number]>) =>
    ({ id: 1, companyId: 1, pcode: 'P1', title: 'Title', orgUnitId: 3, unit1Id: 1, unit2Id: 2, unit3Id: 3, positionCategory: 'Mütəxəssis', jobCategoryId: 1, jobFamily: 'Maliyyə', jobFamilyId: 1, ...o });
  const base = {
    units: [unit(1, 1, null), unit(2, 2, 1), unit(3, 3, 2), unit(4, 3, 1), unit(9, 1, null, { companyId: 2, unitTypeId: 2 })],
    unitTypes: [{ id: 1, companyId: 1, code: 'Departament' }, { id: 2, companyId: 2, code: 'Departament' }],
    categories: [{ id: 1, companyId: 1, gradingKey: 'Mütəxəssis', deletedAt: null }, { id: 2, companyId: 2, gradingKey: 'Mütəxəssis', deletedAt: null }, { id: 3, companyId: 1, gradingKey: 'Köhnə', deletedAt: new Date() }],
    families: [{ id: 1, companyId: 1, gradingKey: 'Maliyyə', deletedAt: null }],
  };
  const check = (positions: ReturnType<typeof pos>[], extra: Partial<typeof base> = {}) => K.findInconsistencies({ ...base, ...extra, positions });

  it('a consistent position and unit produce nothing; a level may be skipped (unit 3 directly under unit 1)', () => {
    expect(check([pos({}), pos({ id: 2, orgUnitId: 4, unit1Id: 1, unit2Id: null, unit3Id: 4 })])).toEqual([]);
    expect(check([pos({ positionCategory: '', jobCategoryId: null, jobFamily: '', jobFamilyId: null })])).toEqual([]); // both sides empty is fine
  });
  it('structure chain: empty link, missing / deleted unit, other company, contradiction', () => {
    const kind = (p: ReturnType<typeof pos>, units = base.units) => K.findInconsistencies({ ...base, units, positions: [p] }).map((i) => `${i.relation}:${i.kind}`);
    expect(kind(pos({ orgUnitId: null }))).toEqual(['structure:EMPTY']);
    expect(kind(pos({ unit1Id: null, unit2Id: null, unit3Id: null }))).toEqual(['structure:EMPTY']);
    expect(kind(pos({ unit2Id: 77 }))).toEqual(['structure:MISSING_REF']);
    expect(kind(pos({}), base.units.map((u) => (u.id === 2 ? { ...u, deletedAt: new Date() } : u)))).toEqual(['structure:MISSING_REF']);
    expect(kind(pos({ unit1Id: 9 }))).toEqual(['structure:CROSS_COMPANY']);
    expect(kind(pos({ unit2Id: null }))).toEqual(['structure:MISMATCH']);
    expect(kind(pos({ orgUnitId: 2, unit3Id: 3 }))).toEqual(['structure:MISMATCH']); // home unit is level 2, level 3 must be empty
  });
  it('category and family: empty link, deleted reference, other company, contradiction — exact text, display names ignored', () => {
    const kinds = (p: ReturnType<typeof pos>) => check([p]).map((i) => `${i.relation}:${i.kind}`);
    expect(kinds(pos({ jobCategoryId: null }))).toEqual(['category:EMPTY']);
    expect(kinds(pos({ jobCategoryId: 3, positionCategory: 'Köhnə' }))).toEqual(['category:MISSING_REF']);
    expect(kinds(pos({ jobCategoryId: 2 }))).toEqual(['category:CROSS_COMPANY']);
    expect(kinds(pos({ positionCategory: 'Mütəxəssis ' }))).toEqual(['category:MISMATCH']); // a trailing space changes the score
    expect(kinds(pos({ positionCategory: '' }))).toEqual(['category:EMPTY']);
    expect(kinds(pos({ jobFamily: 'Maliyyə və uçot' }))).toEqual(['family:MISMATCH']);
  });
  it('unit type: empty link, missing reference, other company, contradiction', () => {
    const kinds = (u: ReturnType<typeof unit>) => K.findInconsistencies({ ...base, positions: [], checkUnits: [u] }).map((i) => `${i.relation}:${i.kind}`);
    expect(kinds(unit(5, 1, null, { unitTypeId: null }))).toEqual(['unitType:EMPTY']);
    expect(kinds(unit(5, 1, null, { unitTypeId: 99 }))).toEqual(['unitType:MISSING_REF']);
    expect(kinds(unit(5, 1, null, { unitTypeId: 2 }))).toEqual(['unitType:CROSS_COMPANY']);
    expect(kinds(unit(5, 1, null, { type: 'Şöbə' }))).toEqual(['unitType:MISMATCH']);
    expect(kinds(unit(5, 1, null, { type: '', unitTypeId: null }))).toEqual([]);
  });
});

describe('on the database', () => {
  let before: string, gradingBefore: string;
  it('the reference data is consistent, and checking writes nothing', async () => {
    before = await masterData();
    gradingBefore = await results();
    expect(await K.consistencyReport(null, null)).toEqual([]);
    expect(await K.consistencyReport(1, null)).toEqual([]);
    const { checks } = await G.consistencyChecks();
    expect(checks.every((c) => c.ok && !c.warning)).toBe(true);
    expect(await masterData()).toBe(before);
    expect(await results()).toBe(gradingBefore);
  });

  it('finds deliberately broken records of each kind, within the company and the scope', async () => {
    const [p1, p2, p3, p4] = await db.position.findMany({ where: { unit2Id: { not: null }, unit3Id: null, orgUnitId: { not: null } }, orderBy: { id: 'asc' }, take: 4 });
    const unit = await db.orgUnit.findFirstOrThrow({ where: { level: 1 }, orderBy: { id: 'asc' } });
    const other = await db.company.create({ data: { code: 'OTH', name: 'Other', licensedUsers: 1 } });
    const otherCategory = await db.jobCategory.create({ data: { companyId: other.id, code: 'X', gradingKey: p2.positionCategory, nameAz: p2.positionCategory } });
    const otherType = await db.organisationalUnitType.create({ data: { companyId: other.id, code: unit.type, nameAz: unit.type, nameEn: 'x' } });
    // break them directly in the throw-away database (the application itself would not do this)
    await db.position.update({ where: { id: p1.id }, data: { unit2Id: null } });                      // structure MISMATCH
    await db.position.update({ where: { id: p2.id }, data: { jobCategoryId: otherCategory.id } });    // category CROSS_COMPANY
    await db.position.update({ where: { id: p3.id }, data: { jobFamily: `${p3.jobFamily} (new)` } }); // family MISMATCH
    await db.position.update({ where: { id: p4.id }, data: { orgUnitId: null } });                    // structure EMPTY
    await db.orgUnit.update({ where: { id: unit.id }, data: { unitTypeId: otherType.id } });          // unitType CROSS_COMPANY
    const afterBreak = await masterData();
    const issues = await K.consistencyReport(1, null);
    const key = (i: { relation: string; kind: string; code: string }) => `${i.relation}:${i.kind}:${i.code}`;
    expect(issues.map(key).sort()).toEqual([
      `structure:MISMATCH:${p1.pcode}`, `category:CROSS_COMPANY:${p2.pcode}`, `family:MISMATCH:${p3.pcode}`, `structure:EMPTY:${p4.pcode}`, `unitType:CROSS_COMPANY:${unit.code}`,
    ].sort());
    const family = issues.find((i) => i.relation === 'family')!;
    expect([family.textValue, family.idValue]).toEqual([`${p3.jobFamily} (new)`, p3.jobFamily]);
    // the company's own report excludes another company's records; db:check sees everything
    await db.position.create({ data: { companyId: other.id, pcode: 'OTHER-1', title: 'Other', positionCategory: 'Z' } });
    expect((await K.consistencyReport(1, null)).some((i) => i.code === 'OTHER-1')).toBe(false);
    expect((await K.consistencyReport(null, null)).some((i) => i.code === 'OTHER-1')).toBe(true);
    // a Structure Manager sees exactly what the existing access rule (positionWhere / inScope) lets them see
    const S = await import('@/server/scope');
    const scope = { unitIds: new Set([p2.unit2Id!]), grants: [] };
    const scoped = await K.consistencyReport(1, scope);
    const now = await db.position.findMany({ where: { id: { in: [p1.id, p2.id, p3.id, p4.id] } } });
    const visible = new Set(now.filter((p) => S.inScope(scope, p)).map((p) => p.pcode));
    expect(scoped.filter((i) => i.record === 'position').map((i) => i.code).sort()).toEqual(issues.filter((i) => i.record === 'position' && visible.has(i.code)).map((i) => i.code).sort());
    expect(scoped.some((i) => i.code === p1.pcode)).toBe(visible.has(p1.pcode)); // p1 lost unit2: by the rule it now sits in its unit 1
    expect(scoped.filter((i) => i.record === 'unit').every((i) => scope.unitIds.has(i.id))).toBe(true);
    expect(await K.consistencyReport(1, { unitIds: new Set(), grants: [] })).toEqual([]); // no units, nothing
    // db:check reports warnings, never a failure
    const { checks } = await G.consistencyChecks();
    expect(checks.every((c) => c.ok)).toBe(true);
    expect(checks.filter((c) => c.warning).length).toBeGreaterThan(0);
    // nothing was corrected and no grading result moved
    expect((await masterData()).length).toBeGreaterThan(0);
    expect(await db.position.findUniqueOrThrow({ where: { id: p1.id } })).toMatchObject({ unit2Id: null });
    expect(JSON.parse(await masterData())[0].length).toBe(JSON.parse(afterBreak)[0].length + 1);
    expect(await results()).toBe(gradingBefore);
  });
});
