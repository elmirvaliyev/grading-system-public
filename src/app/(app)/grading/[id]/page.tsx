import { notFound, redirect } from 'next/navigation';
import { requireAccess } from '@/server/auth';
import { isFrozen } from '@/server/period-close';
import { CalculationView, loadAssessment } from '../_parts/detail';

/**
 * Calculation details on the daily screen: an assessment of the ACTIVE period. One of a closed or archived
 * period opens in the period archive (from its snapshot); one of a draft period is not a result.
 */
export default async function CalculationDetails({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, scope } = await requireAccess();
  const a = await loadAssessment(Number(id) || 0);
  if (!a || a.period.companyId !== (user.companyId ?? 1)) notFound();
  if (isFrozen(a.period)) redirect(`/grading/archive/${a.periodId}/${a.id}`);
  if (a.period.status !== 'ACTIVE') notFound();
  return <CalculationView a={a} scope={scope} archive={false} />;
}
