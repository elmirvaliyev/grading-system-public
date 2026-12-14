import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/server/db';
import { allowed, getSession } from '@/server/auth';
import { COMPETENCY_PARTICIPANTS } from '@/platform/permissions';

export const dynamic = 'force-dynamic';
const PAGE = 20;

/**
 * Accounts HR may choose as the rater of an assessment: ?q=…&page=1&exceptEmployee=…. Existing ACTIVE accounts of the
 * caller's company only — no account is created or activated here — and never the account of the employee assessed.
 */
export async function GET(req: Request) {
  const user = await getSession();
  if (!user || !['ADMIN', 'HR'].includes(user.role) || !(await allowed(COMPETENCY_PARTICIPANTS, 'EDIT', 'competency'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const url = new URL(req.url);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const except = Number(url.searchParams.get('exceptEmployee')) || null;
  const like = { contains: q, mode: 'insensitive' as const };
  const where: Prisma.UserWhereInput = { AND: [{ companyId: user.companyId ?? 1, platformOwner: false, active: true }, except ? { OR: [{ employeeId: null }, { employeeId: { not: except } }] } : {},
    q ? { OR: [{ name: like }, { email: like }, { employee: { is: { OR: [{ employeeNo: like }, { fullName: like }] } } }] } : {}] };
  const [total, rows] = await Promise.all([
    db.user.count({ where }),
    db.user.findMany({ where, orderBy: [{ name: 'asc' }, { id: 'asc' }], skip: (page - 1) * PAGE, take: PAGE, include: { employee: { select: { employeeNo: true, fullName: true } } } }),
  ]);
  const items = rows.map((u) => ({ value: String(u.id), label: u.name, hint: u.employee ? `${u.employee.employeeNo} · ${u.employee.fullName}` : u.email }));
  return NextResponse.json({ items, total, page, more: (page - 1) * PAGE + items.length < total });
}
