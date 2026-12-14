import { dailyContext } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { requireAccess } from '@/server/auth';
import { Notice, PageHeader } from '@/components/ui';
import { db } from '@/server/db';
import { NoActivePeriod, PeriodTag } from './_parts/period-state';
import { ResultsTable, resultRows } from './_parts/results';

/** Results of the ACTIVE period only; a link to a closed or archived period moves to the period archive. */
export default async function GradingPage({ searchParams }: { searchParams: Promise<{ v?: string; period?: string; q?: string; unit?: string; grade?: string; sort?: string; page?: string }> }) {
  const sp = await searchParams;
  const { t } = await getI18n();
  const { scope } = await requireAccess();
  const { ctx, pv, active, missing } = await dailyContext(sp);
  if (!pv || !active || !ctx.version) return <NoActivePeriod title={t('Grading Results')} missing={missing} basePath="/grading" hasActive={!!active} />;
  const data = await resultRows(pv, scope, sp);
  // after a structure activation: results whose inputs moved, not recalculated yet (no silent "still valid")
  // (only the user's own scope: the results listed above)
  const review = new Map((await db.assessment.findMany({ where: { periodId: pv.id, reviewReason: { not: null }, id: { in: data.all.map((r) => r.assessmentId) } }, select: { id: true, reviewReason: true } })).map((a) => [a.id, a.reviewReason!]));

  return (
    <>
      <PageHeader title={t('Grading Results')} subtitle={t('{n} of {m} positions · {version}', { n: data.rows.length, m: data.all.length, version: ctx.version.name })}>
        <PeriodTag period={active} />
        <a href={`/api/export?type=grading&period=${pv.id}`} className="btn">{t('Export to Excel')}</a>
      </PageHeader>
      {review.size > 0 && <Notice><span data-review-count={review.size}>{t('{n} result(s) were calculated before a structure change moved their inputs; they need a review (a recalculation of the period updates them).', { n: review.size })}</span></Notice>}
      <ResultsTable data={data} sp={sp} base="/grading" currency={ctx.currency} review={review} />
    </>
  );
}
