import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/server/db';
import { allowed, getScope, getSession } from '@/server/auth';
import { moduleRes } from '@/platform/permissions';
import { positionWhere } from '@/server/scope';
import { employeeWhere } from '@/core/employees';

export const dynamic = 'force-dynamic';
const PAGE = 20;

/**
 * Options for the shared search select: ?source=positions|employees|units&q=…&page=1.
 * Server-side search and paging, limited to the caller's company, scope and active records.
 */
export async function GET(req: Request) {
  const user = await getSession();
  if (!user || user.role === 'PLATFORM' || !(await allowed(moduleRes('core'), 'VIEW'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const url = new URL(req.url);
  const source = url.searchParams.get('source');
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const skip = (page - 1) * PAGE;
  const scope = await getScope();
  const companyId = user.companyId ?? 1;
  let items: { value: string; label: string; hint?: string }[] = [];
  let total = 0;

  if (source === 'positions') {
    const where: Prisma.PositionWhereInput = { AND: [{ companyId, active: true, deletedAt: null }, positionWhere(scope), q ? { OR: [{ pcode: { contains: q, mode: 'insensitive' } }, { title: { contains: q, mode: 'insensitive' } }, { titleDetail: { contains: q, mode: 'insensitive' } }] } : {}] };
    total = await db.position.count({ where });
    items = (await db.position.findMany({ where, orderBy: { rowNo: 'asc' }, skip, take: PAGE, include: { orgUnit: true } }))
      .map((p) => ({ value: String(p.id), label: `${p.pcode} · ${p.titleDetail || p.title}`, hint: p.orgUnit?.name ?? '' }));
  } else if (source === 'employees') {
    const where: Prisma.EmployeeWhereInput = { AND: [employeeWhere(companyId, scope), { active: true }, q ? { OR: [{ employeeNo: { contains: q, mode: 'insensitive' } }, { fullName: { contains: q, mode: 'insensitive' } }] } : {}] };
    total = await db.employee.count({ where });
    items = (await db.employee.findMany({ where, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }], skip, take: PAGE }))
      .map((e) => ({ value: String(e.id), label: `${e.employeeNo} · ${e.fullName}` }));
  } else if (source === 'units') {
    const where: Prisma.OrgUnitWhereInput = { companyId, active: true, deletedAt: null, ...(scope ? { id: { in: [...scope.unitIds] } } : {}), ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { code: { contains: q, mode: 'insensitive' } }] } : {}) };
    total = await db.orgUnit.count({ where });
    items = (await db.orgUnit.findMany({ where, orderBy: [{ level: 'asc' }, { name: 'asc' }], skip, take: PAGE }))
      .map((u) => ({ value: String(u.id), label: u.name || '—', hint: `${u.code ?? ''} · ${u.type}` }));
  } else return NextResponse.json({ error: 'Unknown source' }, { status: 400 });

  return NextResponse.json({ items, total, page, more: skip + items.length < total });
}
