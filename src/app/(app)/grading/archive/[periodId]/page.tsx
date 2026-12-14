import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { db } from '@/server/db';
import { requireAccess } from '@/server/auth';
import { isFrozen } from '@/server/period-close';
import { getContext } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { Notice, PageHeader, Tabs } from '@/components/ui';
import { fmtDate } from '@/lib/format';
import { PeriodTag } from '../../_parts/period-state';
import { ResultsTable, resultRows } from '../../_parts/results';
import { BudgetView, GradeStructureView, SalaryStructureView } from '../../_parts/structure';
import { ExportList, ReportTables } from '../../_parts/reports';

export const dynamic = 'force-dynamic';

const TABS: [string, string][] = [['results', 'Results'], ['structure', 'Grade Structure'], ['salary', 'Salary Structure'], ['budget', 'Budget Analysis'], ['reports', 'Reports']];
const EXPORT_OF: Record<string, string> = { results: 'grading', structure: 'structure', salary: 'structure', budget: 'budget' };

/**
 * One closed or archived period of the archive: only its results, read from its snapshot. Search, filters,
 * details and exports stay inside this period; nothing here evaluates or edits. The active period opens on
 * the daily screens instead.
 */
export default async function ArchivedPeriodPage({ params, searchParams }: { params: Promise<{ periodId: string }>; searchParams: Promise<{ tab?: string; q?: string; unit?: string; grade?: string; sort?: string; page?: string }> }) {
  const { periodId } = await params;
  const sp = await searchParams;
  const { user, scope } = await requireAccess();
  const { t } = await getI18n();
  const period = await db.evaluationPeriod.findFirst({ where: { id: Number(periodId) || 0, companyId: user.companyId ?? 1, domain: 'GRADING' }, include: { modelVersion: { select: { name: true } }, snapshots: { where: { current: true }, select: { closedAt: true, closeNo: true } } } });
  if (!period || period.status === 'DRAFT' || !period.modelVersionId) notFound();
  if (!isFrozen(period)) redirect('/grading');
  const pv = { ...period, modelVersionId: period.modelVersionId };
  const tab = TABS.some(([k]) => k === sp.tab) ? sp.tab! : 'results';
  const base = `/grading/archive/${period.id}`;
  const data = tab === 'results' ? await resultRows(pv, scope, sp) : null;
  const snap = period.snapshots[0];

  return (
    <>
      <PageHeader title={period.name} subtitle={data ? t('{n} of {m} positions · {version}', { n: data.rows.length, m: data.all.length, version: period.modelVersion?.name ?? '' }) : period.modelVersion?.name}>
        <PeriodTag period={period} />
        <Link href="/grading/archive" className="btn" data-archive-back>← {t('Back to the period archive')}</Link>
        {EXPORT_OF[tab] && <a href={`/api/export?type=${EXPORT_OF[tab]}&period=${period.id}`} className="btn">{t('Export to Excel')}</a>}
      </PageHeader>
      <Notice tone="blue">
        <span data-frozen>{snap
          ? t('Period "{name}" is {status}: shown as frozen on {date}.', { name: period.name, status: t(period.status.toLowerCase()), date: fmtDate(snap.closedAt) })
          : t('No snapshot: this period was never closed in the application. Its report reads the current data.')}</span>
      </Notice>
      <Tabs tabs={TABS} current={tab} basePath={base} />
      {tab === 'results' && data && <ResultsTable data={data} sp={sp} base={base} currency={(await getContext()).currency} />}
      {tab === 'structure' && <GradeStructureView pv={pv} scope={scope} resultsBase={base} />}
      {tab === 'salary' && <SalaryStructureView pv={pv} scope={scope} />}
      {tab === 'budget' && <BudgetView pv={pv} scope={scope} />}
      {tab === 'reports' && (
        <>
          <ExportList pv={pv} types={['assessments', 'grading', 'structure', 'budget', 'breakdowns', 'matrix']} />
          <ReportTables pv={pv} scope={scope} />
        </>
      )}
    </>
  );
}
