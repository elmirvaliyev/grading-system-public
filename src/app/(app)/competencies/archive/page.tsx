import Link from 'next/link';
import { db } from '@/server/db';
import { requireAccess } from '@/server/auth';

import { archivePeriods, ARCHIVE_STATUSES, recordedScopeWhere } from '@/core/competency-archive';
import { getI18n } from '@/i18n/server';
import { Pager } from '@/components/pager';
import { Card, Empty, PageHeader } from '@/components/ui';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { PeriodBadge } from '../_parts';

export const dynamic = 'force-dynamic';

/** The archive of competency periods (G3.2): closed and archived periods only, read only, paged in the database. */
export default async function CompetencyArchivePage({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const { user, scope } = await requireAccess('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const { q = '', status = '', page = '1' } = await searchParams;
  const list = await archivePeriods(db, user.companyId ?? 1, { q, status }, Number(page));
  // live counts in the user's scope: a completed result of a closed period may still be published after the close
  const ids = list.rows.map((p) => p.id);
  const counts = ids.length ? await db.competencyAssessment.groupBy({ by: ['periodId', 'status'], where: { periodId: { in: ids }, ...recordedScopeWhere(scope) }, _count: { _all: true } }) : [];
  const count = (periodId: number, pick: (s: string) => boolean) => counts.filter((c) => c.periodId === periodId && pick(c.status)).reduce((n, c) => n + c._count._all, 0);
  const link = (n: number) => `/competencies/archive?${new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}), page: String(n) })}`;
  return (
    <>
      <PageHeader title={t('Period archive')} subtitle={t('Closed and archived competency periods with their results as recorded. Read only.')}>
        <Link className="btn" href="/competencies/compare">{t('Period comparison')}</Link>
        <Link className="btn" href="/competencies/periods">{t('Competency periods')}</Link>
      </PageHeader>
      <form className="mb-3 flex flex-wrap items-end gap-2">
        <label className="block"><span className="label">{t('Search')}</span><input name="q" defaultValue={q} className="input w-64" placeholder={t('Period name')} /></label>
        <label className="block"><span className="label">{t('Status')}</span>
          <select name="status" defaultValue={status} className="input"><option value="">{t('All')}</option>{ARCHIVE_STATUSES.map((s) => <option key={s} value={s}>{t(s === 'CLOSED' ? 'Closed' : 'Archived')}</option>)}</select></label>
        <button className="btn">{t('Filter')}</button>
      </form>
      <Card pad={false}>
        {list.rows.length === 0 ? <Empty>{t('No closed competency period yet.')}</Empty> : (
          <table className="tbl" data-archive-periods={list.total}>
            <thead><tr><th>{t('Name')}</th><th>{t('Period')}</th><th>{t('Reference date')}</th><th>{t('Model (as at closing)')}</th><th className="num">{t('Participants')}</th><th className="num">{t('Published')}</th><th>{t('Closed')}</th><th>{t('Status')}</th></tr></thead>
            <tbody>
              {list.rows.map((p) => (
                <tr key={p.id} data-archive-period={p.name}>
                  <td><Link href={`/competencies/archive/${p.id}`} className="font-medium text-brand-700 hover:underline">{p.name}</Link></td>
                  <td className="whitespace-nowrap text-xs">{fmtDate(p.startDate)} — {fmtDate(p.endDate)}</td>
                  <td className="whitespace-nowrap text-xs">{fmtDate(p.referenceDate)}</td>
                  <td className="text-xs">{p.summary ? `${p.summary.model.code} v${p.summary.model.versionNo} · ${locale === 'az' ? p.summary.model.nameAz : p.summary.model.nameEn}` : '—'}</td>
                  <td className="num">{count(p.id, (s) => s !== 'CANCELLED')}</td>
                  <td className="num">{count(p.id, (s) => s === 'PUBLISHED')}</td>
                  <td className="whitespace-nowrap text-xs">{p.closedAt ? fmtDateTime(p.closedAt) : '—'}</td>
                  <td><PeriodBadge status={p.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Pager current={list.current} pages={list.pages} link={link} />
    </>
  );
}
