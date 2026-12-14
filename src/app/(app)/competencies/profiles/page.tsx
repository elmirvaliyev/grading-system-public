import Link from 'next/link';
import type { Prisma } from '@prisma/client';
import { db } from '@/server/db';
import { requireAccess } from '@/server/auth';
import { positionWhere } from '@/server/scope';
import { positionPath } from '@/core/competencies';
import { getI18n } from '@/i18n/server';
import { Pager } from '@/components/pager';
import { Card, Empty, PageHeader } from '@/components/ui';
import { range, VersionBadge } from '../_parts';

export const dynamic = 'force-dynamic';
const PAGE = 50;

/** Positions with the state of their competency profile (stage G1); search, filter and paging in the database. */
export default async function ProfilesPage({ searchParams }: { searchParams: Promise<{ q?: string; state?: string; inactive?: string; page?: string }> }) {
  const { user, scope } = await requireAccess('ADMIN', 'HR');
  const { t } = await getI18n();
  const { q = '', state = 'all', inactive = '', page = '1' } = await searchParams;
  const like = { contains: q.trim(), mode: 'insensitive' as const };
  const has = (status: string): Prisma.PositionWhereInput => ({ competencyProfiles: { some: { status } } });
  const where: Prisma.PositionWhereInput = { AND: [
    { companyId: user.companyId ?? 1, deletedAt: null, ...(inactive ? {} : { active: true }) }, positionWhere(scope),
    q.trim() ? { OR: [{ pcode: like }, { title: like }, { titleDetail: like }, { unit1: { name: like } }, { unit2: { name: like } }, { unit3: { name: like } }] } : {},
    state === 'active' ? has('ACTIVE') : state === 'draft' ? has('DRAFT') : state === 'none' ? { competencyProfiles: { none: { status: { in: ['ACTIVE', 'DRAFT'] } } } } : {},
  ] };
  const total = await db.position.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const rows = await db.position.findMany({ where, orderBy: { pcode: 'asc' }, skip: (current - 1) * PAGE, take: PAGE, include: {
    unit1: { select: { name: true } }, unit2: { select: { name: true } }, unit3: { select: { name: true } },
    competencyProfiles: { where: { status: { in: ['ACTIVE', 'DRAFT'] } }, include: { _count: { select: { items: true } } } },
  } });
  const link = (p: number) => `/competencies/profiles?${new URLSearchParams({ ...(q ? { q } : {}), state, ...(inactive ? { inactive } : {}), page: String(p) })}`;

  return (
    <>
      <PageHeader title={t('Position profiles')} subtitle={t('The competencies each position requires, by the position’s stable identity: a PCODE change or a new structure version keeps the profile.')}>
        <Link className="btn" href="/competencies">{t('Competency library')}</Link>
      </PageHeader>
      <form className="mb-3 flex flex-wrap items-end gap-2" data-profile-filter>
        <label className="block"><span className="label">{t('Search')}</span><input name="q" defaultValue={q} className="input w-64" placeholder={t('PCODE, title or unit')} /></label>
        <label className="block"><span className="label">{t('Profile')}</span>
          <select name="state" defaultValue={state} className="input">
            <option value="all">{t('All')}</option><option value="active">{t('With an active profile')}</option><option value="draft">{t('With a draft')}</option><option value="none">{t('Without a profile')}</option>
          </select></label>
        <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="inactive" value="1" defaultChecked={!!inactive} /> {t('Include inactive positions')}</label>
        <button className="btn">{t('Filter')}</button>
      </form>
      <Card title={t('{n} positions', { n: total })} pad={false}>
        {rows.length === 0 ? <Empty>{t('Nothing found.')}</Empty> : (
          <table className="tbl" data-profiles={total}>
            <thead><tr><th>PCODE</th><th>{t('Position')}</th><th>{t('Structure')}</th><th>{t('Active profile')}</th><th>{t('Draft')}</th></tr></thead>
            <tbody>
              {rows.map((p) => {
                const a = p.competencyProfiles.find((x) => x.status === 'ACTIVE'), d = p.competencyProfiles.find((x) => x.status === 'DRAFT');
                return (
                  <tr key={p.id} data-profile-position={p.pcode}>
                    <td className="whitespace-nowrap font-mono text-xs">{p.pcode}</td>
                    <td><Link href={`/competencies/profiles/${p.id}`} className="font-medium text-brand-700 hover:underline">{p.titleDetail || p.title}</Link>{!p.active && <span className="ml-1 text-xs text-slate-500">({t('inactive')})</span>}</td>
                    <td className="text-xs text-slate-500">{positionPath(p) || '—'}</td>
                    <td className="text-xs">{a ? <>v{a.no} · {t('{n} competencies', { n: a._count.items })} · {range(a.effectiveFrom, a.effectiveTo)}</> : '—'}</td>
                    <td>{d ? <span className="inline-flex items-center gap-1 text-xs">v{d.no} <VersionBadge status="DRAFT" /> {t('{n} competencies', { n: d._count.items })}</span> : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
      <Pager current={current} pages={pages} link={link} />
    </>
  );
}
