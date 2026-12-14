// The period line and the empty states of the daily result screens and the period archive (2026-10-28):
// the daily screens show the ACTIVE period only, past periods open in the archive.

import Link from 'next/link';
import { getSession } from '@/server/auth';
import { levelsOfRoute } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { Badge, Notice, PageHeader } from '@/components/ui';
import { fmtDate } from '@/lib/format';

type PeriodLine = { name: string; status: string; startDate: Date | null; endDate: Date | null };
const TONE = { ACTIVE: 'green', CLOSED: 'amber', ARCHIVED: 'slate' } as const;

/** "Active period: <name> · <from> – <to>" in a page header. */
export async function PeriodTag({ period }: { period: PeriodLine }) {
  const { t } = await getI18n();
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs" data-period-tag data-period-tag-status={period.status}>
      <span className="text-slate-500">{period.status === 'ACTIVE' ? t('Active period:') : t('Evaluation period:')}</span>
      <span className="font-medium text-slate-900">{period.name}</span>
      <span className="text-slate-500">{fmtDate(period.startDate)} – {period.endDate ? fmtDate(period.endDate) : t('open')}</span>
      {period.status !== 'ACTIVE' && <Badge tone={TONE[period.status as keyof typeof TONE] ?? 'slate'}>{t(period.status.toLowerCase())}</Badge>}
    </span>
  );
}

/**
 * A daily screen without a period to show: no active period, or a link to a period that does not exist.
 * Never a substitute period. The links follow the user's rights (the periods page is ADMIN / HR).
 */
export async function NoActivePeriod({ title, missing, basePath, hasActive }: { title: string; missing: boolean; basePath: string; hasActive: boolean }) {
  const { t } = await getI18n();
  const user = await getSession();
  const manage = !!user && (levelsOfRoute('/grading/periods') ?? []).includes(user.role);
  return (
    <>
      <PageHeader title={title} />
      <Notice tone={missing ? 'red' : 'amber'}>
        <span data-no-active-period={missing ? 'missing' : 'none'}>
          {missing ? t('The evaluation period of this link was not found. No other period is shown in its place.') : t('There is no active evaluation period.')}
        </span>
        {!missing && <span className="block">{t('Past periods and their results are in the period archive.')}</span>}
      </Notice>
      <div className="flex flex-wrap gap-2">
        {missing && hasActive && <Link href={basePath} className="btn btn-primary">{t('Open the active period')}</Link>}
        {manage && <Link href="/grading/periods" className="btn">{hasActive ? t('Evaluation periods') : t('Create or activate a period')}</Link>}
        <Link href="/grading/archive" className="btn">{t('Period archive')}</Link>
      </div>
    </>
  );
}
