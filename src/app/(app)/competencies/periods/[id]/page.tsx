import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Prisma } from '@prisma/client';
import { db } from '@/server/db';
import { allowed, requireAccess } from '@/server/auth';
import { COMPETENCY_PARTICIPANTS, COMPETENCY_PERIODS } from '@/platform/permissions';
import { periodAssessmentsWhere } from '@/core/competency-assessments';
import { archiveSummaryOf, closePreview, closeSummaryOf } from '@/core/competency-close';
import { getI18n } from '@/i18n/server';
import { ConfirmButton, EditDialog, Field } from '@/components/action-form';
import { Pager } from '@/components/pager';
import { Card, Empty, Notice, PageHeader } from '@/components/ui';
import { AddParticipants } from '@/components/competency-assessment';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { activatePeriodAction, archivePeriodAction, closePeriodAction, deletePeriodAction, updatePeriodAction } from '@/app/actions/competency-assessment';
import { AssessmentBadge, PeriodBadge } from '../../_parts';

export const dynamic = 'force-dynamic';
const PAGE = 50;
const STATUSES = ['DRAFT', 'SUBMITTED', 'RETURNED', 'COMPLETED', 'PUBLISHED', 'CANCELLED'] as const;

/** A competency period: its fixed context, its participants (paged in the database) and adding participants. */
export default async function CompetencyPeriodPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ q?: string; status?: string; page?: string }> }) {
  const { id } = await params;
  const { q = '', status = '', page = '1' } = await searchParams;
  const { user, scope } = await requireAccess('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const companyId = user.companyId ?? 1;
  const p = await db.competencyPeriod.findFirst({ where: { id: Number(id) || 0, companyId }, include: { modelVersion: { include: { model: true } } } });
  if (!p) notFound();
  const [mayEdit, mayApprove, mayDelete, seeParticipants, mayAdd] = await Promise.all([allowed(COMPETENCY_PERIODS, 'EDIT', 'competency'), allowed(COMPETENCY_PERIODS, 'APPROVE', 'competency'), allowed(COMPETENCY_PERIODS, 'EDIT', 'competency'), allowed(COMPETENCY_PARTICIPANTS, 'VIEW', 'competency'), allowed(COMPETENCY_PARTICIPANTS, 'CREATE', 'competency')]);
  const versions = mayEdit && p.status === 'DRAFT' ? await db.competencyModelVersion.findMany({ where: { companyId, status: 'ACTIVE', model: { active: true } }, include: { model: true } }) : [];
  const like = { contains: q.trim(), mode: 'insensitive' as const };
  const where: Prisma.CompetencyAssessmentWhereInput = { AND: [periodAssessmentsWhere(companyId, scope, p.id, p.status), status ? { status } : {}, q.trim() ? { OR: [{ employeeNo: like }, { employeeName: like }, { pcode: like }, { positionTitle: like }] } : {}] };
  const [total, byStatus] = seeParticipants ? await Promise.all([db.competencyAssessment.count({ where }), db.competencyAssessment.groupBy({ by: ['status'], where: periodAssessmentsWhere(companyId, scope, p.id, p.status), _count: { _all: true } })]) : [0, []];
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const rows = seeParticipants ? await db.competencyAssessment.findMany({ where, orderBy: [{ employeeName: 'asc' }, { id: 'asc' }], skip: (current - 1) * PAGE, take: PAGE, include: { rater: { select: { name: true } } } }) : [];
  const statusText: Record<string, string> = { DRAFT: 'Draft', SUBMITTED: 'Submitted', RETURNED: 'Returned for correction', COMPLETED: 'Review complete', PUBLISHED: 'Published', CANCELLED: 'Cancelled' };
  const link = (n: number) => `/competencies/periods/${p.id}?${new URLSearchParams({ ...(q ? { q } : {}), ...(status ? { status } : {}), page: String(n) })}`;
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const preview = p.status === 'ACTIVE' || p.status === 'CLOSED' ? await closePreview(db, companyId, scope, p.id) : null;
  const closed = closeSummaryOf(p), archived = archiveSummaryOf(p);
  const fields = (
    <>
      <Field label={t('Name')}><input name="name" defaultValue={p.name} required className="input" /></Field>
      {p.status === 'DRAFT' ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={t('Start')}><input type="date" name="startDate" defaultValue={day(p.startDate)} required className="input" /></Field>
            <Field label={t('End')}><input type="date" name="endDate" defaultValue={day(p.endDate)} required className="input" /></Field>
          </div>
          <Field label={t('Reference date')} hint={t('Empty = the last day of the period. Inside the period.')}><input type="date" name="referenceDate" defaultValue={day(p.referenceDate)} className="input" /></Field>
          <Field label={t('Assessment model')}>
            <select name="modelVersionId" defaultValue={p.modelVersionId} className="input">
              {!versions.some((v) => v.id === p.modelVersionId) && <option value={p.modelVersionId}>{p.modelVersion.model.code} v{p.modelVersion.no}</option>}
              {versions.map((v) => <option key={v.id} value={v.id}>{v.model.code} · {locale === 'az' ? v.model.nameAz : v.model.nameEn} — v{v.no}</option>)}
            </select>
          </Field>
        </>
      ) : (
        <>
          <input type="hidden" name="startDate" value={day(p.startDate)} /><input type="hidden" name="endDate" value={day(p.endDate)} />
          <input type="hidden" name="referenceDate" value={day(p.referenceDate)} /><input type="hidden" name="modelVersionId" value={p.modelVersionId} />
          <p className="text-xs text-slate-500">{t('The period is active: its model version, dates and reference date are fixed; only the name changes.')}</p>
        </>
      )}
    </>
  );

  return (
    <>
      <PageHeader title={p.name} subtitle={<Link href="/competencies/periods" className="text-brand-600 hover:underline">← {t('Competency periods')}</Link>}>
        <PeriodBadge status={p.status} />
        {(p.status === 'CLOSED' || p.status === 'ARCHIVED') && <Link className="btn" href={`/competencies/archive/${p.id}`} data-open-archive>{t('Open in the archive')}</Link>}
        {mayEdit && (p.status === 'DRAFT' || p.status === 'ACTIVE') && <EditDialog action={updatePeriodAction} hidden={{ id: p.id }} title={t('Edit — {name}', { name: p.name })} label={t('Edit')} className="btn" keepValues>{fields}</EditDialog>}
        {p.status === 'DRAFT' && mayApprove && (
          <ConfirmButton action={activatePeriodAction} hidden={{ id: p.id }} danger={false} className="btn btn-primary" confirmLabel={t('Activate')}
            message={t('Activate the period? From then on its model version ({model}), dates and reference date ({date}) are fixed, and participants can be added.', { model: `${p.modelVersion.model.code} v${p.modelVersion.no}`, date: fmtDate(p.referenceDate) })}>{t('Activate')}</ConfirmButton>
        )}
        {p.status === 'DRAFT' && mayDelete && <ConfirmButton action={deletePeriodAction} hidden={{ id: p.id }} message={t('Delete the draft period "{name}"?', { name: p.name })} confirmLabel={t('Delete')}>{t('Delete')}</ConfirmButton>}
      </PageHeader>
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" data-period-context>
        <Card><div className="text-xs text-slate-500">{t('Period')}</div><div className="text-sm font-medium">{fmtDate(p.startDate)} — {fmtDate(p.endDate)}</div></Card>
        <Card><div className="text-xs text-slate-500">{t('Reference date')}</div><div className="text-sm font-medium" data-reference-date>{fmtDate(p.referenceDate)}</div></Card>
        <Card><div className="text-xs text-slate-500">{t('Model')}</div><div className="text-sm font-medium"><Link href={`/competencies/models/${p.modelVersion.modelId}`} className="text-brand-700 hover:underline">{p.modelVersion.model.code} v{p.modelVersion.no}</Link> · {p.modelVersion.weighted ? t('weighted') : t('equal weights')}</div></Card>
        <Card><div className="text-xs text-slate-500">{t('Participants')}</div><div className="text-sm font-medium">{byStatus.filter((s) => s.status !== 'CANCELLED').reduce((n, s) => n + s._count._all, 0)}</div></Card>
      </div>
      {p.status === 'DRAFT' && <Notice tone="blue">{t('Participants are added once the period is active; from then on its model and reference date no longer change, so no open assessment changes silently.')}</Notice>}
      {p.status === 'ACTIVE' && preview && (
        <div className="mb-4"><Card title={t('Closing the period')}>
          <CloseCounts counts={preview.counts} t={t} />
          {preview.counts.open > 0 ? (
            <div className="mt-3" data-close-blocked={preview.counts.open}>
              <Notice tone="amber">{t('The period cannot be closed: {n} assessment(s) are not complete (draft, submitted or returned). Complete each one, or cancel it with a reason. Nothing is completed with 0 or cancelled automatically.', { n: preview.counts.open })}</Notice>
              <ul className="mt-2 space-y-1 text-sm">
                {preview.openRows.map((r) => <li key={r.id} data-open-assessment={r.employeeNo}><Link href={`/competencies/assessments/${r.id}`} className="text-brand-700 hover:underline">{r.employeeNo} · {r.employeeName}</Link> <span className="font-mono text-xs">{r.pcode}</span> · {t(statusText[r.status])}{r.noRater && <span className="ml-1 text-xs text-red-700">({t('blocked: no rater')})</span>}</li>)}
              </ul>
              {preview.openOutsideScope > 0 && <p className="mt-1 text-xs text-slate-500">{t('{n} more outside your structure scope.', { n: preview.openOutsideScope })}</p>}
            </div>
          ) : (
            <p className="mt-3 text-sm text-slate-600">{t('Closing freezes the participants, assessed assignments, positions as recorded, competencies, scale and required levels, model and profile versions, weights, answers with their authors, scores and statuses. It publishes nothing: completed results stay unpublished until HR publishes them.')}</p>
          )}
          {mayApprove && (
            <div className="mt-3">
              {preview.canClose ? (
                <ConfirmButton action={closePeriodAction} hidden={{ id: p.id, stamp: preview.stamp }} className="btn btn-primary" confirmLabel={t('Close the period')}
                  message={t('Close "{name}"? Its assessments no longer change; there is no reopening. {unpublished} completed result(s) are not published and stay hidden from the employees until HR publishes them.', { name: p.name, unpublished: preview.counts.unpublished })}>{t('Close the period')}</ConfirmButton>
              ) : <button className="btn" disabled data-close-disabled>{t('Close the period')}</button>}
            </div>
          )}
        </Card></div>
      )}
      {p.status !== 'DRAFT' && p.status !== 'ACTIVE' && closed && (
        <div className="mb-4"><Card title={p.status === 'CLOSED' ? t('The period is closed') : t('The period is archived')}>
          <p className="text-sm" data-period-closed={p.status}>{t('Closed on {date} by {name}.', { date: p.closedAt ? fmtDateTime(p.closedAt) : '—', name: p.closedBy ?? '—' })}{p.status === 'ARCHIVED' && <> {t('Archived on {date} by {name}.', { date: p.archivedAt ? fmtDateTime(p.archivedAt) : '—', name: p.archivedBy ?? '—' })}</>}</p>
          <CloseCounts counts={p.status === 'CLOSED' && preview ? preview.counts : closed.counts} t={t} />
          <p className="mt-2 text-xs text-slate-500">{t('Nothing of the period changes any more; correcting or reopening a published or closed result is not available.')}{p.status === 'CLOSED' ? ' ' + t('A completed result can still be published by HR.') : ''}</p>
          {archived && archived.unpublished > 0 && <p className="mt-1 text-xs text-amber-800">{t('{n} completed result(s) stayed unpublished in the archive (confirmed when archiving).', { n: archived.unpublished })}</p>}
          {p.status === 'CLOSED' && mayApprove && preview && (
            <div className="mt-3">
              <ConfirmButton action={archivePeriodAction} hidden={{ id: p.id, stamp: preview.archiveStamp }} className="btn" confirmLabel={t('Archive the period')}
                message={preview.counts.unpublished ? t('Archive "{name}"? {n} completed result(s) are not published: they stay unpublished for good and the employees do not see them. Publication is no longer possible after archiving.', { name: p.name, n: preview.counts.unpublished }) : t('Archive "{name}"? Nothing of it changes any more.', { name: p.name })}>{t('Archive the period')}</ConfirmButton>
            </div>
          )}
        </Card></div>
      )}

      {p.status === 'ACTIVE' && mayAdd && (
        <div className="mb-4"><Card title={t('Add participants')}><AddParticipants periodId={p.id} referenceDate={fmtDate(p.referenceDate)} /></Card></div>
      )}

      {seeParticipants && p.status !== 'DRAFT' && (
        <>
          <form className="mb-3 flex flex-wrap items-end gap-2">
            <label className="block"><span className="label">{t('Search')}</span><input name="q" defaultValue={q} className="input w-64" placeholder={t('Employee, PCODE or position')} /></label>
            <label className="block"><span className="label">{t('Status')}</span>
              <select name="status" defaultValue={status} className="input"><option value="">{t('All')}</option>{STATUSES.map((s) => <option key={s} value={s}>{t(statusText[s])} ({byStatus.find((x) => x.status === s)?._count._all ?? 0})</option>)}</select></label>
            <button className="btn">{t('Filter')}</button>
          </form>
          <Card title={t('{n} assessments', { n: total })} pad={false}>
            {rows.length === 0 ? <Empty>{t('No participant yet.')}</Empty> : (
              <table className="tbl" data-period-assessments={total}>
                <thead><tr><th>{t('Employee')}</th><th>{t('Position (at creation)')}</th><th>{t('Rater')}</th><th className="num">{t('Score')}</th><th>{t('Status')}</th></tr></thead>
                <tbody>
                  {rows.map((a) => (
                    <tr key={a.id} data-period-assessment={a.employeeNo}>
                      <td><Link href={`/competencies/assessments/${a.id}`} className="font-medium text-brand-700 hover:underline">{a.employeeNo} · {a.employeeName}</Link>{!a.isPrimary && <span className="ml-1 text-xs text-amber-800">({t('additional assignment')})</span>}</td>
                      <td className="text-xs"><span className="font-mono">{a.pcode}</span> · {a.positionTitle}<div className="text-slate-500">{a.structurePath}</div></td>
                      <td className="text-xs">{a.rater?.name ?? <span className="text-red-700" data-no-rater>{t('No rater — HR assigns one')}</span>}</td>
                      <td className="num">{a.finalScore ?? '—'}</td>
                      <td><AssessmentBadge status={a.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Pager current={current} pages={pages} link={link} />
        </>
      )}
    </>
  );
}

type T = (key: string, vars?: Record<string, string | number>) => string;
/** The counts of a period before closing (or as at closing). */
function CloseCounts({ counts, t }: { counts: import('@/core/competency-close').CloseCounts; t: T }) {
  const cells: [string, number, string][] = [
    ['Participants', counts.participants, 'participants'], ['Draft', counts.byStatus.DRAFT, 'DRAFT'], ['Submitted', counts.byStatus.SUBMITTED, 'SUBMITTED'], ['Returned for correction', counts.byStatus.RETURNED, 'RETURNED'],
    ['Review complete', counts.byStatus.COMPLETED, 'COMPLETED'], ['Published', counts.byStatus.PUBLISHED, 'PUBLISHED'], ['Cancelled', counts.cancelled, 'CANCELLED'],
    ['Not complete', counts.open, 'open'], ['Blocked (no rater)', counts.blocked, 'blocked'], ['With a final score', counts.withScore, 'withScore'],
  ];
  return (
    <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-5" data-close-counts>
      {cells.map(([label, n, key]) => <div key={key} className="rounded border border-slate-200 px-2 py-1" data-count={key} data-value={n}><dt className="text-xs text-slate-500">{t(label)}</dt><dd className="font-medium tabular-nums">{n}</dd></div>)}
    </dl>
  );
}
