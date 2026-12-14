import Link from 'next/link';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { Pager } from '@/components/pager';
import { Card, Empty, PageHeader } from '@/components/ui';
import { fmtDate } from '@/lib/format';
import { AssessmentBadge } from '../../competencies/_parts';

export const dynamic = 'force-dynamic';
const PAGE = 50;

/**
 * The rater's work list (G2.3): only the assessments assigned to the signed-in user, paged in the database — and only
 * of active periods (G3): a closed or archived period is no daily task, and nothing of the past is shown in its place.
 */
export default async function MyAssessmentsPage({ searchParams }: { searchParams: Promise<{ show?: string; page?: string }> }) {
  const user = await requireUser();
  const { t } = await getI18n();
  const { show = 'open', page = '1' } = await searchParams;
  const where = { companyId: user.companyId ?? 1, raterUserId: user.id, period: { status: 'ACTIVE' }, status: show === 'open' ? { in: ['DRAFT', 'RETURNED'] } : { not: 'CANCELLED' } };
  const total = await db.competencyAssessment.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const rows = await db.competencyAssessment.findMany({ where, orderBy: [{ status: 'asc' }, { employeeName: 'asc' }], skip: (current - 1) * PAGE, take: PAGE, include: { period: { select: { name: true, endDate: true } }, _count: { select: { items: { where: { supersededAt: null } } } } } });
  const answered = rows.length ? await db.competencyAnswer.groupBy({ by: ['assessmentId'], where: { assessmentId: { in: rows.map((r) => r.id) }, current: true, item: { supersededAt: null } }, _count: { _all: true } }) : [];
  return (
    <>
      <PageHeader title={t('My assessments')} subtitle={t('Competency assessments assigned to you as their rater.')}>
        <Link className={`btn ${show === 'open' ? 'btn-primary' : ''}`} href="/my/assessments">{t('To do')}</Link>
        <Link className={`btn ${show === 'all' ? 'btn-primary' : ''}`} href="/my/assessments?show=all">{t('All')}</Link>
      </PageHeader>
      <Card pad={false}>
        {rows.length === 0 ? <Empty>{show === 'open' ? t('Nothing to assess right now.') : t('No assessment of an active period is assigned to you.')}</Empty> : (
          <table className="tbl" data-my-assessments={total}>
            <thead><tr><th>{t('Employee')}</th><th>{t('Position')}</th><th>{t('Period')}</th><th className="num">{t('Answered')}</th><th>{t('Status')}</th></tr></thead>
            <tbody>{rows.map((a) => (
              <tr key={a.id} data-my-assessment={a.employeeNo}>
                <td><Link href={`/my/assessments/${a.id}`} className="font-medium text-brand-700 hover:underline">{a.employeeNo} · {a.employeeName}</Link>{!a.isPrimary && <span className="ml-1 text-xs text-amber-800">({t('additional assignment')})</span>}</td>
                <td className="text-xs"><span className="font-mono">{a.pcode}</span> · {a.positionTitle}</td>
                <td className="text-xs">{a.period.name}<div className="text-slate-500">{t('until {date}', { date: fmtDate(a.period.endDate) })}</div></td>
                <td className="num">{answered.find((x) => x.assessmentId === a.id)?._count._all ?? 0} / {a._count.items}</td>
                <td><AssessmentBadge status={a.status} /></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Card>
      <Pager current={current} pages={pages} link={(p) => `/my/assessments?show=${show}&page=${p}`} />
    </>
  );
}
