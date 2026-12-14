import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireAccess } from '@/server/auth';
import { archivedPeriod, archiveRows } from '@/core/competency-archive';
import { STATUS_ORDER } from '@/core/competency-close';
import { getI18n } from '@/i18n/server';
import { Pager } from '@/components/pager';
import { Card, Empty, Notice, PageHeader } from '@/components/ui';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { AssessmentBadge, PeriodBadge, SnapshotNote } from '../../_parts';

export const dynamic = 'force-dynamic';

/** One closed or archived period (G3.2): its fixed context as at closing and its participants, read only. */
export default async function ArchivedPeriodPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const { id } = await params;
  const { q = '', status = '', page = '1' } = await searchParams;
  const { user, scope } = await requireAccess('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const companyId = user.companyId ?? 1;
  const p = await archivedPeriod(db, companyId, Number(id) || 0);
  if (!p) notFound();
  const list = await archiveRows(db, companyId, scope, p.id, { q, status }, Number(page));
  // results created before the units were recorded: not placed under a structure scope (docs/12 §7.9)
  const unrecorded = await db.competencyAssessment.count({ where: { companyId, periodId: p.id, scopeRecordedAt: null } });
  const s = p.summary;
  const statusText: Record<string, string> = { DRAFT: 'Draft', SUBMITTED: 'Submitted', RETURNED: 'Returned for correction', COMPLETED: 'Review complete', PUBLISHED: 'Published', CANCELLED: 'Cancelled' };
  const filter = { ...(q ? { q } : {}), ...(status ? { status } : {}) };
  const link = (n: number) => `/competencies/archive/${p.id}?${new URLSearchParams({ ...filter, page: String(n) })}`;
  const exportLink = (type: string) => `/api/competency/export?${new URLSearchParams({ type, period: String(p.id), ...filter })}`;
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);

  return (
    <>
      <PageHeader title={p.name} subtitle={<Link href="/competencies/archive" className="text-brand-600 hover:underline">← {t('Period archive')}</Link>}>
        <PeriodBadge status={p.status} />
        <a className="btn" href={exportLink('results')} data-export="results">{t('Export results (Excel)')}</a>
        <a className="btn" href={exportLink('details')} data-export="details">{t('Export competency details (Excel)')}</a>
      </PageHeader>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" data-archive-context>
        <Card><div className="text-xs text-slate-500">{t('Period')}</div><div className="text-sm font-medium">{fmtDate(p.startDate)} — {fmtDate(p.endDate)}</div><div className="text-xs text-slate-500">{t('Reference date')}: {fmtDate(p.referenceDate)}</div></Card>
        <Card><div className="text-xs text-slate-500">{t('Model (as at closing)')}</div><div className="text-sm font-medium">{s.model.code} v{s.model.versionNo} · {name(s.model)}</div><div className="text-xs text-slate-500">{s.model.weighted ? t('weighted') : t('equal weights')}</div></Card>
        <Card><div className="text-xs text-slate-500">{t('Scales (as at closing)')}</div><div className="text-sm font-medium">{s.scales.map((x) => `${x.code} v${x.versionNo} · ${name(x)}`).join('; ') || '—'}</div><div className="text-xs text-slate-500">{t('Scores shown with {n} decimals, half away from zero', { n: s.display.decimals })}</div></Card>
        <Card><div className="text-xs text-slate-500">{t('Closed')}</div><div className="text-sm font-medium" data-closed-by={p.closedBy}>{p.closedAt ? fmtDateTime(p.closedAt) : '—'} · {p.closedBy}</div>{p.archivedAt && <div className="text-xs text-slate-500">{t('Archived')}: {fmtDateTime(p.archivedAt)} · {p.archivedBy}</div>}</Card>
      </div>
      <Notice tone="blue"><span data-no-correction>{t('Results of a closed or archived period are read only. Correcting or reopening a published or closed result is not available.')}{p.status === 'CLOSED' ? ' ' + t('A completed result can still be published from the assessment page.') : ''}</span></Notice>
      {p.archive && p.archive.unpublished > 0 && <Notice tone="amber">{t('{n} completed result(s) stayed unpublished in the archive (confirmed when archiving).', { n: p.archive.unpublished })}</Notice>}
      <SnapshotNote />
      {unrecorded > 0 && (scope
        ? <Notice tone="amber"><span data-unrecorded-hidden={unrecorded}>{t('{n} result(s) of this period were created before their structure units were recorded. They are not shown under a structure scope: today’s structure is no record of where they were. Company-wide access sees them.', { n: unrecorded })}</span></Notice>
        : <p className="mb-3 text-xs text-slate-500" data-unrecorded={unrecorded}>{t('{n} result(s) of this period were created before their structure units were recorded: only the recorded structure path text is known; users with a structure scope do not see them.', { n: unrecorded })}</p>)}

      <form className="mb-3 flex flex-wrap items-end gap-2">
        <label className="block"><span className="label">{t('Search')}</span><input name="q" defaultValue={q} className="input w-64" placeholder={t('Employee, PCODE or position')} /></label>
        <label className="block"><span className="label">{t('Status')}</span>
          <select name="status" defaultValue={status} className="input"><option value="">{t('All')}</option>{STATUS_ORDER.filter((x) => list.byStatus[x]).map((x) => <option key={x} value={x}>{t(statusText[x])} ({list.byStatus[x]})</option>)}</select></label>
        <button className="btn">{t('Filter')}</button>
      </form>
      <Card title={t('{n} assessments', { n: list.total })} pad={false}>
        {list.rows.length === 0 ? <Empty>{t('No participant matches.')}</Empty> : (
          <table className="tbl" data-archive-rows={list.total}>
            <thead><tr><th>{t('Employee')}</th><th>{t('Position (as recorded)')}</th><th>{t('Rater')}</th><th className="num">{t('Score')}</th><th>{t('Status')}</th></tr></thead>
            <tbody>
              {list.rows.map((a) => (
                <tr key={a.id} data-archive-row={a.employeeNo}>
                  <td><Link href={`/competencies/archive/${p.id}/${a.id}`} className="font-medium text-brand-700 hover:underline">{a.employeeNo} · {a.employeeName}</Link>{!a.isPrimary && <span className="ml-1 text-xs text-amber-800">({t('additional assignment')})</span>}</td>
                  <td className="text-xs"><span className="font-mono">{a.pcode}</span> · {a.positionTitle}<div className="text-slate-500">{a.structurePath}</div></td>
                  <td className="text-xs">{a.raters[0]?.userName ?? '—'}</td>
                  <td className="num" data-score={a.finalScore ?? ''}>{a.finalScore ?? '—'}</td>
                  <td><AssessmentBadge status={a.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Pager current={list.current} pages={list.pages} link={link} />
    </>
  );
}
