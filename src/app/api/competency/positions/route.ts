import { NextResponse } from 'next/server';
import { db } from '@/server/db';
import { allowed, getScope, getSession } from '@/server/auth';
import { COMPETENCY_PROFILES } from '@/platform/permissions';
import { linkablePositions, positionChoices } from '@/core/competencies';

export const dynamic = 'force-dynamic';
const PAGE = 20;

/**
 * Positions to link a competency to: ?competencyId=…&q=…&page=1 (competencyId may be absent: a competency not saved
 * yet). Server-side search (PCODE, title, unit names at any level) and paging; only active positions of the caller's
 * company within their scope — the live (active) structure. Each item carries its full structure path and says where
 * the competency stands in that position's profile, so the choice is made knowing it.
 */
export async function GET(req: Request) {
  const user = await getSession();
  if (!user || !['ADMIN', 'HR'].includes(user.role) || !(await allowed(COMPETENCY_PROFILES, 'VIEW', 'competency'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const url = new URL(req.url);
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 100);
  const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
  const competencyId = Number(url.searchParams.get('competencyId')) || 0;
  const like = { contains: q, mode: 'insensitive' as const };
  const where = linkablePositions(user.companyId ?? 1, await getScope(), q ? { OR: [
    { pcode: like }, { title: like }, { titleDetail: like }, { titleEn: like }, { unit1: { name: like } }, { unit2: { name: like } }, { unit3: { name: like } },
  ] } : {});
  const [total, items] = await Promise.all([db.position.count({ where }), positionChoices(db, where, competencyId, { skip: (page - 1) * PAGE, take: PAGE })]);
  return NextResponse.json({ items, total, page, more: (page - 1) * PAGE + items.length < total });
}
