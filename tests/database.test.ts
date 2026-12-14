// Database-level integrity of the PostgreSQL schema: foreign keys, check constraints, partial unique
// indexes and the guard triggers of the custom SQL migrations — plus the db:check verification itself.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let G: typeof import('@/setup/integrity');
let otherCompany: number;

beforeAll(async () => {
  testDb = await useTestDatabase('database');
  db = (await import('@/server/db')).db;
  G = await import('@/setup/integrity');
  otherCompany = (await db.company.create({ data: { code: 'OTHER', name: 'Other company', licensedUsers: 1 } })).id;
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('structure built by the migrations', () => {
  it('every table, foreign key, index, check constraint and trigger exists; the seed and the data are sound', async () => {
    const checks = [...(await G.structureChecks()), ...(await G.seedChecks()), ...(await G.integrityChecks())];
    for (const c of checks) expect(c.ok, `${c.name}: ${c.detail}`).toBe(true);
    expect(G.expectedForeignKeys().length).toBeGreaterThan(60);
  });
});

describe('organisational hierarchy', () => {
  it('rejects circular parents, cross-company parents and invalid levels', async () => {
    const top = await db.orgUnit.create({ data: { name: 'Top', type: 'Departament', level: 1 } });
    const mid = await db.orgUnit.create({ data: { name: 'Mid', type: 'Şöbə', level: 2, parentId: top.id } });
    const low = await db.orgUnit.create({ data: { name: 'Low', type: 'Bölmə', level: 3, parentId: mid.id } });
    await expect(db.orgUnit.update({ where: { id: top.id }, data: { parentId: low.id } })).rejects.toThrow(/circular/);
    await expect(db.orgUnit.update({ where: { id: mid.id }, data: { parentId: mid.id } })).rejects.toThrow();
    const foreign = await db.orgUnit.create({ data: { companyId: otherCompany, name: 'Foreign', type: 'Departament', level: 1 } });
    await expect(db.orgUnit.create({ data: { name: 'Bad child', type: 'Şöbə', level: 2, parentId: foreign.id } })).rejects.toThrow(/another company/);
    await expect(db.orgUnit.create({ data: { name: 'Level 4', type: 'X', level: 4 } })).rejects.toThrow(/level_check/);
    await expect(db.orgUnit.delete({ where: { id: top.id } })).rejects.toThrow(); // a unit with children cannot disappear (no orphans)
  });
});

describe('positions', () => {
  it('the position code is unique per company; reporting lines cannot be circular or cross companies', async () => {
    const [a, b] = await db.position.findMany({ orderBy: { id: 'asc' }, take: 2 });
    await expect(db.position.create({ data: { pcode: a.pcode, title: 'Duplicate' } })).rejects.toThrow(/Unique constraint/);
    const foreignUnit = await db.orgUnit.create({ data: { companyId: otherCompany, name: 'F', type: 'Departament', level: 1 } });
    const same = await db.position.create({ data: { companyId: otherCompany, pcode: a.pcode, title: 'Same code, other company', orgUnitId: foreignUnit.id } });
    expect(same.id).toBeGreaterThan(0);
    await db.position.update({ where: { id: b.id }, data: { reportsToId: a.id } });
    await expect(db.position.update({ where: { id: a.id }, data: { reportsToId: b.id } })).rejects.toThrow(/circular/);
    await expect(db.position.update({ where: { id: a.id }, data: { reportsToId: same.id } })).rejects.toThrow(/another company/);
    await expect(db.position.update({ where: { id: a.id }, data: { orgUnitId: foreignUnit.id } })).rejects.toThrow(/another company/);
    await expect(db.position.update({ where: { id: a.id }, data: { headcount: -1 } })).rejects.toThrow(/headcount_check/);
    await db.position.update({ where: { id: b.id }, data: { reportsToId: null } });
  });
  it('historical grading data keeps its position (RESTRICT)', async () => {
    const evaluated = await db.position.findFirstOrThrow({ where: { assessments: { some: {} } } });
    await expect(db.position.delete({ where: { id: evaluated.id } })).rejects.toThrow();
  });
});

describe('employees and assignments', () => {
  it('one current primary assignment, valid dates, one company per assignment', async () => {
    const [p1, p2] = await db.position.findMany({ where: { orgUnitId: { not: null }, companyId: 1 }, orderBy: { id: 'asc' }, take: 2 });
    const e = await db.employee.create({ data: { employeeNo: 'DB-1', firstName: 'D', lastName: 'B', fullName: 'B D' } });
    await db.employeeAssignment.create({ data: { employeeId: e.id, positionId: p1.id, orgUnitId: p1.orgUnitId!, startDate: new Date('2026-01-01') } });
    await expect(db.employeeAssignment.create({ data: { employeeId: e.id, positionId: p2.id, orgUnitId: p2.orgUnitId!, startDate: new Date('2026-02-01') } })).rejects.toThrow(/Unique constraint|one_current_primary|primary assignment on some of these days/);
    // since step E (2026-10-29) primary assignments may not overlap in days either — also an ENDED one
    await expect(db.employeeAssignment.create({ data: { employeeId: e.id, positionId: p2.id, orgUnitId: p2.orgUnitId!, startDate: new Date('2025-06-01'), endDate: new Date('2026-01-15'), status: 'ENDED' } })).rejects.toThrow(/primary assignment on some of these days/);
    await expect(db.employeeAssignment.create({ data: { employeeId: e.id, positionId: p2.id, orgUnitId: p2.orgUnitId!, isPrimary: false, startDate: new Date('2026-02-01'), endDate: new Date('2026-01-01'), status: 'ENDED' } })).rejects.toThrow(/dates_check/);
    const foreign = await db.employee.create({ data: { companyId: otherCompany, employeeNo: 'DB-1', firstName: 'F', lastName: 'F', fullName: 'F F' } });
    await expect(db.employeeAssignment.create({ data: { companyId: 1, employeeId: foreign.id, positionId: p1.id, orgUnitId: p1.orgUnitId!, isPrimary: false, startDate: new Date('2026-01-01') } })).rejects.toThrow(/one company/);
    await expect(db.employee.create({ data: { employeeNo: 'DB-1', firstName: 'X', lastName: 'Y', fullName: 'Y X' } })).rejects.toThrow(/Unique constraint/);
  });
  it('an employee is not a user: 2 500 employees need no login and take no licence seat', async () => {
    const seatsBefore = await db.user.count({ where: { active: true, platformOwner: false } });
    await db.employee.createMany({ data: Array.from({ length: 2500 }, (_, i) => ({ employeeNo: `BULK-${i}`, firstName: 'Bulk', lastName: String(i), fullName: `${i} Bulk` })) });
    expect(await db.employee.count({ where: { employeeNo: { startsWith: 'BULK-' } } })).toBe(2500);
    expect(await db.user.count({ where: { active: true, platformOwner: false } })).toBe(seatsBefore);
  });
});

describe('grading model', () => {
  it('only one active model per company', async () => {
    const draft = await db.modelVersion.findFirstOrThrow({ where: { status: 'DRAFT' } });
    await expect(db.modelVersion.update({ where: { id: draft.id }, data: { status: 'ACTIVE' } })).rejects.toThrow(/Unique constraint|one_active/);
    await expect(db.modelVersion.update({ where: { id: draft.id }, data: { status: 'LIVE' } })).rejects.toThrow(/status_check/);
  });
});
