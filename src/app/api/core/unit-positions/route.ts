import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/server/db';
import { allowed, canEdit, getScope, getSession } from '@/server/auth';
import { CORE_POSITIONS, moduleRes } from '@/platform/permissions';
import { positionWhere } from '@/server/scope';
import { getActivePeriod } from '@/server/periods';

export const dynamic = 'force-dynamic';
const PAGE = 20;

/**
 * The positions of one organisational unit for the structure page dialog (roadmap F): ?unit=…&children=1&q=…&page=1.
 * Loaded only when the dialog opens; server-side search and paging. The caller's company and structure scope
 * apply; the grade is included only with the grading VIEW right (from the active period).
 */
export async function GET(req: Request) {
  const user = await getSession();
  if (!user || user.role === 'PLATFORM' || !(await allowed(CORE_POSITIONS, 'VIEW', 'core'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const url = new URL(req.url);
  const unitId = Number(url.searchParams.get('unit'));
  const children = url.searchParams.get('children') === '1';
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const companyId = user.companyId ?? 1;
  const units = await db.orgUnit.findMany({ where: { companyId, deletedAt: null }, select: { id: true, parentId: true, name: true, code: true, type: true } });
  const unit = units.find((u) => u.id === unitId);
  if (!unit) return NextResponse.json({ error: 'Unit not found' }, { status: 404 });
  const byId = new Map(units.map((u) => [u.id, u]));
  const path: string[] = [];
  for (let u: typeof unit | undefined = unit, g = 0; u && g < 50; u = u.parentId !== null ? byId.get(u.parentId) : undefined, g++) path.unshift(u.name);
  const ids = [unit.id];
  if (children) for (let i = 0; i < ids.length; i++) for (const u of units) if (u.parentId === ids[i]) ids.push(u.id);
  const scope = await getScope();
  const where: Prisma.PositionWhereInput = { AND: [{ companyId, deletedAt: null, orgUnitId: { in: ids } }, positionWhere(scope), q ? { OR: [{ pcode: { contains: q, mode: 'insensitive' } }, { title: { contains: q, mode: 'insensitive' } }, { titleDetail: { contains: q, mode: 'insensitive' } }] } : {}] };
  const [total, rows, seeGrading, mayEdit, mayDelete] = await Promise.all([
    db.position.count({ where }),
    db.position.findMany({ where, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }], skip: (page - 1) * PAGE, take: PAGE, select: { id: true, pcode: true, title: true, titleDetail: true, headcount: true, active: true, orgUnitId: true } }),
    allowed(moduleRes('grading'), 'VIEW'), allowed(CORE_POSITIONS, 'EDIT', 'core'), allowed(CORE_POSITIONS, 'DELETE', 'core'),
  ]);
  const period = seeGrading ? await getActivePeriod(db, companyId) : null;
  const grades = period ? new Map((await db.assessment.findMany({ where: { periodId: period.id, status: 'COMPLETED', positionId: { in: rows.map((r) => r.id) } }, select: { positionId: true, result: { select: { grade: true } } } })).map((a) => [a.positionId, a.result?.grade ?? null])) : null;
  return NextResponse.json({
    unit: { id: unit.id, name: unit.name, code: unit.code, type: unit.type, path },
    items: rows.map((r) => ({ id: r.id, pcode: r.pcode, title: r.titleDetail || r.title, headcount: r.headcount, active: r.active, unit: byId.get(r.orgUnitId!)?.name ?? '', unitId: r.orgUnitId, ...(grades ? { grade: grades.get(r.id) ?? null } : {}) })),
    total, page, more: (page - 1) * PAGE + rows.length < total,
    can: { edit: canEdit(user.role) && mayEdit, delete: canEdit(user.role) && mayDelete, grading: seeGrading },
  });
}
