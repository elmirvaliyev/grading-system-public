import Link from 'next/link';
import { db } from '@/server/db';
import { requireAccess } from '@/server/auth';
import { getResultViews } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { Badge, Card, Empty, PageHeader } from '@/components/ui';
import { fmtDate, fmtDateTime, fmtInt } from '@/lib/format';

export const dynamic = 'force-dynamic';

const TONE = { CLOSED: 'amber', ARCHIVED: 'slate' } as const;

/**
 * Period archive (2026-10-28): the closed and archived evaluation periods, where past results are read — from
 * the snapshot taken when the period was closed. The daily screens show the active period only. The result
 * count is that of the user's own scope.
 */
export default async function PeriodArchivePage() {
  const { user, scope } = await requireAccess();
  const { t } = await getI18n();
  const periods = await db.evaluationPeriod.findMany({
    where: { companyId: user.companyId ?? 1, domain: 'GRADING', status: { in: ['CLOSED', 'ARCHIVED'] } },
    orderBy: [{ closedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }],
    include: { modelVersion: { select: { name: true } }, snapshots: { where: { current: true }, select: { closeNo: true, closedAt: true } } },
  });
  const counts = await Promise.all(periods.map((p) => (p.modelVersionId ? getResultViews({ ...p, modelVersionId: p.modelVersionId }, scope).then((v) => v.length) : 0)));

  return (
    <>
      <PageHeader title={t('Period archive')} subtitle={t('Closed and archived evaluation periods. Their results are shown as they were frozen when the period was closed.')}>
        <Link href="/grading" className="btn">{t('Grading Results')}</Link>
        <Link href="/grading/compare" className="btn">{t('Compare periods')}</Link>
      </PageHeader>
      <Card pad={false}>
        {periods.length === 0 ? <Empty><span data-archive-empty>{t('No evaluation period has been closed yet.')}</span></Empty> : (
          <table className="tbl" data-archive>
            <thead><tr><th>{t('Name')}</th><th>{t('Dates')}</th><th>{t('Status')}</th><th>{t('Closed')}</th><th>{t('Methodology version')}</th><th className="num">{t('Results')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {periods.map((p, i) => (
                <tr key={p.id} data-archive-period={p.id} data-archive-status={p.status}>
                  <td className="font-medium"><Link href={`/grading/archive/${p.id}`} className="text-brand-700 hover:underline">{p.name}</Link>
                    {!p.snapshots.length && <span className="block text-xs font-normal text-amber-800">{t('No snapshot: this period was never closed in the application. Its report reads the current data.')}</span>}
                  </td>
                  <td className="whitespace-nowrap text-xs">{fmtDate(p.startDate)} – {p.endDate ? fmtDate(p.endDate) : t('open')}</td>
                  <td><Badge tone={TONE[p.status as keyof typeof TONE] ?? 'slate'}>{t(p.status.toLowerCase())}</Badge></td>
                  <td className="whitespace-nowrap text-xs">{p.closedAt ? fmtDateTime(p.closedAt) : '—'}{p.closedBy && <span className="block text-slate-500">{p.closedBy}</span>}</td>
                  <td className="text-xs">{p.modelVersion?.name ?? '—'}</td>
                  <td className="num" data-archive-count>{fmtInt(counts[i])}</td>
                  <td className="text-right"><Link href={`/grading/archive/${p.id}`} className="btn btn-sm">{t('Open results')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
