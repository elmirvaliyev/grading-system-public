import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/server/db';
import { allowed, getScope, getSession } from '@/server/auth';
import { COMPETENCY_PARTICIPANTS } from '@/platform/permissions';
import { employeeWhere } from '@/core/employees';
import { positionWhere } from '@/server/scope';

export const dynamic = 'force-dynamic';
const PAGE = 20;

/**
 * Employees to add to a competency period: ?periodId=…&q=…&page=1. Server-side search (number, name) and paging, the
 * caller's company and scope only. Each employee comes with the assignments in force on the period's reference date
 * (primary first) — what HR chooses from; the server checks the choice again when the plan is made.
 */
export async function GET(req: Request) {
  const user = await getSession();
  if (!user || !['ADMIN', 'HR'].includes(user.role) || !(await allowed(COMPETENCY_PARTICIPANTS, 'VIEW', 'competency'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const url = new URL(req.url);
  const companyId = user.companyId ?? 1;
  const period = await db.competencyPeriod.findFirst({ where: { id: Number(url.searchParams.get('periodId')) || 0, companyId } });
  if (!period) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const scope = await getScope();
  const on = period.referenceDate;
  const like = { contains: q, mode: 'insensitive' as const };
  const where: Prisma.EmployeeWhereInput = { AND: [employeeWhere(companyId, scope), q ? { OR: [{ employeeNo: like }, { fullName: like }] } : {}] };
  const [total, rows] = await Promise.all([
    db.employee.count({ where }),
    db.employee.findMany({ where, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }], skip: (page - 1) * PAGE, take: PAGE, include: {
      assignments: { where: { startDate: { lte: on }, OR: [{ endDate: null }, { endDate: { gte: on } }], position: positionWhere(scope) }, orderBy: [{ isPrimary: 'desc' }, { id: 'asc' }], include: { position: { select: { pcode: true, title: true, titleDetail: true } } } },
      competencyAssessments: { where: { periodId: period.id, status: { not: 'CANCELLED' } }, select: { assignmentId: true } },
    } }),
  ]);
  const items = rows.map((e) => ({
    id: e.id, employeeNo: e.employeeNo, name: e.fullName, active: e.active,
    assignments: e.assignments.map((a) => ({ id: a.id, primary: a.isPrimary, pcode: a.position.pcode, title: a.position.titleDetail || a.position.title, inPeriod: e.competencyAssessments.some((x) => x.assignmentId === a.id) })),
  }));
  return NextResponse.json({ items, total, page, more: (page - 1) * PAGE + items.length < total });
}
