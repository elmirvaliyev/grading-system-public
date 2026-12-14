import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { allowed, requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { autoCoded, buildPlan, errorCode, GRADING_IMPORT_TYPES, importRes, isImportType, MODE_LABELS, MODES, TYPE_LABELS, viewRun, type Issue } from '@/server/import/engine';


import { ActionForm, ConfirmButton, SubmitButton } from '@/components/action-form';
import { Card, Empty, Notice, PageHeader, Stat } from '@/components/ui';
import { ImportStatus, RowAction } from '@/components/import-status';
import { cancelImportAction, confirmImportAction, updateImportAction } from '@/app/actions/import';

export const dynamic = 'force-dynamic';

const PREVIEW_ROWS = 10;
const ISSUE_ROWS = 200;

/** Steps 4–9 of an import: column mapping, validation, preview, confirmation and the result. */
export default async function ImportRunPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser('ADMIN', 'HR');
  // tm also translates reasons that carry a value ("Position not found: FIN009 — …")
  const { t, tm } = await getI18n();
  const row = await db.importRun.findUnique({ where: { id: Number((await params).id) } });
  if (!row || !isImportType(row.type) || (row.userId !== user.id && user.role !== 'ADMIN') || !(await allowed(importRes(row.type), 'VIEW', 'import'))) notFound();
  const run = viewRun(row);
  const typeName = t(TYPE_LABELS[run.type][0]);
  // grading data is recalculated after these imports; core master data is not part of the calculation
  const recalculates = GRADING_IMPORT_TYPES.includes(run.type);
  const back = <Link href="/import" className="btn">← {t('Data import')}</Link>;

  const issuesTable = (issues: Issue[]) => issues.length === 0 ? <Empty>{t('No errors or warnings.')}</Empty> : (
    <>
      <table className="tbl" data-import-issues>
        <thead><tr><th>{t('Row')}</th><th>{t('Field')}</th><th>{t('Source value')}</th><th>{t('Level')}</th><th>{t('Code')}</th><th>{t('Reason')}</th></tr></thead>
        <tbody>
          {issues.slice(0, ISSUE_ROWS).map((i, n) => (
            <tr key={n}>
              <td className="tabular-nums">{i.row}</td><td>{t(i.field)}</td>
              <td className="max-w-xs truncate text-slate-600">{i.value || <span className="text-slate-400">{t('empty')}</span>}</td>
              <td>{i.level === 'error' ? <span className="font-medium text-red-700">{t('Error')}</span> : <span className="text-amber-700">{t('Warning')}</span>}</td>
              <td className="font-mono text-xs text-slate-500">{i.code ?? errorCode(i.reason, i.level)}</td>
              <td>{tm(i.reason)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {issues.length > ISSUE_ROWS && <p className="px-4 py-2 text-xs text-slate-500">{t('Showing the first {n} of {total}. Download the report for the full list.', { n: ISSUE_ROWS, total: issues.length })}</p>}
    </>
  );
  const report = <a className="btn btn-sm" href={`/api/import/${run.id}/report`} data-import-report>{t('Download error report')}</a>;

  if (run.status !== 'PREVIEW' || !run.sheet) {
    const issues = JSON.parse(row.report) as Issue[];
    const codes = ((row.result ? JSON.parse(row.result) : {}) as { codes?: { row: number; pcode: string; externalRef: string | null; title: string }[] }).codes ?? [];
    return (
      <>
        <PageHeader title={`${t('Import')} #${run.id} — ${typeName}`} subtitle={<>{run.fileName} · {row.userName} · {row.createdAt.toISOString().slice(0, 16).replace('T', ' ')} <ImportStatus status={run.status} /></>}>
          {back}<Link href="/import/history" className="btn">{t('Import history')}</Link>
        </PageHeader>
        {run.status === 'CANCELLED' ? <Notice tone="blue">{t('This import was cancelled. Nothing was saved.')}</Notice> : (
          <>
            {run.status === 'FAILED'
              ? <Notice tone="red">{t('All-or-nothing import: the file has rows with errors, so nothing was saved. Fix the rows listed below and import the file again.')}</Notice>
              : <Notice tone="blue">{recalculates ? t('The import is finished. The valid rows were saved and the active model was recalculated by the system.') : t('The import is finished. The valid rows were saved.')}</Notice>}
            <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5" data-import-summary>
              <Stat label={t('Rows read')} value={row.rowsRead} />
              <Stat label={t('Created')} value={row.rowsCreated} />
              <Stat label={t('Updated')} value={row.rowsUpdated} />
              <Stat label={t('Skipped')} value={row.rowsSkipped} />
              <Stat label={t('Failed')} value={row.rowsFailed} hint={row.rowsFailed ? t('not imported') : undefined} />
            </div>
            {codes.length > 0 && (
              <Card title={t('Pcodes issued')} pad={false} className="mb-4">
                <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">{t('These are the codes actually issued, in the order of the rows in the file. They may differ from the preview when positions were saved in the same structure meanwhile.')}</p>
                <table className="tbl" data-import-codes>
                  <thead><tr><th>{t('Row')}</th><th>{t('Pcode')}</th><th>{t('External key')}</th><th>{t('Position title')}</th></tr></thead>
                  <tbody>{codes.map((c) => <tr key={c.row}><td className="tabular-nums">{c.row}</td><td className="font-mono">{c.pcode}</td><td>{c.externalRef ?? '—'}</td><td>{c.title}</td></tr>)}</tbody>
                </table>
              </Card>
            )}
            <Card title={t('Validation report')} pad={false} action={issues.length ? report : undefined}>{issuesTable(issues)}</Card>
          </>
        )}
      </>
    );
  }

  const plan = await buildPlan({ type: run.type, mode: run.mode, allowScored: run.allowScored, mapping: run.mapping, sheet: run.sheet, companyId: user.companyId ?? 1 });
  const mapped = plan.fields.filter((f) => run.mapping[f.key] !== undefined);
  const errors = plan.issues.filter((i) => i.level === 'error').length, warnings = plan.issues.length - errors;
  const valid = plan.counts.create + plan.counts.update;
  // new positions get automatic codes: such an import is all-or-nothing, and errors are fixed first (B4.5)
  const coded = autoCoded(run.type, plan);
  const atomic = run.atomic || coded;
  const label = (f: { key: string; label: string }) => (f.key.startsWith('a:') ? f.label : t(f.label));

  return (
    <>
      <PageHeader title={`${t('Import preview')} — ${typeName}`} subtitle={<>{run.fileName} · {t('{n} rows read', { n: plan.counts.read })} · {t('nothing is saved yet')}</>}>{back}</PageHeader>
      {plan.missing.length > 0 && <Notice tone="red">{t('A required field has no column:')} <b>{plan.missing.map(label).join(', ')}</b>. {t('Choose the column in the mapping below, or add it to the file.')}</Notice>}

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-5" data-import-counts>
        <Stat label={t('Rows read')} value={plan.counts.read} />
        <Stat label={t('Will be created')} value={plan.counts.create} />
        <Stat label={t('Will be updated')} value={plan.counts.update} />
        <Stat label={t('Will be skipped')} value={plan.counts.skip} />
        <Stat label={t('Errors')} value={plan.counts.error} hint={plan.counts.error ? t('these rows are not imported') : undefined} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,30rem)_minmax(0,1fr)]">
        <Card title={t('Column mapping')}>
          <ActionForm action={updateImportAction} hidden={{ id: run.id }}>
            <table className="w-full text-sm" data-import-mapping>
              <thead><tr className="text-left text-xs text-slate-500"><th className="pb-1 font-medium">{t('System field')}</th><th className="pb-1 font-medium">{t('Excel column')}</th></tr></thead>
              <tbody>
                {plan.fields.map((f) => (
                  <tr key={f.key}>
                    <td className="py-1 pr-2">{label(f)}{f.required && <span className="text-red-600" title={t('Required')}> *</span>}</td>
                    <td className="py-1">
                      <select name={`map|${f.key}`} defaultValue={run.mapping[f.key] ?? ''} className={`input ${f.required && run.mapping[f.key] === undefined ? 'border-red-400' : ''}`} aria-label={label(f)}>
                        <option value="">{t('— not imported —')}</option>
                        {run.headers.map((h, i) => (h ? <option key={i} value={i}>{h}</option> : null))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {plan.unmatched.length > 0 && <p className="mt-2 text-xs text-slate-500" data-import-unmatched>{t('Columns of the file that are not used:')} {plan.unmatched.join(', ')}</p>}
            <div className="mt-4 border-t border-slate-100 pt-3">
              <label className="label" htmlFor="mode">{t('Records that already exist')}</label>
              <select id="mode" name="mode" defaultValue={run.mode} className="input" disabled={run.type === 'headcount'}>
                {MODES.map((m) => <option key={m} value={m}>{t(MODE_LABELS[m][0])}</option>)}
              </select>
              <p className="mt-1 text-xs text-slate-500">{run.type === 'headcount' ? t('This import type only updates existing positions.') : t(MODE_LABELS[run.mode][1])}</p>
              <label className="mt-3 flex items-start gap-2 text-sm">
                <input type="checkbox" name="atomic" defaultChecked={run.atomic} className="mt-1" />
                <span>{t('All or nothing')}<span className="block text-xs text-slate-500">{t('When any row has an error, nothing is saved. Without this, the valid rows are saved and the rows with errors are reported.')}</span></span>
              </label>
              {(run.type === 'positions' || run.type === 'units') && (
                <label className="mt-3 flex items-start gap-2 text-sm">
                  <input type="checkbox" name="allowScored" defaultChecked={run.allowScored} className="mt-1" />
                  <span>{t('Allow changes to scored fields of records that already have evaluations')}<span className="block text-xs text-slate-500">{t('Unit type, position category and job family take part in the score. Without this, such rows are skipped and nothing changes for them.')}</span></span>
                </label>
              )}
            </div>
            <div className="mt-4"><SubmitButton className="btn">{t('Apply mapping')}</SubmitButton></div>
          </ActionForm>
        </Card>

        <div className="space-y-4">
          <Card title={<>{t('Preview')} <span className="text-xs font-normal text-slate-500">— {t('first {n} rows', { n: Math.min(PREVIEW_ROWS, plan.items.length) })}</span></>} pad={false}>
            <div className="overflow-x-auto">
              <table className="tbl" data-import-preview>
                <thead><tr><th>{t('Row')}</th><th>{t('Result')}</th>{run.type === 'positions' && <th>{t('Pcode')}</th>}{mapped.map((f) => <th key={f.key}>{label(f)}</th>)}</tr></thead>
                <tbody>
                  {plan.items.slice(0, PREVIEW_ROWS).map((it) => (
                    <tr key={it.row}>
                      <td className="tabular-nums">{it.row}</td><td><RowAction action={it.action} /></td>
                      {run.type === 'positions' && <td className="whitespace-nowrap font-mono text-xs" data-pcode-preview={it.action === 'create' ? it.note ?? '' : undefined}>{it.note ?? '—'}{it.action === 'create' && it.note && <span className="block font-sans text-slate-400">{t('preview')}</span>}</td>}
                      {mapped.map((f) => <td key={f.key} className="max-w-[14rem] truncate">{it.values[f.key]}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Card title={<>{t('Validation')} <span className="text-xs font-normal text-slate-500">— {t('{e} errors, {w} warnings', { e: errors, w: warnings })}</span></>} pad={false} action={plan.issues.length ? report : undefined}>
            {issuesTable(plan.issues)}
          </Card>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2" data-import-confirm>
        {coded && <Notice tone="blue"><span data-import-autocode>{t('New positions get their Pcode automatically, in the order of the rows in the file, per structure prefix. The codes shown are a preview and are not reserved; the codes actually issued are listed after the import. This import is all-or-nothing.')}</span></Notice>}
        {coded && plan.counts.error > 0 && <span className="text-sm text-red-700" data-import-fix-first>{t('Fix the {e} rows with errors in the file first: an import that creates positions is never saved in part.', { e: plan.counts.error })}</span>}
        {atomic && !coded && plan.counts.error > 0 && <span className="text-sm text-red-700" data-import-atomic>{t('All or nothing: {e} rows have errors — confirming will save nothing.', { e: plan.counts.error })}</span>}
        {coded && plan.counts.error > 0 ? null : valid > 0 && plan.missing.length === 0 ? (
          <ConfirmButton action={confirmImportAction} hidden={{ id: run.id }} className="btn btn-primary" danger={false} confirmLabel={t('Confirm import')}
            message={t(recalculates ? 'Import {n} rows now? {c} will be created and {u} updated; {s} skipped and {e} with errors are not imported. Scores are recalculated by the system.' : 'Import {n} rows now? {c} will be created and {u} updated; {s} skipped and {e} with errors are not imported.', { n: valid, c: plan.counts.create, u: plan.counts.update, s: plan.counts.skip, e: plan.counts.error })}>
            {t('Confirm import')}
          </ConfirmButton>
        ) : <span className="text-sm text-red-700">{t('There is nothing to import: no row is valid.')}</span>}
        <ActionForm action={cancelImportAction} hidden={{ id: run.id }} inlineMessage className="flex items-center gap-2"><SubmitButton className="btn">{t('Cancel import')}</SubmitButton></ActionForm>
        <span className="text-xs text-slate-500">{t('Rows with errors are never imported; fix them in the file and import again.')}</span>
      </div>
    </>
  );
}
