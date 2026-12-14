// Core HR master data: migration of the existing structure, lookups, employees and assignments,
// dependency-validated imports, data quality and company isolation.
// Runs against a throw-away copy of the database; grading results must not change.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import ExcelJS from 'exceljs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let L: typeof import('@/core/lookups');
let C: typeof import('@/core/employees');
let Q: typeof import('@/core/quality');
let I: typeof import('@/server/import/engine');
let D: typeof import('@/platform/defaults');

const who = { id: 1, name: 'Core test', companyId: 1 };
const grading = async () => (await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => `${r.totalScore}|${r.grade}|${r.salaryMid}|${r.breakdown}`).join('\n');
const methodology = async () => JSON.stringify([await db.factor.findMany({ orderBy: { id: 'asc' } }), await db.factorOption.findMany({ orderBy: { id: 'asc' } }), await db.parameter.findMany({ orderBy: { id: 'asc' } }), await db.formula.findMany({ orderBy: { id: 'asc' } })]);
let gradingBefore: string, methodologyBefore: string;
const person = (employeeNo: string, firstName = 'Test', lastName = 'Person') => ({ employeeNo, firstName, lastName, middleName: null, birthDate: null, genderId: null, email: null, phone: null, statusId: null, hireDate: null, terminationDate: null, terminationReasonId: null });

async function sheet(rows: (string | number | null)[][]): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Import');
  rows.forEach((r) => ws.addRow(r));
  const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
async function stage(type: import('@/server/import/engine').ImportType, rows: (string | number | null)[][], mode: import('@/server/import/engine').ImportMode = 'SKIP', atomic = false) {
  const s = await I.readSheet(await sheet(rows));
  const mapping = I.autoMap(s.headers, await I.fieldsFor(type));
  const run = await db.importRun.create({ data: { type, fileName: 'core.xlsx', mode, atomic, headers: JSON.stringify(s.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(s.rows), userId: who.id, userName: who.name } });
  return { run, plan: await I.buildPlan({ type, mode, allowScored: false, mapping, sheet: s, companyId: 1 }) };
}
const noCheck = async () => {};

beforeAll(async () => {
  testDb = await useTestDatabase('core');
  db = (await import('@/server/db')).db;
  [L, C, Q, I, D] = await Promise.all([import('@/core/lookups'), import('@/core/employees'), import('@/core/quality'), import('@/server/import/engine'), import('@/platform/defaults')]);
  gradingBefore = await grading();
  methodologyBefore = await methodology();
  await D.ensurePlatformDefaults();
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('migration of the existing structure', () => {
  it('types and codes every unit, gives every position its home unit, and changes no grading data', async () => {
    const units = await db.orgUnit.findMany({ include: { unitType: true } });
    expect(units.every((u) => u.unitType && u.unitType.code === u.type)).toBe(true); // the type text stays the grading input
    expect(units.every((u) => u.code && u.nameAz === u.name)).toBe(true);
    expect(new Set(units.map((u) => u.code)).size).toBe(units.length);
    const positions = await db.position.findMany();
    for (const p of positions) expect(p.orgUnitId).toBe(p.unit3Id ?? p.unit2Id ?? p.unit1Id);
    expect((await db.organisationalUnitType.findMany()).map((t) => t.nameEn)).toEqual(expect.arrayContaining(['Management', 'Department', 'Division', 'Section']));
    expect(await grading()).toBe(gradingBefore);
    expect(await methodology()).toBe(methodologyBefore);
    expect(await D.ensurePlatformDefaults()).toEqual([]); // idempotent
  });
  it('historical grading data cannot disappear with a position (RESTRICT, not CASCADE)', async () => {
    const evaluated = await db.position.findFirstOrThrow({ where: { assessments: { some: {} } } });
    await expect(db.position.delete({ where: { id: evaluated.id } })).rejects.toThrow();
    expect(await db.assessment.count({ where: { positionId: evaluated.id } })).toBeGreaterThan(0);
  });
});

describe('lookups', () => {
  it('a list is created with AZ/EN values; values are reordered, deactivated and still shown on old records', async () => {
    const list = await L.createLookupType(1, { code: 'shift', nameAz: 'Növbə', nameEn: 'Shift', parentTypeId: null }, who);
    expect(list.code).toBe('SHIFT');
    await expect(L.createLookupType(1, { code: 'SHIFT', nameAz: 'x', nameEn: 'x', parentTypeId: null }, who)).rejects.toThrow(/already exists/);
    const day = await L.saveLookupValue(1, list.id, null, { code: 'day', labelAz: 'Gündüz', labelEn: 'Day', sortOrder: null, parentValueId: null, active: true, metadataJson: null }, who);
    const night = await L.saveLookupValue(1, list.id, null, { code: 'night', labelAz: 'Gecə', labelEn: 'Night', sortOrder: null, parentValueId: null, active: true, metadataJson: null }, who);
    await (await import('@/core/lookup-admin')).moveListItem(1, 'value', night.id, -1, who); // B4.1: the shared, audited move
    expect((await L.lookupChoices(1, 'SHIFT')).map((v) => v.code)).toEqual(['NIGHT', 'DAY']);
    await L.saveLookupValue(1, list.id, night.id, { code: 'ignored', labelAz: 'Gecə', labelEn: 'Night', sortOrder: null, parentValueId: null, active: false, metadataJson: null }, who);
    expect((await db.lookupValue.findUniqueOrThrow({ where: { id: night.id } })).code).toBe('NIGHT'); // a code never changes
    expect((await L.lookupChoices(1, 'SHIFT')).map((v) => v.id)).toEqual([day.id]);                 // not offered any more
    expect((await L.lookupChoices(1, 'SHIFT', [night.id])).map((v) => v.id)).toContain(night.id);   // but kept where it is used
    expect(await L.resolveLookup(1, 'SHIFT', 'Gecə')).toEqual({ error: 'inactive' });
    expect(await L.resolveLookup(1, 'SHIFT', 'day')).toEqual({ id: day.id });
    expect(await db.auditLog.count({ where: { entity: 'Lookup value', entityId: String(night.id) } })).toBeGreaterThan(0);
  });
  it('the values the application relies on cannot be switched off', async () => {
    const active = await db.lookupValue.findFirstOrThrow({ where: { code: 'ACTIVE', type: { code: 'EMPLOYEE_STATUS' } } });
    await expect(L.saveLookupValue(1, active.typeId, active.id, { code: '', labelAz: 'Aktiv', labelEn: 'Active', sortOrder: null, parentValueId: null, active: false, metadataJson: null }, who)).rejects.toThrow(/cannot be deactivated/);
  });
});

describe('employees and assignments', () => {
  let empId: number;
  it('an employee is created once per number, stores lookup ids, and is deactivated instead of deleted', async () => {
    const male = await db.lookupValue.findFirstOrThrow({ where: { code: 'M', type: { code: 'GENDER' } } });
    const e = await C.createEmployee(1, { ...person('C0001', 'Aysel', 'Həsənova'), genderId: male.id, email: 'aysel@example.test' }, who);
    empId = e.id;
    expect([e.fullName, e.genderId]).toEqual(['Həsənova Aysel', male.id]);
    await expect(C.createEmployee(1, person('C0001'), who)).rejects.toThrow(/already exists/);
    const status = await db.lookupValue.findFirstOrThrow({ where: { code: 'ACTIVE', type: { code: 'EMPLOYEE_STATUS' } } });
    await expect(C.createEmployee(1, { ...person('C0002'), genderId: status.id }, who)).rejects.toThrow(/Gender: unknown value/); // a value of another list
    await expect(C.createEmployee(1, { ...person('C0003'), email: 'not-an-email' }, who)).rejects.toThrow(/e-mail/);
    await C.setEmployeeActive(1, null, e.id, false, who);
    expect((await db.employee.findUniqueOrThrow({ where: { id: e.id } })).active).toBe(false);
    await C.setEmployeeActive(1, null, e.id, true, who);
  });
  it('optimistic concurrency: a save based on an outdated version is refused', async () => {
    const e = await db.employee.findUniqueOrThrow({ where: { id: empId } });
    await C.updateEmployee(1, null, empId, { ...person('C0001', 'Aysel', 'Həsənova'), phone: '+994 50 000 00 00' }, e.updatedAt, who);
    await expect(C.updateEmployee(1, null, empId, { ...person('C0001', 'Aysel', 'Other') }, e.updatedAt, who)).rejects.toThrow(/Someone else changed/);
    expect((await db.employee.findUniqueOrThrow({ where: { id: empId } })).lastName).toBe('Həsənova');
  });
  it('a new primary assignment ends the previous one; the position must exist, be active and be in scope', async () => {
    const [p1, p2] = await db.position.findMany({ where: { active: true, orgUnitId: { not: null } }, orderBy: { rowNo: 'asc' }, distinct: ['orgUnitId'], take: 2 });
    const a1 = await C.addAssignment(1, null, empId, { positionId: p1.id, startDate: new Date('2025-01-01'), employmentTypeId: null, isPrimary: true }, who);
    expect(a1.orgUnitId).toBe(p1.orgUnitId);
    await expect(C.addAssignment(1, null, empId, { positionId: p2.id, startDate: new Date('2024-06-01'), employmentTypeId: null, isPrimary: true }, who)).rejects.toThrow(/must start later/);
    await C.addAssignment(1, null, empId, { positionId: p2.id, startDate: new Date('2026-02-01'), employmentTypeId: null, isPrimary: true }, who);
    const ended = await db.employeeAssignment.findUniqueOrThrow({ where: { id: a1.id } });
    expect([ended.status, ended.endDate?.toISOString().slice(0, 10)]).toEqual(['ENDED', '2026-01-31']);
    await expect(C.addAssignment(1, null, empId, { positionId: 999999, startDate: new Date('2026-03-01'), employmentTypeId: null, isPrimary: false }, who)).rejects.toThrow(/Position not found/);
    // a Structure Manager of p1's unit no longer sees the employee (current unit is p2's), and cannot place anyone on p2
    const scopeP1 = { unitIds: new Set([p1.orgUnitId!]), grants: [] };
    expect(await C.getEmployee(1, scopeP1, empId)).toBeNull();
    expect(await C.getEmployee(1, { unitIds: new Set([p2.orgUnitId!]), grants: [] }, empId)).not.toBeNull();
    await expect(C.addAssignment(1, scopeP1, empId, { positionId: p2.id, startDate: new Date('2026-05-01'), employmentTypeId: null, isPrimary: false }, who)).rejects.toThrow(/Position not found/);
    await expect(db.employee.delete({ where: { id: empId } })).rejects.toThrow(); // history is protected
  });
  it('a login account may belong to one employee only', async () => {
    const other = await C.createEmployee(1, person('C0010'), who);
    const [u1, u2] = await db.user.findMany({ where: { platformOwner: false }, orderBy: { id: 'asc' }, take: 2 });
    await C.linkUserToEmployee(1, u1.id, empId, who);
    await expect(C.linkUserToEmployee(1, u2.id, empId, who)).rejects.toThrow(/already linked/);
    await C.linkUserToEmployee(1, u2.id, other.id, who);
    await C.linkUserToEmployee(1, u1.id, null, who);
    expect((await db.user.findUniqueOrThrow({ where: { id: u1.id } })).employeeId).toBeNull();
  });
  it('employees of another company are invisible', async () => {
    const c2 = await db.company.create({ data: { name: 'Other Co', code: 'OTHERCO', status: 'ACTIVE', plan: 'STARTER', licensedUsers: 1 } });
    await db.employee.create({ data: { companyId: c2.id, employeeNo: 'C0001', firstName: 'X', lastName: 'Y', fullName: 'Y X' } }); // same number, other company
    const mine = await C.listEmployees(1, null, { q: 'C0001', status: 'all' });
    expect(mine.rows.every((e) => e.companyId === 1)).toBe(true);
    expect(mine.total).toBe(1);
  });
});

describe('dependency-validated import', () => {
  it('an employee whose position does not exist is rejected (FIN009), nothing is created on the fly', async () => {
    const position = await db.position.findFirstOrThrow({ where: { active: true, orgUnitId: { not: null } }, orderBy: { rowNo: 'asc' } });
    const positionsBefore = await db.position.count();
    const { run, plan } = await stage('employees', [
      ['Employee number', 'Last name', 'First name', 'Gender', 'Hire date', 'Position code (Pcode)'],
      ['IMP-E1', 'Quliyev', 'Kamran', 'Kişi', '2026-01-15', position.pcode],
      ['IMP-E2', 'Abbasova', 'Leyla', 'Female', '15.02.2026', 'FIN009'],
      ['IMP-E3', 'Bad', 'Date', 'X', '31.02.2026', ''],
    ]);
    expect(plan.items.map((i) => i.action)).toEqual(['create', 'error', 'error']);
    expect(plan.issues.find((i) => i.row === 3)).toMatchObject({ code: 'POSITION_NOT_FOUND', value: 'FIN009' });
    expect(plan.issues.filter((i) => i.row === 4).map((i) => i.code).sort()).toEqual(['INVALID_DATE', 'LOOKUP_UNKNOWN']);
    const res = await I.commitImport(run.id, who, noCheck);
    expect(res).toMatchObject({ rowsCreated: 1, rowsFailed: 2, rejected: false });
    expect(await db.position.count()).toBe(positionsBefore);
    const e = await db.employee.findFirstOrThrow({ where: { employeeNo: 'IMP-E1' }, include: { assignments: true, gender: true } });
    expect([e.fullName, e.gender?.code, e.assignments.length, e.assignments[0].positionId, e.assignments[0].startDate.toISOString().slice(0, 10)]).toEqual(['Quliyev Kamran', 'M', 1, position.id, '2026-01-15']);
    expect(await db.employee.count({ where: { employeeNo: 'IMP-E2' } })).toBe(0);
    const errors = await db.importRowError.findMany({ where: { importRunId: run.id } });
    expect(errors.map((r) => r.errorCode)).toEqual(expect.arrayContaining(['POSITION_NOT_FOUND', 'INVALID_DATE', 'LOOKUP_UNKNOWN']));
    expect(JSON.parse((await db.importMapping.findUniqueOrThrow({ where: { companyId_importType: { companyId: 1, importType: 'employees' } } })).mappingJson)).toMatchObject({ employeeNo: 'Employee number' });
    expect(await grading()).toBe(gradingBefore); // an employee import never recalculates or changes grading
  });
  it('create-only mode rejects existing records; all-or-nothing saves nothing when one row fails', async () => {
    const { plan } = await stage('employees', [['Employee number', 'Last name', 'First name'], ['IMP-E1', 'Quliyev', 'Kamran']], 'CREATE_ONLY');
    expect(plan.issues[0]).toMatchObject({ code: 'ALREADY_EXISTS' });
    const before = await db.employee.count();
    const atomic = await stage('employees', [['Employee number', 'Last name', 'First name', 'Position code (Pcode)', 'Hire date'], ['IMP-A1', 'Good', 'Row', '', ''], ['IMP-A2', 'Bad', 'Row', 'FIN009', '2026-01-01']], 'SKIP', true);
    const res = await I.commitImport(atomic.run.id, who, noCheck);
    expect(res).toMatchObject({ rowsCreated: 0, rejected: true });
    expect(await db.employee.count()).toBe(before);
    expect((await db.importRun.findUniqueOrThrow({ where: { id: atomic.run.id } })).status).toBe('FAILED');
  });
  it('a position whose unit does not exist is rejected; no unit is created', async () => {
    const unitsBefore = await db.orgUnit.count();
    const { plan } = await stage('positions', [['External key', 'Position title', 'Structure 1 — name'], ['IMP-P1', 'Nowhere', 'No such unit 123']]);
    expect(plan.items[0].action).toBe('error');
    expect(plan.issues[0]).toMatchObject({ code: 'UNIT_NOT_FOUND' });
    expect(await db.orgUnit.count()).toBe(unitsBefore);
  });
  it('assignments need an existing employee and position; lookup values need an existing list', async () => {
    const position = await db.position.findFirstOrThrow({ where: { active: true, orgUnitId: { not: null } }, orderBy: { rowNo: 'desc' } });
    const a = await stage('assignments', [['Employee number', 'Position code (Pcode)', 'Start date', 'End date'], ['IMP-E1', position.pcode, '2026-06-01', ''], ['NOBODY', position.pcode, '2026-06-01', ''], ['IMP-E1', position.pcode, '2026-01-01', '2025-01-01']]);
    expect(a.plan.items.map((i) => i.action)).toEqual(['create', 'error', 'error']);
    expect(a.plan.issues.map((i) => i.code)).toEqual(expect.arrayContaining(['EMPLOYEE_NOT_FOUND']));
    await I.commitImport(a.run.id, who, noCheck);
    const history = await db.employeeAssignment.findMany({ where: { employee: { employeeNo: 'IMP-E1' } }, orderBy: { startDate: 'asc' } });
    expect(history.map((h) => h.status)).toEqual(['ENDED', 'ACTIVE']); // the earlier primary assignment was ended
    const l = await stage('lookups', [['List code', 'Value code', 'Label (AZ)', 'Label (EN)'], ['EDUCATION_LEVEL', 'PHD_CANDIDATE', 'Elmlər namizədi', 'PhD candidate'], ['NO_SUCH_LIST', 'X', 'x', 'x']]);
    expect(l.plan.items.map((i) => i.action)).toEqual(['create', 'error']);
    expect(l.plan.issues[0]).toMatchObject({ code: 'LIST_NOT_FOUND' });
    await I.commitImport(l.run.id, who, noCheck);
    expect((await L.lookupChoices(1, 'EDUCATION_LEVEL')).map((v) => v.code)).toContain('PHD_CANDIDATE');
  });
});

describe('data quality', () => {
  it('reports employees without assignment and vacant positions, within the scope', async () => {
    await C.createEmployee(1, person('C0099', 'No', 'Assignment'), who);
    const all = await Q.qualityReport(1, null);
    const by = (code: string) => all.find((i) => i.code === code)!;
    expect(by('employee-no-assignment').count).toBeGreaterThan(0);
    expect(by('position-no-unit').count).toBe(0);
    expect(by('unit-no-type').count).toBe(0);
    expect(by('position-vacant').count).toBeGreaterThan(0);
    const scoped = await Q.qualityReport(1, { unitIds: new Set(), grants: [] });
    expect(scoped.every((i) => i.count === 0)).toBe(true); // nothing in scope, nothing reported
    expect(scoped.some((i) => i.code === 'user-no-employee')).toBe(false);
    expect(await grading()).toBe(gradingBefore);
  });
});
