import { NextResponse } from 'next/server';
import { allowed, getScope, getSession } from '@/server/auth';
import { CORE_POSITIONS, CORE_STRUCTURE, moduleRes } from '@/platform/permissions';
import { archivePositions } from '@/core/structure-archive';

export const dynamic = 'force-dynamic';

/**
 * The positions of one unit of an ARCHIVED structure version (docs/11 step F): ?unit=<row id>&children=1&q=…&page=1&day=…
 * Read only, from the frozen rows. The current rights and the current structure grants apply to the archived tree;
 * employees (frozen assignments of the day) only with the employee right. Another company's version: not found.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession();
  if (!user || user.role === 'PLATFORM' || !(await allowed(CORE_STRUCTURE, 'VIEW', 'core')) || !(await allowed(CORE_POSITIONS, 'VIEW', 'core'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const url = new URL(req.url);
  const data = await archivePositions(user.companyId ?? 1, Number((await params).id) || 0, Number(url.searchParams.get('unit')) || 0, {
    children: url.searchParams.get('children') === '1', q: url.searchParams.get('q') ?? '', page: Number(url.searchParams.get('page')) || 1, day: url.searchParams.get('day'),
    scope: await getScope(), employees: await allowed(moduleRes('core'), 'VIEW'),
  });
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const { day, detail, unit, items, total, page, more } = data;
  return NextResponse.json({ day, detail, unit, items, total, page, more });
}
