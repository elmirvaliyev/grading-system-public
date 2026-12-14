import { notFound, redirect } from 'next/navigation';
import { requireAccess } from '@/server/auth';
import { isFrozen } from '@/server/period-close';
import { CalculationView, loadAssessment } from '../../../_parts/detail';

/**
 * Calculation details of a closed or archived period, from its snapshot. The assessment must belong to the
 * period of the link; one of the active period opens on the daily screen.
 */
export default async function ArchivedCalculation({ params }: { params: Promise<{ periodId: string; id: string }> }) {
  const { periodId, id } = await params;
  const { user, scope } = await requireAccess();
  const a = await loadAssessment(Number(id) || 0);
  if (!a || a.periodId !== Number(periodId) || a.period.companyId !== (user.companyId ?? 1)) notFound();
  if (a.period.status === 'ACTIVE') redirect(`/grading/${a.id}`);
  if (!isFrozen(a.period)) notFound();
  return <CalculationView a={a} scope={scope} archive />;
}
