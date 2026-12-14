// Data quality checks over the core master data. Read-only: each check reports how many records are
// affected and a few examples, limited to what the user may see.

import { db } from '@/server/db';
import { positionWhere, type Scope } from '@/server/scope';
import { employeeWhere } from './employees';

export type Severity = 'error' | 'warning' | 'info';
export interface QualityIssue { code: string; severity: Severity; count: number; examples: { label: string; href: string }[] }

const EXAMPLES = 8;

export async function qualityReport(companyId: number, scope: Scope): Promise<QualityIssue[]> {
  const pos = { companyId, deletedAt: null, ...positionWhere(scope) };
  const emp = employeeWhere(companyId, scope);
  const unitIds = scope ? { id: { in: [...scope.unitIds] } } : {};
  const out: QualityIssue[] = [];
  const add = (code: string, severity: Severity, count: number, examples: { label: string; href: string }[]) => out.push({ code, severity, count, examples });
  const posEx = (rows: { id: number; pcode: string; title: string }[]) => rows.map((p) => ({ label: `${p.pcode} · ${p.title}`, href: `/positions/${p.id}` }));
  const empEx = (rows: { id: number; employeeNo: string; fullName: string }[]) => rows.map((e) => ({ label: `${e.employeeNo} · ${e.fullName}`, href: `/core/employees/${e.id}` }));

  // positions
  const noUnit = { ...pos, orgUnitId: null };
  add('position-no-unit', 'error', await db.position.count({ where: noUnit }), posEx(await db.position.findMany({ where: noUnit, take: EXAMPLES })));
  const inactiveUnit = { ...pos, active: true, orgUnit: { active: false } };
  add('position-inactive-unit', 'warning', await db.position.count({ where: inactiveUnit }), posEx(await db.position.findMany({ where: inactiveUnit, take: EXAMPLES })));

  // headcount: more people on a position than approved
  const withHeadcount = await db.position.findMany({ where: { ...pos, approvedHeadcount: { not: null } }, select: { id: true, pcode: true, title: true, approvedHeadcount: true, _count: { select: { assignments: { where: { status: 'ACTIVE' } } } } } });
  const over = withHeadcount.filter((p) => p._count.assignments > (p.approvedHeadcount ?? 0));
  add('position-over-headcount', 'warning', over.length, posEx(over.slice(0, EXAMPLES)));

  // employees
  const noAssignment = { AND: [emp, { active: true, assignments: { none: { status: 'ACTIVE' } } }] };
  add('employee-no-assignment', 'warning', await db.employee.count({ where: noAssignment }), empEx(await db.employee.findMany({ where: noAssignment, take: EXAMPLES })));
  const actives = await db.employee.findMany({ where: { AND: [emp, { active: true }] }, select: { id: true, employeeNo: true, fullName: true, email: true, statusId: true, assignments: { where: { status: 'ACTIVE' }, select: { isPrimary: true, position: { select: { active: true } } } } } });
  const multiPrimary = actives.filter((e) => e.assignments.filter((a) => a.isPrimary).length > 1);
  add('employee-multiple-primary', 'error', multiPrimary.length, empEx(multiPrimary.slice(0, EXAMPLES)));
  const onInactive = actives.filter((e) => e.assignments.some((a) => !a.position.active));
  add('employee-inactive-position', 'warning', onInactive.length, empEx(onInactive.slice(0, EXAMPLES)));
  const noStatus = actives.filter((e) => e.statusId === null);
  add('employee-no-status', 'info', noStatus.length, empEx(noStatus.slice(0, EXAMPLES)));
  const byEmail = new Map<string, typeof actives>();
  for (const e of actives) if (e.email) byEmail.set(e.email.toLowerCase(), [...(byEmail.get(e.email.toLowerCase()) ?? []), e]);
  const dup = [...byEmail.values()].filter((l) => l.length > 1).flat();
  add('employee-duplicate-email', 'warning', dup.length, empEx(dup.slice(0, EXAMPLES)));

  // structure
  const untyped = { companyId, deletedAt: null, unitTypeId: null, ...unitIds };
  add('unit-no-type', 'error', await db.orgUnit.count({ where: untyped }), (await db.orgUnit.findMany({ where: untyped, take: EXAMPLES })).map((u) => ({ label: u.name || '—', href: '/structures' })));

  // vacancies are information, not an error
  const vacant = { ...pos, active: true, assignments: { none: { status: 'ACTIVE' } } };
  add('position-vacant', 'info', await db.position.count({ where: vacant }), posEx(await db.position.findMany({ where: vacant, take: EXAMPLES, orderBy: { rowNo: 'asc' } })));

  // accounts not linked to an employee (only meaningful organisation-wide)
  if (!scope) {
    const unlinked = { companyId, platformOwner: false, active: true, employeeId: null };
    add('user-no-employee', 'info', await db.user.count({ where: unlinked }), (await db.user.findMany({ where: unlinked, take: EXAMPLES })).map((u) => ({ label: u.email, href: '/admin/users' })));
  }
  return out;
}
