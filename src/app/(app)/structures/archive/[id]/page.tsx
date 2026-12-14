import Link from 'next/link';
import { notFound } from 'next/navigation';
import { allowed, requireAccess } from '@/server/auth';
import { CORE_POSITIONS, moduleRes } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { ActiveBadge } from '@/components/manage';
import { Card, Notice, PageHeader } from '@/components/ui';
import { ArchivePositionsDialog } from '@/components/archive-positions-dialog';
import { fmtDateTime, fmtInt } from '@/lib/format';
import { archiveTree } from '@/core/structure-archive';

export const dynamic = 'force-dynamic';

/**
 * One archived structure version (docs/11 step F): its frozen tree — names, codes, coding levels, unit types, curation
 * head and KK as on its last day — and the employees of a chosen day of the version from the frozen assignments.
 * Read only: no edit, deactivate or delete here, and the server refuses any write to an archived version.
 */
export default async function StructureArchiveVersionPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ day?: string }> }) {
  const { user, scope } = await requireAccess();
  const { t, locale } = await getI18n();
  const id = Number((await params).id) || 0;
  const wanted = (await searchParams).day ?? null;
  const [employees, seePositions, mayExport, mayExportPeople] = await Promise.all([
    allowed(moduleRes('core'), 'VIEW'), allowed(CORE_POSITIONS, 'VIEW', 'core'), allowed(CORE_POSITIONS, 'EXPORT', 'core'), allowed(moduleRes('core'), 'EXPORT'),
  ]);
  const tree = await archiveTree(user.companyId ?? 1, id, { scope, employees }, wanted);
  if (!tree) notFound();
  const v = tree.version;
  const label = (x: { az: string; en: string } | null) => (x ? (locale === 'en' ? x.en : x.az) : null);

  return (
    <>
      <PageHeader title={v.name} subtitle={t('Archived structure version — read only')}>
        <Link href="/structures/archive" className="btn">{t('Structure archive')}</Link>
        {mayExport && <a className="btn" href={`/api/structure-archive/${v.id}/export`} data-archive-export>{t('Export to Excel')}</a>}
      </PageHeader>
      <div className="mb-3 grid gap-1 text-xs text-slate-600 sm:grid-cols-2" data-archive-head={v.id}>
        <p>{t('In force:')} <span className="font-medium text-slate-900" data-archive-span>{tree.range.from ?? t('start unknown')} – {tree.range.to}</span></p>
        <p>{t('Archived:')} {v.archivedAt ? fmtDateTime(v.archivedAt) : '—'}{v.archivedBy ? ` · ${v.archivedBy}` : ''}</p>
        {tree.range.from === null && <p className="text-amber-800 sm:col-span-2" data-archive-start-unknown>{v.migrated
          ? t('The start of this version is not known: it is the structure that was in the system when the versions were introduced{at}. Its earlier history was never recorded and is not reconstructed.', { at: v.migratedAt ? ` (${fmtDateTime(v.migratedAt)})` : '' })
          : t('The start of this version is not known (the first version of the installation).')}</p>}
      </div>
      <Notice tone="blue">
        <span data-archive-limits>{t('Units, positions, codes, curation and KK as they were on {date}, the last day of the version (when it was replaced). Changes made while it was in force are not shown day by day; they are in the audit log.', { date: tree.range.to ?? '' })}</span>
        {employees && v.frozenDetail && <span className="mt-1 block">{t('Employees: the assignments as recorded when the version was replaced, on {date}.', { date: tree.day })}</span>}
        {employees && v.frozenDetail && <span className="mt-1 block" data-archive-employee-limits>{t("Which position an employee held on the chosen day comes from the assignment's own dates and is exact. The unit is the unit of that position on the last day: if a position moved to another unit while the version was in force, its employees are shown under the later unit for the earlier days too (the dialog then names the unit the assignment recorded). Assignments entered after the version was replaced are not in the archive.")}</span>}
      </Notice>
      {!v.frozenDetail && <Notice><span data-archive-no-detail>{t('This version was frozen before the curation, the lookup names and the assignments were kept with it. They are not shown, and they are not filled in from today\'s data.')}</span></Notice>}
      {tree.outside && <Notice><span data-archive-outside>{t('The chosen day is not a day of this version; its last day {date} is shown.', { date: tree.day })}</span></Notice>}

      {employees && v.frozenDetail && (
        <form method="get" className="mb-4 flex flex-wrap items-end gap-3 text-sm" data-archive-day-form>
          <label className="flex flex-col gap-1"><span className="text-xs text-slate-500">{t('Employees on')}</span>
            <input type="date" name="day" defaultValue={tree.day} min={tree.range.from ?? undefined} max={tree.range.to ?? undefined} className="input" /></label>
          <button type="submit" className="btn">{t('Show')}</button>
        </form>
      )}

      <Card pad={false}>
        <table className="tbl" data-archive-tree>
          <thead><tr>
            <th>{t('Unit')}</th><th>{t('Code')}</th><th>{t('Coding level')}</th><th>{t('Type')}</th><th className="num">{t('Level')}</th><th>KK</th>{employees && <th>{t('Curation head')}</th>}
            <th className="num">{t('Positions')}</th><th className="num">{t('Headcount')}</th>{employees && v.frozenDetail && <th className="num">{t('Employees')}</th>}<th>{t('Status')}</th>
          </tr></thead>
          <tbody>
            {tree.units.map((u) => (
              <tr key={u.rowId} data-archive-unit={u.rowId} data-archive-unit-id={u.orgUnitId ?? ''}>
                <td style={{ paddingLeft: `${0.75 + u.depth * 1.25}rem` }} className={u.depth === 0 ? 'font-medium' : ''} title={u.path.join(' › ')}>
                  {seePositions ? <ArchivePositionsDialog versionId={v.id} unitRowId={u.rowId} name={u.name || t('(no name)')} day={tree.day} /> : u.name}
                </td>
                <td className="font-mono text-xs text-slate-500">{u.code}</td>
                <td className="text-xs" data-archive-segment>{u.segmentCode ? `${label(u.segment) ?? '—'} · ${u.segmentCode}` : '—'}</td>
                <td className="text-xs" data-archive-type>{label(u.typeName) ?? u.type}</td>
                <td className="num">{u.level}</td>
                <td className="font-mono text-xs" data-archive-kk>{u.kk ?? '—'}</td>
                {employees && <td className="text-xs" data-archive-head-name>{u.head ?? '—'}</td>}
                <td className="num">{fmtInt(u.positions)}</td>
                <td className="num">{fmtInt(u.headcount)}</td>
                {employees && v.frozenDetail && <td className="num" data-archive-employees>{fmtInt(u.employees)}</td>}
                <td><ActiveBadge active={u.active} /></td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr className="font-medium" data-archive-totals={`${tree.totals.units},${tree.totals.positions},${tree.totals.headcount},${tree.totals.employees ?? ''}`}>
            <td colSpan={employees ? 7 : 6}>{t('{n} units', { n: tree.totals.units })}</td><td className="num">{fmtInt(tree.totals.positions)}</td><td className="num">{fmtInt(tree.totals.headcount)}</td>
            {employees && v.frozenDetail && <td className="num">{fmtInt(tree.totals.employees)}</td>}<td />
          </tr></tfoot>
        </table>
        {tree.unplaced > 0 && <p className="px-4 py-2 text-xs text-slate-500">{t('{n} position(s) of this version had no unit.', { n: tree.unplaced })}</p>}
      </Card>
    </>
  );
}
