import Link from 'next/link';
import { allowed, requireAccess } from '@/server/auth';
import { moduleRes } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { Badge, Card, Empty, Notice, PageHeader } from '@/components/ui';
import { fmtDate, fmtDateTime, fmtInt } from '@/lib/format';
import { archiveList, rangeOf, versionForDate } from '@/core/structure-archive';
import { businessToday } from '@/core/structure-activation';

export const dynamic = 'force-dynamic';

/**
 * Structure archive (docs/11 step F): the structure versions that were replaced, read from their frozen rows —
 * never from today's structure. A date finds the version that was in force on it; a day that only the active
 * version covers, or that no version covers, is said as such (the current structure is never shown in its place).
 * Counts are those of the user's own scope, applied to each archived tree.
 */
export default async function StructureArchivePage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const { user, scope } = await requireAccess();
  const { t } = await getI18n();
  const companyId = user.companyId ?? 1;
  const date = ((await searchParams).date ?? '').trim();
  const employees = await allowed(moduleRes('core'), 'VIEW');
  const { items, active } = await archiveList(companyId, { scope, employees });
  const today = await businessToday(companyId);
  const match = date ? await versionForDate(companyId, date, today) : null;
  const span = (v: { effectiveFrom: Date | null; effectiveTo: Date | null }) => {
    const r = rangeOf(v);
    return `${r.from ?? t('start unknown')} – ${r.to ?? t('open')}`;
  };

  return (
    <>
      <PageHeader title={t('Structure archive')} subtitle={t('Structure versions that were replaced, as they were frozen when they were replaced. Read only.')}>
        <Link href="/structures" className="btn">{t('Organisational Structure')}</Link>
      </PageHeader>
      {active && (
        <p className="mb-3 text-xs text-slate-600" data-archive-active={active.id}>
          {t('Active structure version:')} <span className="font-medium text-slate-900">{active.name}</span>
          {' · '}{t('in force from: {date}', { date: active.effectiveFrom ? fmtDate(active.effectiveFrom) : t('unknown') })}
          {' · '}{t('it is the current structure (Organisational Structure), not part of the archive')}
        </p>
      )}
      <Notice tone="blue">
        <span data-archive-limits>{t('An archived version shows its units, positions, codes, curation and KK as they were on its last day, when it was replaced. Changes made while it was in force (renames, headcount, new positions) are not versions of their own and are not shown day by day; they are in the audit log. Employees are read from the assignments as recorded when the version was replaced, for the chosen day.')}</span>
      </Notice>

      <Card title={t('Find the version of a date')} className="mb-4">
        <form method="get" className="flex flex-wrap items-end gap-3 text-sm" data-archive-date-form>
          <label className="flex flex-col gap-1"><span className="text-xs text-slate-500">{t('Date')}</span><input type="date" name="date" defaultValue={date} className="input" required /></label>
          <button type="submit" className="btn">{t('Find')}</button>
          <span className="text-xs text-slate-500">{t('today: {date}', { date: today })}</span>
        </form>
        {match && (
          <div className="mt-3 text-sm" data-archive-date-result={match.kind}>
            {match.kind === 'archived' && (
              <p>
                {t('On {date} the structure version "{name}" was in force ({span}).', { date, name: match.version.name, span: span(match.version) })}{' '}
                <Link href={`/structures/archive/${match.version.id}?day=${date}`} className="text-brand-700 hover:underline" data-archive-date-open={match.version.id}>{t('Open it for this day')}</Link>
                {match.startUnknown && <span className="mt-1 block text-amber-800" data-archive-start-unknown>{t('Its start is not known: it is not certain that it was already in force on this day. Only its last day is certain.')}</span>}
              </p>
            )}
            {match.kind === 'active' && (
              <p>{t('On {date} the active structure version "{name}" is in force: it is the current structure, not an archived one.', { date, name: match.version.name })}{' '}
                <Link href="/structures" className="text-brand-700 hover:underline">{t('Organisational Structure')}</Link>
                {match.startUnknown && <span className="mt-1 block text-amber-800">{t('Its start is not known: the structure before it was never recorded.')}</span>}
              </p>
            )}
            {match.kind === 'future' && <p className="text-amber-800">{t('The date is in the future (today is {date}).', { date: today })}</p>}
            {match.kind === 'none' && <p className="text-amber-800">{t('No structure version is known for this date. The current structure is not shown in its place.')}</p>}
            {match.kind === 'invalid' && <p className="text-red-800">{t('The date is not valid.')}</p>}
          </div>
        )}
      </Card>

      <Card pad={false}>
        {items.length === 0 ? <Empty><span data-archive-empty>{t('No structure version has been replaced yet. The archive fills when a new structure version is activated.')}</span></Empty> : (
          <table className="tbl" data-structure-archive>
            <thead><tr><th>{t('Name')}</th><th>{t('In force')}</th><th>{t('Archived')}</th><th className="num">{t('Units')}</th><th className="num">{t('Positions')}</th><th className="num">{t('Headcount')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {items.map(({ version: v, units, positions, headcount }) => (
                <tr key={v.id} data-archive-version={v.id}>
                  <td className="font-medium"><Link href={`/structures/archive/${v.id}`} className="text-brand-700 hover:underline">{v.name}</Link>
                    <span className="ml-2"><Badge>{t('Archived')}</Badge></span>
                    {!v.frozenDetail && <span className="block text-xs font-normal text-amber-800">{t('Frozen before curation and assignments were kept: they are not shown for this version.')}</span>}
                  </td>
                  <td className="whitespace-nowrap text-xs" data-archive-span>{span(v)}</td>
                  <td className="whitespace-nowrap text-xs">{v.archivedAt ? fmtDateTime(v.archivedAt) : '—'}{v.archivedBy && <span className="block text-slate-500">{v.archivedBy}</span>}</td>
                  <td className="num" data-archive-units>{fmtInt(units)}</td>
                  <td className="num" data-archive-positions>{fmtInt(positions)}</td>
                  <td className="num" data-archive-headcount>{fmtInt(headcount)}</td>
                  <td className="text-right"><Link href={`/structures/archive/${v.id}`} className="btn btn-sm">{t('Open')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
