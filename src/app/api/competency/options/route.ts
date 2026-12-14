import { NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/server/db';
import { allowed, getSession } from '@/server/auth';
import { COMPETENCY_LIBRARY } from '@/platform/permissions';

export const dynamic = 'force-dynamic';
const PAGE = 20;

/**
 * Active competencies of the caller's company to add to a profile: ?q=…&page=1, searched and paged on the server.
 * Each comes with the levels of its scale's current version (the levels a new line may require).
 */
export async function GET(req: Request) {
  const user = await getSession();
  if (!user || !['ADMIN', 'HR'].includes(user.role) || !(await allowed(COMPETENCY_LIBRARY, 'VIEW', 'competency'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const url = new URL(req.url);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const like = { contains: q, mode: 'insensitive' as const };
  const where: Prisma.CompetencyWhereInput = { companyId: user.companyId ?? 1, active: true, scale: { versions: { some: { status: 'ACTIVE' } } }, ...(q ? { OR: [{ code: like }, { nameAz: like }, { nameEn: like }] } : {}) };
  const [total, rows] = await Promise.all([
    db.competency.count({ where }),
    db.competency.findMany({ where, orderBy: { code: 'asc' }, skip: (page - 1) * PAGE, take: PAGE, include: { scale: { include: { versions: { where: { status: 'ACTIVE' }, include: { levels: true } } } } } }),
  ]);
  const items = rows.map((c) => ({
    id: c.id, code: c.code, nameAz: c.nameAz, nameEn: c.nameEn, scale: c.scale.code,
    levels: (c.scale.versions[0]?.levels ?? []).sort((a, b) => Number(a.score) - Number(b.score)).map((l) => ({ id: l.id, score: l.score, nameAz: l.nameAz, nameEn: l.nameEn })),
  }));
  return NextResponse.json({ items, total, page, more: (page - 1) * PAGE + items.length < total });
}
