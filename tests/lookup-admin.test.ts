// Roadmap B4.1 (rest): order, AZ/EN descriptions and safe deletion of the reference lists, and the
// core:lookups resource. Isolated test database only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let A: typeof import('@/core/lookup-admin');
let L: typeof import('@/core/lookups');
const user = { id: 1, name: 'B4.1 lookups test', companyId: 1 };
const results = async () => createHash('sha256').update(JSON.stringify(await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, salaryMid: true, breakdown: true, calculatedAt: true } }))).digest('hex');

describe('reference lists: order, descriptions, deletion (isolated test database)', () => {
  let r0: string;
  beforeAll(async () => {
    testDb = await useTestDatabase('lookup_admin');
    db = (await import('@/server/db')).db;
    A = await import('@/core/lookup-admin');
    L = await import('@/core/lookups');
    r0 = await results();
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('the dropdown follows the list order (ties by id); a move is audited and changes no key, code or result', async () => {
    const { loadRefs } = await import('@/core/reference-rules');
    const before = await loadRefs(db, 'family', 1);
    const second = before[1];
    await A.moveListItem(1, 'family', second.id, -1, user);
    const after = await loadRefs(db, 'family', 1);
    expect(after.map((r) => r.id)).toEqual([second.id, before[0].id, ...before.slice(2).map((r) => r.id)]);
    expect(after.find((r) => r.id === second.id)).toMatchObject({ gradingKey: second.gradingKey, code: second.code });
    expect(await db.auditLog.count({ where: { entity: 'Job family', field: 'sortOrder', entityId: { in: [String(second.id), String(before[0].id)] } } })).toBeGreaterThanOrEqual(2);
    // equal order values: stable by id
    await db.jobFamily.updateMany({ where: { id: { in: [before[2].id, before[3].id] } }, data: { sortOrder: 9999 } });
    const tied = (await loadRefs(db, 'family', 1)).filter((r) => r.id === before[2].id || r.id === before[3].id).map((r) => r.id);
    expect(tied).toEqual([before[2].id, before[3].id].sort((a, b) => a - b));
    // unit types and lookup values use the same move
    const types = await loadRefs(db, 'unitType', 1);
    await A.moveListItem(1, 'unitType', types[1].id, -1, user);
    expect((await loadRefs(db, 'unitType', 1))[0].id).toBe(types[1].id);
    expect(await results()).toBe(r0);
  });

  it('AZ/EN descriptions are stored and audited; key and result unchanged', async () => {
    const fam = await db.jobFamily.findFirstOrThrow({ where: { positions: { some: {} } }, orderBy: { id: 'asc' } });
    await L.saveJobRef(1, 'family', fam.id, { nameAz: fam.nameAz, nameEn: fam.nameEn, active: true, descriptionAz: 'B4.1 təsvir', descriptionEn: 'B4.1 description' }, user);
    const after = await db.jobFamily.findUniqueOrThrow({ where: { id: fam.id } });
    expect([after.descriptionAz, after.descriptionEn, after.gradingKey]).toEqual(['B4.1 təsvir', 'B4.1 description', fam.gradingKey]);
    expect(await db.auditLog.count({ where: { entity: 'Job family', entityId: String(fam.id), field: { in: ['descriptionAz', 'descriptionEn'] } } })).toBe(2);
    const type = await db.organisationalUnitType.findFirstOrThrow({ orderBy: { id: 'asc' } });
    await L.saveUnitType(1, type.id, { code: 'ignored', nameAz: type.nameAz, nameEn: type.nameEn, sortOrder: null, active: true, descriptionAz: 'Növ təsviri', descriptionEn: 'Type description' }, user);
    expect((await db.organisationalUnitType.findUniqueOrThrow({ where: { id: type.id } })).descriptionEn).toBe('Type description');
    expect(await results()).toBe(r0);
  });

  it('an entry nothing uses is deleted (audited); used ones are refused with the reason — also without a foreign key', async () => {
    // unused: deleted
    const fresh = await L.createJobRef(1, 'family', { nameAz: 'B4.1 silinəcək', nameEn: null }, user);
    await A.deleteListItem(1, 'family', fresh.id, user);
    expect(await db.jobFamily.findUnique({ where: { id: fresh.id } })).toBeNull();
    expect(await db.auditLog.count({ where: { entity: 'Job family', entityId: String(fresh.id), action: 'DELETE' } })).toBe(1);
    // used by positions
    const used = await db.jobFamily.findFirstOrThrow({ where: { positions: { some: {} } } });
    await expect(A.deleteListItem(1, 'family', used.id, user)).rejects.toThrow(/position\(s\) refer to it/);
    // used only by a grading model: an option label that no entry had (the engine compares case-folded)
    const option = await db.factorOption.findFirstOrThrow({ where: { factor: { attributeKey: 'job_family' } }, orderBy: { id: 'asc' } });
    const taken = new Set((await db.jobFamily.findMany()).map((f) => f.gradingKey.toUpperCase()));
    const free = (await db.factorOption.findMany({ where: { factor: { attributeKey: 'job_family' } } })).find((o) => !taken.has(o.label.toUpperCase())) ?? option;
    const modelOnly = await L.createJobRef(1, 'family', { nameAz: `B4.1 ${free.label}`, nameEn: null, gradingKey: free.label.toLowerCase() }, user);
    await expect(A.deleteListItem(1, 'family', modelOnly.id, user)).rejects.toThrow(/option\(s\) of a grading model use its grading key/);
    // unit type: used by units; another named only in a formula of a model version
    const typeWithUnits = await db.organisationalUnitType.findFirstOrThrow({ where: { units: { some: {} } } });
    await expect(A.deleteListItem(1, 'unitType', typeWithUnits.id, user)).rejects.toThrow(/organisational unit\(s\) refer to it/);
    await L.saveUnitType(1, null, { code: 'B41 düstur növü', nameAz: 'B41 düstur növü', nameEn: 'B41 formula type', sortOrder: null, active: true }, user);
    const formulaType = await db.organisationalUnitType.findFirstOrThrow({ where: { code: 'B41 düstur növü' } });
    const draft = await db.factor.findFirstOrThrow({ where: { modelVersion: { status: 'DRAFT' }, sourceType: 'FORMULA' } });
    await db.factor.update({ where: { id: draft.id }, data: { formula: `IF(unit1_type = "B41 düstur növü", 1, 0)` } });
    await expect(A.deleteListItem(1, 'unitType', formulaType.id, user)).rejects.toThrow(/formula\(s\) of a grading model name it/);
    await db.factor.update({ where: { id: draft.id }, data: { formula: draft.formula } });
    await A.deleteListItem(1, 'unitType', formulaType.id, user); // no longer named: deleted
    // lookup values: system value, parent of a child value, value used by an employee
    const sys = await db.lookupValue.findFirstOrThrow({ where: { isSystem: true } });
    await expect(A.deleteListItem(1, 'value', sys.id, user)).rejects.toThrow(/the application relies on this value/);
    const country = await L.createLookupType(1, { code: 'B41_COUNTRY', nameAz: 'Ölkə', nameEn: 'Country', parentTypeId: null }, user);
    const city = await L.createLookupType(1, { code: 'B41_CITY', nameAz: 'Şəhər', nameEn: 'City', parentTypeId: country.id }, user);
    const az = await L.saveLookupValue(1, country.id, null, { code: 'AZ', labelAz: 'Azərbaycan', labelEn: 'Azerbaijan', sortOrder: null, parentValueId: null, active: true, metadataJson: null }, user);
    await L.saveLookupValue(1, city.id, null, { code: 'BAKU', labelAz: 'Bakı', labelEn: 'Baku', sortOrder: null, parentValueId: az.id, active: true, metadataJson: null }, user);
    await expect(A.deleteListItem(1, 'value', az.id, user)).rejects.toThrow(/value\(s\) of a child list point to it/);
    const gender = await db.lookupValue.findFirstOrThrow({ where: { type: { code: 'GENDER' }, isSystem: false } }).catch(() => null);
    if (gender) {
      await db.employee.create({ data: { employeeNo: 'B41-E', firstName: 'B', lastName: 'Test', fullName: 'Test B', genderId: gender.id } });
      await expect(A.deleteListItem(1, 'value', gender.id, user)).rejects.toThrow(/employee\(s\) use it/);
    }
    // a deactivated value stays on its records and leaves the choices
    const choices = await L.lookupChoices(1, 'B41_COUNTRY');
    await L.saveLookupValue(1, country.id, az.id, { code: 'AZ', labelAz: 'Azərbaycan', labelEn: 'Azerbaijan', sortOrder: null, parentValueId: null, active: false, metadataJson: null }, user);
    expect(choices.map((c) => c.id)).toContain(az.id);
    expect((await L.lookupChoices(1, 'B41_COUNTRY')).map((c) => c.id)).not.toContain(az.id);
    expect((await L.lookupChoices(1, 'B41_COUNTRY', [az.id])).map((c) => c.id)).toContain(az.id);
    expect(await results()).toBe(r0);
  }, 60000);

  it('an entry taken into use while it is being deleted is not deleted', async () => {
    const fam = await L.createJobRef(1, 'family', { nameAz: 'B4.1 paralel', nameEn: null }, user);
    const unit = await db.orgUnit.findFirstOrThrow({ where: { level: 1, active: true } });
    // a position save that references it and commits a little later
    const save = db.$transaction(async (tx) => {
      await tx.position.create({ data: { pcode: 'B41-PAR', title: 'Parallel', unit1Id: unit.id, orgUnitId: unit.id, jobFamilyId: fam.id, jobFamily: fam.gradingKey } });
      await new Promise((r) => setTimeout(r, 700));
    }, { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 150));
    const del = A.deleteListItem(1, 'family', fam.id, user).then(() => 'deleted', (e: Error) => e.message);
    await save;
    expect(await del).toMatch(/just been taken into use|position\(s\) refer to it/);
    expect(await db.jobFamily.findUnique({ where: { id: fam.id } })).not.toBeNull();
    expect((await db.position.findFirstOrThrow({ where: { pcode: 'B41-PAR' } })).jobFamilyId).toBe(fam.id);
  }, 30000);

  it('core:lookups: the setup copy ran once with no row needed; a later administrator change is not reverted', async () => {
    const { LOOKUP_ACCESS_MARKER, ensurePlatformDefaults } = await import('@/platform/defaults');
    const { copyCoreRightsToLookups, CORE_LOOKUPS, setGrants } = await import('@/platform/permissions');
    expect(await db.systemSetting.findUnique({ where: { key: LOOKUP_ACCESS_MARKER } })).not.toBeNull();
    expect(await db.permissionGrant.count({ where: { resource: CORE_LOOKUPS } })).toBe(0);
    expect(await copyCoreRightsToLookups()).toEqual([]); // inheritance gives the same rights: nothing to write
    await setGrants('ROLE', 'HR', CORE_LOOKUPS, { CREATE: 'deny' });
    const grants = await db.permissionGrant.count();
    await ensurePlatformDefaults();
    expect(await db.permissionGrant.count()).toBe(grants);
    expect((await db.permissionGrant.findFirstOrThrow({ where: { subjectKey: 'HR', resource: CORE_LOOKUPS, action: 'CREATE' } })).allow).toBe(false);
  });
});
