import { dailyContext } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { requireAccess } from '@/server/auth';
import { PageHeader } from '@/components/ui';
import { NoActivePeriod, PeriodTag } from '../grading/_parts/period-state';
import { BudgetView } from '../grading/_parts/structure';

/** Budget of the ACTIVE period; a closed or archived one is in the period archive. */
export default async function BudgetPage({ searchParams }: { searchParams: Promise<{ v?: string; period?: string }> }) {
  const { t } = await getI18n();
  const { scope } = await requireAccess();
  const { ctx, pv, active, missing } = await dailyContext(await searchParams, 'budget');
  if (!pv || !active || !ctx.version) return <NoActivePeriod title={t('Budget Analysis')} missing={missing} basePath="/budget" hasActive={!!active} />;
  return (
    <>
      <PageHeader title={t('Budget Analysis')} subtitle={`${t('Monthly payroll if every employee is paid at the minimum, midpoint or maximum of the position’s grade')}${ctx.currency ? ` (${ctx.currency})` : ''}`}>
        <PeriodTag period={active} />
        <a href={`/api/export?type=budget&period=${pv.id}`} className="btn">{t('Export to Excel')}</a>
      </PageHeader>
      <BudgetView pv={pv} scope={scope} />
    </>
  );
}
