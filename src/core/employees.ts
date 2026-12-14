// Employee master data and employment history (EmployeeAssignment).
//
//   • An employee is a person, not a login: a user account may point to one employee (User.employeeId).
//   • Employees are never physically deleted — they are deactivated; assignments are never deleted —
//     they are ended, so the history stays reproducible.
//   • A Structure Manager sees the employees whose current assignment lies in their units.
//   • Updates carry the version (updatedAt) the editor started from; a newer save is not overwritten.

import type { Prisma } from '@prisma/client';
import { db, type Tx } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { positionWhere, type Scope } from '@/server/scope';
import { CoreError, lookupType, SYSTEM_LOOKUPS } from './lookups';

type Client = Tx | typeof db;
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

/** Employees a user may see. */
export function employeeWhere(companyId: number, scope: Scope): Prisma.EmployeeWhereInput {
  const base: Prisma.EmployeeWhereInput = { companyId, deletedAt: null };
  if (!scope) return base;
  return { ...base, assignments: { some: { status: 'ACTIVE', orgUnitId: { in: [...scope.unitIds] } } } };
}

export interface EmployeeQuery { q?: string; status?: 'active' | 'inactive' | 'all'; unitId?: number | null; page?: number; pageSize?: number }

export async function listEmployees(companyId: number, scope: Scope, query: EmployeeQuery = {}) {
  const pageSize = Math.min(Math.max(query.pageSize ?? 25, 1), 200);
  const page = Math.max(query.page ?? 1, 1);
  const q = query.q?.trim();
  const and: Prisma.EmployeeWhereInput[] = [employeeWhere(companyId, scope)];
  if (q) and.push({ OR: [{ employeeNo: { contains: q, mode: 'insensitive' } }, { fullName: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] });
  if (query.status !== 'all') and.push({ active: query.status !== 'inactive' });
  if (query.unitId) and.push({ assignments: { some: { status: 'ACTIVE', orgUnitId: query.unitId } } });
  const where: Prisma.EmployeeWhereInput = { AND: and };
  const [total, rows] = await Promise.all([
    db.employee.count({ where }),
    db.employee.findMany({
      where, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }], skip: (page - 1) * pageSize, take: pageSize,
      include: { status: true, assignments: { where: { status: 'ACTIVE' }, orderBy: [{ isPrimary: 'desc' }, { startDate: 'desc' }], include: { position: true, orgUnit: true } } },
    }),
  ]);
  return { total, page, pageSize, rows };
}

export async function getEmployee(companyId: number, scope: Scope, id: number) {
  return db.employee.findFirst({
    where: { id, ...employeeWhere(companyId, scope) },
    include: {
      gender: true, status: true, terminationReason: true,
      user: { select: { id: true, name: true, email: true, active: true, role: true } },
      assignments: { orderBy: [{ startDate: 'desc' }, { id: 'desc' }], include: { position: true, orgUnit: true, employmentType: true } },
    },
  });
}

export interface EmployeeInput {
  employeeNo: string; firstName: string; lastName: string; middleName: string | null;
  birthDate: Date | null; genderId: number | null; email: string | null; phone: string | null;
  statusId: number | null; hireDate: Date | null; terminationDate: Date | null; terminationReasonId: number | null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const fullNameOf = (i: Pick<EmployeeInput, 'firstName' | 'lastName' | 'middleName'>) => [i.lastName, i.firstName, i.middleName].map((x) => x?.trim()).filter(Boolean).join(' ');

/** A lookup id is accepted only when it belongs to the expected list (shared or the company's own). */
async function checkLookup(companyId: number, code: string, id: number | null, label: string, keep: number | null, tx: Client) {
  if (id === null) return;
  const type = await lookupType(companyId, code, tx);
  const value = type ? await tx.lookupValue.findFirst({ where: { id, typeId: type.id } }) : null;
  if (!value) throw new CoreError(`${label}: unknown value.`);
  // an inactive value may stay on a record that already has it, but is not chosen anew
  if (!value.active && value.id !== keep) throw new CoreError(`${label}: "${value.labelEn}" is no longer in use.`);
}

async function validate(companyId: number, input: EmployeeInput, before: { genderId: number | null; statusId: number | null; terminationReasonId: number | null } | null, tx: Client) {
  if (!input.employeeNo.trim()) throw new CoreError('Employee number is required.');
  if (!input.firstName.trim() || !input.lastName.trim()) throw new CoreError('First and last name are required.');
  if (input.email && !EMAIL.test(input.email)) throw new CoreError('The e-mail address is not valid.');
  if (input.hireDate && input.terminationDate && input.terminationDate < input.hireDate) throw new CoreError('The termination date is before the hire date.');
  await checkLookup(companyId, SYSTEM_LOOKUPS.GENDER, input.genderId, 'Gender', before?.genderId ?? null, tx);
  await checkLookup(companyId, SYSTEM_LOOKUPS.EMPLOYEE_STATUS, input.statusId, 'Status', before?.statusId ?? null, tx);
  await checkLookup(companyId, SYSTEM_LOOKUPS.TERMINATION_REASON, input.terminationReasonId, 'Termination reason', before?.terminationReasonId ?? null, tx);
}

const AUDITED = ['employeeNo', 'firstName', 'lastName', 'middleName', 'birthDate', 'genderId', 'email', 'phone', 'statusId', 'hireDate', 'terminationDate', 'terminationReasonId'] as const;
const show = (v: unknown) => (v instanceof Date ? day(v) : v === null || v === undefined ? null : String(v));

export async function createEmployee(companyId: number, input: EmployeeInput, user: AuditUser, tx: Client = db) {
  await validate(companyId, input, null, tx);
  const employeeNo = input.employeeNo.trim();
  if (await tx.employee.findUnique({ where: { companyId_employeeNo: { companyId, employeeNo } } })) throw new CoreError(`Employee number ${employeeNo} already exists.`);
  const e = await tx.employee.create({ data: { ...input, employeeNo, firstName: input.firstName.trim(), lastName: input.lastName.trim(), fullName: fullNameOf(input), companyId } });
  await audit(user, { action: 'CREATE', entity: 'Employee', entityLabel: `${e.employeeNo} ${e.fullName}`, entityId: String(e.id), newValueJson: e, companyId }, tx);
  return e;
}

/**
 * `expected` is the updatedAt the editor loaded. When someone saved in the meantime the update is
 * refused instead of silently overwriting their change.
 */
export async function updateEmployee(companyId: number, scope: Scope, id: number, input: EmployeeInput, expected: Date | null, user: AuditUser, tx: Client = db) {
  const before = await tx.employee.findFirst({ where: { id, ...employeeWhere(companyId, scope) } });
  if (!before) throw new CoreError('Employee not found.');
  if (expected && before.updatedAt.getTime() !== expected.getTime()) throw new CoreError('Someone else changed this employee after you opened it. Reload the page and apply your change again.');
  await validate(companyId, input, before, tx);
  const employeeNo = input.employeeNo.trim();
  if (employeeNo !== before.employeeNo && (await tx.employee.findUnique({ where: { companyId_employeeNo: { companyId, employeeNo } } }))) throw new CoreError(`Employee number ${employeeNo} already exists.`);
  const data = { ...input, employeeNo, firstName: input.firstName.trim(), lastName: input.lastName.trim(), fullName: fullNameOf(input) };
  const after = await tx.employee.update({ where: { id }, data });
  await audit(user, AUDITED.filter((k) => show(before[k]) !== show(data[k]))
    .map((k) => ({ action: 'UPDATE', entity: 'Employee', entityLabel: `${after.employeeNo} ${after.fullName}`, entityId: String(id), field: k, oldValue: show(before[k]), newValue: show(data[k]), companyId })), tx);
  return after;
}

/** Deactivation instead of deletion: the employee, their history and their links stay. */
export async function setEmployeeActive(companyId: number, scope: Scope, id: number, active: boolean, user: AuditUser) {
  const before = await db.employee.findFirst({ where: { id, ...employeeWhere(companyId, scope) } });
  if (!before) throw new CoreError('Employee not found.');
  if (before.active === active) return;
  await db.employee.update({ where: { id }, data: { active } });
  await audit(user, { action: active ? 'REACTIVATE' : 'DEACTIVATE', entity: 'Employee', entityLabel: `${before.employeeNo} ${before.fullName}`, entityId: String(id), field: 'active', oldValue: before.active, newValue: active, companyId });
}

// ───────────────────────────── assignments

export interface AssignmentInput { positionId: number; startDate: Date; employmentTypeId: number | null; isPrimary: boolean }

/**
 * Places an employee on a position. The position must exist, be active, belong to the company and
 * (for a Structure Manager) lie in their scope; the unit is taken from the position. A new primary
 * assignment ends the previous primary one the day before it starts.
 */
export async function addAssignment(companyId: number, scope: Scope, employeeId: number, input: AssignmentInput, user: AuditUser, tx: Client = db) {
  const employee = await tx.employee.findFirst({ where: { id: employeeId, companyId, deletedAt: null } });
  if (!employee) throw new CoreError('Employee not found.');
  if (!employee.active) throw new CoreError('The employee is inactive.');
  const position = await tx.position.findFirst({ where: { id: input.positionId, companyId, deletedAt: null, ...positionWhere(scope) } });
  if (!position) throw new CoreError('Position not found.');
  if (!position.active) throw new CoreError(`Position ${position.pcode} is inactive.`);
  const orgUnitId = position.orgUnitId ?? position.unit3Id ?? position.unit2Id ?? position.unit1Id;
  if (!orgUnitId) throw new CoreError(`Position ${position.pcode} has no organisational unit.`);
  await checkLookup(companyId, SYSTEM_LOOKUPS.EMPLOYMENT_TYPE, input.employmentTypeId, 'Employment type', null, tx);
  if (input.isPrimary) {
    const current = await tx.employeeAssignment.findMany({ where: { employeeId, isPrimary: true, status: 'ACTIVE' } });
    for (const a of current) {
      if (a.startDate >= input.startDate) throw new CoreError(`The current primary assignment starts on ${day(a.startDate)}; the new one must start later.`);
      const end = new Date(input.startDate.getTime() - 86_400_000);
      await tx.employeeAssignment.update({ where: { id: a.id }, data: { endDate: end, status: 'ENDED' } });
      await audit(user, { action: 'END', entity: 'Assignment', entityLabel: employee.employeeNo, entityId: String(a.id), employeeId, orgUnitId: a.orgUnitId, field: 'endDate', newValue: day(end), companyId }, tx);
    }
  }
  const a = await tx.employeeAssignment.create({ data: { companyId, employeeId, positionId: position.id, orgUnitId, employmentTypeId: input.employmentTypeId, startDate: input.startDate, isPrimary: input.isPrimary, createdBy: user.name } });
  await audit(user, { action: 'CREATE', entity: 'Assignment', entityLabel: `${employee.employeeNo} → ${position.pcode}`, entityId: String(a.id), employeeId, orgUnitId, newValue: day(input.startDate), newValueJson: { employeeNo: employee.employeeNo, position: position.pcode, orgUnitId, startDate: day(input.startDate), isPrimary: input.isPrimary, employmentTypeId: input.employmentTypeId }, companyId }, tx);
  return a;
}

export async function endAssignment(companyId: number, scope: Scope, id: number, endDate: Date, user: AuditUser) {
  const a = await db.employeeAssignment.findFirst({ where: { id, companyId, ...(scope ? { orgUnitId: { in: [...scope.unitIds] } } : {}) }, include: { employee: true } });
  if (!a) throw new CoreError('Assignment not found.');
  if (a.status === 'ENDED') throw new CoreError('The assignment has already ended.');
  if (endDate < a.startDate) throw new CoreError('The end date is before the start date.');
  await db.employeeAssignment.update({ where: { id }, data: { endDate, status: 'ENDED' } });
  await audit(user, { action: 'END', entity: 'Assignment', entityLabel: a.employee.employeeNo, entityId: String(id), employeeId: a.employeeId, orgUnitId: a.orgUnitId, field: 'endDate', newValue: day(endDate), companyId });
}

// ───────────────────────────── login accounts

/** Links a login account to an employee (or unlinks it with null). One account per employee. */
export async function linkUserToEmployee(companyId: number, userId: number, employeeId: number | null, user: AuditUser) {
  const account = await db.user.findFirst({ where: { id: userId, companyId, platformOwner: false } });
  if (!account) throw new CoreError('User not found.');
  if (account.employeeId === employeeId) return;
  if (employeeId !== null) {
    const e = await db.employee.findFirst({ where: { id: employeeId, companyId, deletedAt: null } });
    if (!e) throw new CoreError('Employee not found.');
    const other = await db.user.findFirst({ where: { employeeId, NOT: { id: userId } } });
    if (other) throw new CoreError(`Employee ${e.employeeNo} is already linked to the account ${other.email}.`);
  }
  await db.user.update({ where: { id: userId }, data: { employeeId } });
  await audit(user, { action: 'UPDATE', entity: 'User', entityLabel: account.email, entityId: String(userId), field: 'employeeId', oldValue: account.employeeId, newValue: employeeId, companyId });
}
