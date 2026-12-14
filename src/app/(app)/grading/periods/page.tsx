import Link from 'next/link';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { listPeriods } from '@/server/periods';
import { ActionForm, ConfirmButton, EditDialog, Field, SubmitButton } from '@/components/action-form';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { activatePeriodAction, archivePeriodAction, closePeriodAction, deletePeriodAction, preparePeriodAction, reopenPeriodAction, savePeriodAction } from '@/app/actions/periods';

export const dynamic = 'force-dynamic';

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');
const TONE = { DRAFT: 'slate', ACTIVE: 'green', CLOSED: 'amber', ARCHIVED: 'slate' } as const;

/**
 * Evaluation periods (roadmap B6): WHEN and WHO is evaluated, apart from the methodology version. One active
 * grading period at a time; a period keeps its version once active (decisions of 2026-10-27).
 */
export default async function PeriodsPage() {
  const user = await requireUser('ADMIN', 'HR');
  const { t, tm } = await getI18n();
  const [periods, versions, snapshots] = await Promise.all([
    listPeriods(user.companyId ?? 1),
    db.modelVersion.findMany({ where: { companyId: user.companyId ?? 1, status: 'ACTIVE' }, select: { id: true, name: true } }),
    db.periodSnapshot.findMany({ where: { companyId: user.companyId ?? 1 }, orderBy: [{ periodId: 'asc' }, { closeNo: 'asc' }], select: { id: true, periodId: true, closeNo: true, current: true, closedAt: true, closedBy: true, populationCount: true, maxScore: true, notes: true } }),
  ]);
  const active = periods.find((p) => p.status === 'ACTIVE');
  const fields = (p?: (typeof periods)[number]) => (
    <>
      <Field label={t('Name')}><input name="name" required defaultValue={p?.name ?? ''} className="input" /></Field>
      <Field label={t('Start date')}><input name="startDate" type="date" defaultValue={day(p?.startDate ?? null)} className="input" /></Field>
      <Field label={t('End date')}><input name="endDate" type="date" defaultValue={day(p?.endDate ?? null)} className="input" /></Field>
      <Field label={t('Note')}><input name="note" defaultValue={p?.note ?? ''} className="input" /></Field>
    </>
  );

  return (
    <>
      <PageHeader title={t('Evaluation periods')} subtitle={t('When and who is evaluated. The methodology version (how) is chosen when a period is activated and stays with it.')}>
        <Link href="/grading" className="btn">{t('Grading Results')}</Link>
        <Link href="/grading/archive" className="btn">{t('Period archive')}</Link>
        <Link href="/grading/compare" className="btn">{t('Compare periods')}</Link>
        <EditDialog action={savePeriodAction} title={t('New evaluation period')} label={t('Add')} className="btn btn-primary" keepValues>{fields()}</EditDialog>
      </PageHeader>
      <Notice tone="blue">{t('Draft → Active → Closed → Archived. One period is active at a time; answers, imports and recalculations work in the active period only. Grade thresholds follow the confirmed assessments of the period.')}</Notice>

      <Card pad={false}>
        <table className="tbl" data-periods>
          <thead><tr><th>{t('Name')}</th><th>{t('Dates')}</th><th>{t('Status')}</th><th>{t('Methodology version')}</th><th className="num">{t('Assessments')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {periods.map((p) => (
              <tr key={p.id} data-period={p.id} data-period-status={p.status}>
                <td>{p.name}{p.migrated && <span className="block text-xs text-amber-800" data-migrated>{t('Made from the assessments that existed before periods; the start date is the version’s date, not an evaluation date.')}</span>}</td>
                <td className="whitespace-nowrap text-xs">{day(p.startDate) || '—'} – {day(p.endDate) || t('open')}</td>
                <td><Badge tone={TONE[p.status as keyof typeof TONE] ?? 'slate'}>{t(p.status.toLowerCase())}</Badge></td>
                <td className="text-xs">{p.modelVersion?.name ?? '—'}</td>
                <td className="num">{p._count.assessments}
                  {snapshots.filter((x) => x.periodId === p.id).map((x) => (
                    <div key={x.id} className="text-left text-xs text-slate-500" data-snapshot={x.closeNo} data-snapshot-current={x.current ? 'yes' : 'no'}>
                      {t('snapshot {n}', { n: x.closeNo })} · {x.closedAt.toISOString().slice(0, 16).replace('T', ' ')} · {x.closedBy}{x.current ? '' : ` · ${t('history')}`}
                      <span className="block">{(JSON.parse(x.notes) as string[]).map((n) => <span key={n} className="block">{tm(n)}</span>)}</span>
                    </div>
                  ))}
                  {['CLOSED', 'ARCHIVED'].includes(p.status) && !snapshots.some((x) => x.periodId === p.id && x.current) && <div className="text-left text-xs text-amber-800" data-no-snapshot>{t('No snapshot: this period was never closed in the application. Its report reads the current data.')}</div>}
                </td>
                <td className="whitespace-nowrap text-right"><span className="inline-flex flex-wrap justify-end gap-1">
                  {/* past results are read in the period archive; this page manages the periods */}
                  {['CLOSED', 'ARCHIVED'].includes(p.status) && <Link href={`/grading/archive/${p.id}`} className="btn btn-sm" data-archive-link>{t('Results in the archive')}</Link>}
                  {['DRAFT', 'ACTIVE'].includes(p.status) && <EditDialog action={savePeriodAction} hidden={{ id: p.id }} title={t('Edit evaluation period')} label={t('Edit')} keepValues>{fields(p)}</EditDialog>}
                  {p.status === 'DRAFT' && !active && versions.length > 0 && (
                    <ActionForm action={activatePeriodAction} hidden={{ id: p.id }} inlineMessage className="inline-flex items-center gap-1">
                      <select name="modelVersionId" className="input py-1 text-xs" aria-label={t('Methodology version')}>{versions.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
                      <SubmitButton className="btn btn-sm btn-primary">{t('Activate')}</SubmitButton>
                    </ActionForm>
                  )}
                  {p.status === 'DRAFT' && active && <span className="text-xs text-slate-500">{t('Close the active period first')}</span>}
                  {p.status === 'ACTIVE' && <ConfirmButton action={closePeriodAction} hidden={{ id: p.id }} className="btn btn-sm btn-primary" danger={false} confirmLabel={t('Close the period')}
                    message={t('Close "{name}"? The results are calculated one last time and frozen with the positions, structure, curation heads, answers, headcount and budget of today. Afterwards nothing in this period changes.', { name: p.name })}>{t('Close the period')}</ConfirmButton>}
                  {p.status === 'CLOSED' && <ConfirmButton action={archivePeriodAction} hidden={{ id: p.id }} danger={false} confirmLabel={t('Archive')} message={t('Archive "{name}"? It stays readable and is no longer chosen by itself.', { name: p.name })}>{t('Archive')}</ConfirmButton>}
                  {user.role === 'ADMIN' && ['CLOSED', 'ARCHIVED'].includes(p.status) && (
                    <EditDialog action={reopenPeriodAction} hidden={{ id: p.id }} title={p.status === 'ARCHIVED' ? t('Take the period out of the archive') : t('Reopen the period')} label={t('Reopen')} keepValues>
                      <p className="text-sm text-slate-600">{p.status === 'ARCHIVED' ? t('The period becomes closed again.') : t('The period becomes active again; its snapshot stays as history and closing it again makes a new one.')}</p>
                      <Field label={t('Reason')}><input name="reason" required className="input" /></Field>
                    </EditDialog>
                  )}
                  {p.status === 'DRAFT' && periods.some((x) => x.status !== 'DRAFT') && (
                    <EditDialog action={preparePeriodAction} hidden={{ id: p.id }} title={t('Prepare from an earlier period')} label={t('Prepare')} keepValues>
                      <Field label={t('Earlier period')}><select name="sourcePeriodId" className="input">{periods.filter((x) => x.status !== 'DRAFT').map((x) => <option key={x.id} value={x.id}>{x.name} ({t(x.status.toLowerCase())})</option>)}</select></Field>
                      <Field label={t('Methodology version')}><select name="modelVersionId" className="input">{versions.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
                      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="copyAnswers" className="mt-1" /><span>{t('Copy the answers as well')}<span className="block text-xs text-slate-500">{t('Copied answers are drafts: they count for nothing until they are confirmed on the evaluation form.')}</span></span></label>
                      <p className="text-xs text-slate-500">{t('The participants are the positions assessed in the earlier period that are still active. The earlier period does not change.')}</p>
                    </EditDialog>
                  )}
                  {p.status === 'DRAFT' && p._count.assessments === 0 && <ConfirmButton action={deletePeriodAction} hidden={{ id: p.id }} message={t('Remove this draft period?')} confirmLabel={t('Delete')}>{t('Delete')}</ConfirmButton>}
                </span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
