import { dailyContext } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { requireAccess } from '@/server/auth';
import { PageHeader } from '@/components/ui';
import { NoActivePeriod, PeriodTag } from '../grading/_parts/period-state';
import { GradeStructureView } from '../grading/_parts/structure';

/** Grade structure of the ACTIVE period; a closed or archived one is in the period archive. */
export default async function GradeStructurePage({ searchParams }: { searchParams: Promise<{ v?: string; period?: string }> }) {
  const { t } = await getI18n();
  const { scope } = await requireAccess();
  const { ctx, pv, active, missing } = await dailyContext(await searchParams, 'structure');
  if (!pv || !active || !ctx.version) return <NoActivePeriod title={t('Grade Structure')} missing={missing} basePath="/grade-structure" hasActive={!!active} />;
  return (
    <>
      <PageHeader title={t('Grade Structure')} subtitle={t('Score thresholds of every grade · {version}', { version: ctx.version.name })}>
        <PeriodTag period={active} />
        <a href={`/api/export?type=structure&period=${pv.id}`} className="btn">{t('Export to Excel')}</a>
      </PageHeader>
      <GradeStructureView pv={pv} scope={scope} resultsBase="/grading" />
    </>
  );
}
