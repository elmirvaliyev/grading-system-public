import { dailyContext } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { requireAccess } from '@/server/auth';
import { PageHeader } from '@/components/ui';
import { NoActivePeriod, PeriodTag } from '../grading/_parts/period-state';
import { SalaryStructureView } from '../grading/_parts/structure';

/** Salary structure of the ACTIVE period; a closed or archived one is in the period archive. */
export default async function SalaryStructurePage({ searchParams }: { searchParams: Promise<{ v?: string; period?: string }> }) {
  const { t } = await getI18n();
  const { scope } = await requireAccess();
  const { ctx, pv, active, missing } = await dailyContext(await searchParams, 'salary');
  if (!pv || !active || !ctx.version) return <NoActivePeriod title={t('Salary Structure')} missing={missing} basePath="/salary-structure" hasActive={!!active} />;
  return (
    <>
      <PageHeader title={t('Salary Structure')} subtitle={`${t('Minimum, midpoint and maximum salary of every grade')}${ctx.currency ? ` (${ctx.currency})` : ''} · ${ctx.version.name}`}>
        <PeriodTag period={active} />
        <a href={`/api/export?type=structure&period=${pv.id}`} className="btn">{t('Export to Excel')}</a>
      </PageHeader>
      <SalaryStructureView pv={pv} scope={scope} />
    </>
  );
}
