// Central audit trail: the ten acceptance tests of the audit requirement.
// Runs against a throw-away PostgreSQL copy of the test template database.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let A: typeof import('@/server/audit');
let C: typeof import('@/core/employees');
let L: typeof import('@/core/lookups');
let I: typeof import('@/server/import/engine');
let R: typeof import('@/server/model-repo');
let E: typeof import('@/server/evaluation');
let Lic: typeof import('@/server/licensing');
let F: typeof import('@/lib/format');
let admin: { id: number; name: string; companyId: number };
const person = (employeeNo: string) => ({ employeeNo, firstName: 'Aud', lastName: 'It', middleName: null, birthDate: null, genderId: null, email: null, phone: null, statusId: null, hireDate: null, terminationDate: null, terminationReasonId: null });
const last = (where: Record<string, unknown>) => db.auditLog.findFirstOrThrow({ where, orderBy: { id: 'desc' } });

beforeAll(async () => {
  testDb = await useTestDatabase('audit');
  db = (await import('@/server/db')).db;
  [A, C, L, I, R, E, Lic, F] = await Promise.all([import('@/server/audit'), import('@/core/employees'), import('@/core/lookups'), import('@/server/import/engine'), import('@/server/model-repo'), import('@/server/evaluation'), import('@/server/licensing'), import('@/lib/format')]);
  const u = await db.user.findUniqueOrThrow({ where: { email: 'admin@grading.local' } });
  admin = { id: u.id, name: u.name, companyId: u.companyId! };
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('audit trail', () => {
  let empId: number;
  it('1 · CREATE is recorded with the complete record snapshot and no old value', async () => {
    const e = await C.createEmployee(1, person('AUD-1'), admin);
    empId = e.id;
    const log = await last({ entity: 'Employee', entityId: String(e.id) });
    expect(log).toMatchObject({ action: 'CREATE', userId: admin.id, userName: admin.name, moduleCode: 'core', employeeId: e.id, oldValueJson: null });
    expect(log.newValueJson).toMatchObject({ employeeNo: 'AUD-1', fullName: 'It Aud' });
  });
  it('2 · UPDATE keeps the value before and after, per field', async () => {
    const e = await db.employee.findUniqueOrThrow({ where: { id: empId } });
    await C.updateEmployee(1, null, empId, { ...person('AUD-1'), phone: '+994 50 111 22 33' }, e.updatedAt, admin);
    const log = await last({ entity: 'Employee', entityId: String(empId), field: 'phone' });
    expect(log).toMatchObject({ action: 'UPDATE', oldValue: null, newValue: '+994 50 111 22 33', newValueJson: { phone: '+994 50 111 22 33' } });
  });
  it('3 · DEACTIVATE is recorded as such (not disguised as delete)', async () => {
    await C.setEmployeeActive(1, null, empId, false, admin);
    expect((await last({ entity: 'Employee', entityId: String(empId) })).action).toBe('DEACTIVATE');
  });
  it('4 · an import is recorded in the import history AND in the audit trail, without file content', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Import');
    [['Employee number', 'Last name', 'First name'], ['AUD-IMP-1', 'Confidential', 'Name'], ['AUD-IMP-2', '', 'X']].forEach((r) => ws.addRow(r));
    const s = await I.readSheet(new Uint8Array(await wb.xlsx.writeBuffer()).buffer as ArrayBuffer);
    const mapping = I.autoMap(s.headers, await I.fieldsFor('employees'));
    const run = await db.importRun.create({ data: { type: 'employees', fileName: 'Employees_October.xlsx', headers: JSON.stringify(s.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(s.rows), userId: admin.id, userName: admin.name } });
    await I.commitImport(run.id, admin, async () => {});
    const job = await db.importRun.findUniqueOrThrow({ where: { id: run.id } });
    expect([job.status, job.rowsRead, job.rowsCreated, job.rowsFailed]).toEqual(['COMPLETED', 2, 1, 1]);
    const log = await last({ action: 'IMPORT', entityId: String(run.id) });
    expect(log).toMatchObject({ entityLabel: 'Employees_October.xlsx', field: 'employees', moduleCode: 'import', userId: admin.id });
    expect(log.newValue).toBe('read 2, created 1, updated 0, skipped 0, failed 1');
    expect(JSON.stringify(log)).not.toContain('Confidential');
  });
  it('5 · a lookup change is recorded with the old and the new label', async () => {
    const type = (await L.lookupType(1, 'EMPLOYMENT_TYPE'))!;
    const v = await db.lookupValue.findFirstOrThrow({ where: { typeId: type.id, code: 'FIXED_TERM' } });
    await L.saveLookupValue(1, type.id, v.id, { code: '', labelAz: 'Müvəqqəti', labelEn: v.labelEn, sortOrder: null, parentValueId: null, active: true, metadataJson: null }, admin);
    const log = await last({ entity: 'Lookup value', entityId: String(v.id), field: 'labelAz' });
    expect(log).toMatchObject({ action: 'UPDATE', oldValue: 'Müddətli', newValue: 'Müvəqqəti', moduleCode: 'core' });
    await L.saveLookupValue(1, type.id, null, { code: 'CONSULTANT', labelAz: 'Məsləhətçi', labelEn: 'Consultant', sortOrder: null, parentValueId: null, active: true, metadataJson: null }, admin);
    expect((await last({ entity: 'Lookup value', entityLabel: 'EMPLOYMENT_TYPE.CONSULTANT' })).action).toBe('CREATE');
  });
  it('6 · role, permission and structure-access changes get their own actions', async () => {
    expect(A.classify({ action: 'UPDATE', entity: 'User', field: 'role' }).action).toBe('ROLE_CHANGE');
    expect(A.classify({ action: 'UPDATE', entity: 'Permission · role', field: 'VIEWER · module:grading' }).action).toBe('PERMISSION_CHANGE');
    expect(A.classify({ action: 'UPDATE', entity: 'User', field: 'Access scope' }).action).toBe('STRUCTURE_ACCESS_CHANGE');
    expect(A.classify({ action: 'UPDATE', entity: 'User', field: 'active', newValue: 'false (2 / 3 licensed users)' }).action).toBe('USER_DEACTIVATE');
    expect(A.classify({ action: 'UPDATE', entity: 'Branding', field: 'primaryColor' }).action).toBe('BRANDING_CHANGE');
    expect(A.classify({ action: 'UPDATE', entity: 'Company', field: 'licensedUsers' }).action).toBe('LICENSE_CHANGE');
    await A.audit(admin, { action: 'UPDATE', entity: 'Permission · user', entityLabel: 'finance.manager@company.az', field: 'module:budget · VIEW', oldValue: 'inherit', newValue: 'allow' });
    expect(await last({ entity: 'Permission · user' })).toMatchObject({ action: 'PERMISSION_CHANGE', moduleCode: 'admin', oldValueJson: { 'module:budget · VIEW': 'inherit' }, newValueJson: { 'module:budget · VIEW': 'allow' } });
  });
  it('7 · grading model changes: clone, activation, archive and calculation rules', async () => {
    const active = (await R.getActiveVersion())!;
    const clone = await R.cloneVersion(active.id, 'Audit clone', admin);
    expect((await last({ entity: 'Model version', modelVersionId: clone })).action).toBe('MODEL_CLONE');
    await A.audit(admin, { action: 'UPDATE', entity: 'Parameter', entityLabel: 'grade_count', field: 'value', oldValue: '20', newValue: '21', modelVersionId: clone });
    expect(await last({ entity: 'Parameter', modelVersionId: clone })).toMatchObject({ action: 'CALCULATION_RULE_CHANGE', moduleCode: 'grading', modelVersionName: 'Audit clone' });
    // (decision of 2026-10-27: a version is not activated over an active period — the period is closed first)
    await expect(E.activateVersion(clone, new Date(), admin)).rejects.toThrow(/is active and keeps its methodology/);
    const PC = await import('@/server/period-close');
    await PC.closePeriod(1, (await db.evaluationPeriod.findFirstOrThrow({ where: { status: 'ACTIVE' } })).id, admin);
    await E.activateVersion(clone, new Date(), admin);
    const actions = (await db.auditLog.findMany({ where: { entity: 'Model version' }, orderBy: { id: 'desc' }, take: 5 })).map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['MODEL_ACTIVATE', 'MODEL_ARCHIVE']));
  });
  it('8 · nobody can edit or delete audit history — the database refuses it', async () => {
    const one = await db.auditLog.findFirstOrThrow();
    await expect(db.auditLog.update({ where: { id: one.id }, data: { newValue: 'tampered' } })).rejects.toThrow(/append-only/);
    await expect(db.auditLog.delete({ where: { id: one.id } })).rejects.toThrow(/append-only/);
    await expect(db.auditLog.deleteMany({})).rejects.toThrow(/append-only/);
    await expect(db.$executeRawUnsafe('TRUNCATE "AuditLog"')).rejects.toThrow(/append-only/);
    expect((await db.auditLog.findUniqueOrThrow({ where: { id: one.id } })).newValue).toBe(one.newValue);
  });
  it('9 · date and time are stored with time zone and full precision, and shown in the company zone', async () => {
    const before = Date.now();
    await A.audit(admin, { action: 'UPDATE', entity: 'Setting', entityLabel: 'clock' });
    const log = await last({ entity: 'Setting', entityLabel: 'clock' });
    expect(log.createdAt.getTime()).toBeGreaterThanOrEqual(before - 2000);
    expect(log.createdAt.getTime()).toBeLessThanOrEqual(Date.now() + 2000);
    const [col] = await db.$queryRawUnsafe<{ data_type: string }[]>(`select data_type from information_schema.columns where table_name = 'AuditLog' and column_name = 'createdAt'`);
    expect(col.data_type).toBe('timestamp with time zone');
    expect(F.fmtZoned(new Date('2026-10-06T11:42:18Z'), 'Asia/Baku')).toEqual({ date: '06.10.2026', time: '15:42:18' });
  });
  it('10 · history survives deactivation of the records it refers to; a user with history cannot be removed', async () => {
    const before = await db.auditLog.count({ where: { employeeId: empId } });
    expect(before).toBeGreaterThanOrEqual(3);
    expect((await db.employee.findUniqueOrThrow({ where: { id: empId } })).active).toBe(false);
    const viewer = await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } });
    await A.audit({ id: viewer.id, name: viewer.name, companyId: viewer.companyId }, { action: 'LOGIN', entity: 'User', entityLabel: viewer.email });
    await Lic.setUserActive(viewer.id, false, admin);
    expect(await db.auditLog.count({ where: { userId: viewer.id } })).toBeGreaterThan(0);
    await expect(db.user.delete({ where: { id: viewer.id } })).rejects.toThrow(); // RESTRICT, not cascade
    await expect(db.employee.delete({ where: { id: empId } })).rejects.toThrow();
    expect(await db.auditLog.count({ where: { employeeId: empId } })).toBe(before);
  });
});
