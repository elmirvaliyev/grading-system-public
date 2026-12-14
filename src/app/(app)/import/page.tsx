import Link from 'next/link';
import { db } from '@/server/db';
import { allowed, requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { getActiveVersion } from '@/server/model-repo';
import { importRes, IMPORT_TYPES, MODE_LABELS, MODES, TYPE_LABELS } from '@/server/import/engine';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { Card, Empty, Notice, PageHeader } from '@/components/ui';
import { ImportStatus } from '@/components/import-status';
import { uploadImportAction } from '@/app/actions/import';

export const dynamic = 'force-dynamic';

/** Step 1 of the import: choose the type, the file and what to do with records that already exist. */
export default async function ImportPage() {
  const user = await requireUser('ADMIN', 'HR');
  const { t } = await getI18n();
  const [active, recent, ...view] = await Promise.all([
    getActiveVersion(),
    db.importRun.findMany({ where: { type: { in: [...IMPORT_TYPES] }, ...(user.role === 'ADMIN' ? {} : { userId: user.id }) }, orderBy: { id: 'desc' }, take: 5 }),
    ...IMPORT_TYPES.map((type) => allowed(importRes(type), 'VIEW', 'import')),
  ]);
  const types = IMPORT_TYPES.filter((type, i) => view[i] && (type !== 'assessments' || active));

  return (
    <>
      <PageHeader title={t('Data import')} subtitle={t('Load positions, organisational units, headcount and evaluation answers from Excel — with a preview before anything is saved')}>
        <Link href="/import/history" className="btn" data-import-history>{t('Import history')}</Link>
      </PageHeader>
      <Notice tone="amber">
        <b>{t('Excel import does not change the grading rules.')}</b> {t('The calculation methodology is managed only in the Admin Panel, through model versions. Formulas in the file are not used: only the cell values are read, and scores, grades and salary ranges are always recalculated by the system.')}
      </Notice>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <Card title={t('New import')}>
          {types.length === 0 ? <p className="text-sm text-slate-500">{t('You have no permission for any import type.')}</p> : (
            <ActionForm action={uploadImportAction} className="space-y-4">
              <div>
                <label className="label" htmlFor="type">{t('Import type')}</label>
                <select id="type" name="type" className="input" required defaultValue={types[0]}>
                  {types.map((type) => <option key={type} value={type}>{t(TYPE_LABELS[type][0])}</option>)}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="file">{t('Excel file (.xlsx)')}</label>
                <input id="file" type="file" name="file" accept=".xlsx" required className="block w-full text-sm" />
                <p className="mt-1 text-xs text-slate-500">{t('The first row must contain the column titles. Up to 5 MB and 5000 rows.')}</p>
              </div>
              <div>
                <label className="label" htmlFor="mode">{t('Records that already exist')}</label>
                <select id="mode" name="mode" className="input" defaultValue="SKIP">
                  {MODES.map((m) => <option key={m} value={m}>{t(MODE_LABELS[m][0])}</option>)}
                </select>
                <p className="mt-1 text-xs text-slate-500">{t('You can change this on the preview page. Nothing is saved until you confirm.')}</p>
              </div>
              <SubmitButton>{t('Upload and preview')}</SubmitButton>
            </ActionForm>
          )}
        </Card>

        <Card title={t('What can be imported')} pad={false}>
          <table className="tbl" data-import-types>
            <thead><tr><th>{t('Import type')}</th><th>{t('Description')}</th><th className="text-right">{t('Template')}</th></tr></thead>
            <tbody>
              {IMPORT_TYPES.map((type, i) => (
                <tr key={type} className={view[i] ? '' : 'opacity-50'}>
                  <td className="font-medium">{t(TYPE_LABELS[type][0])}</td>
                  <td className="text-xs text-slate-600">{t(TYPE_LABELS[type][1])}{type === 'assessments' && !active && <span className="text-red-700"> — {t('needs an active model')}</span>}</td>
                  <td className="text-right">{view[i] && (type !== 'assessments' || active)
                    ? <a className="btn btn-sm" href={`/api/import/template?type=${type}`}>{t('Download template')}</a>
                    : <span className="text-xs text-slate-400">{t('no permission')}</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="px-4 py-3 text-xs text-slate-500">{t('Not imported: model versions, factors, weights, options, parameters, formulas, grade boundaries and salary ranges.')}</p>
        </Card>
      </div>

      <Card title={t('Recent imports')} className="mt-4" pad={false} action={<Link href="/import/history" className="text-xs">{t('Import history')} →</Link>}>
        {recent.length === 0 ? <Empty>{t('No imports yet.')}</Empty> : (
          <table className="tbl">
            <thead><tr><th>{t('Date')}</th><th>{t('File')}</th><th>{t('Import type')}</th><th>{t('Status')}</th><th className="text-right">{t('Created')}</th><th className="text-right">{t('Updated')}</th><th className="text-right">{t('Skipped')}</th><th className="text-right">{t('Failed')}</th><th /></tr></thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap text-xs text-slate-600">{r.createdAt.toISOString().slice(0, 16).replace('T', ' ')}</td>
                  <td>{r.fileName}</td><td>{t(TYPE_LABELS[r.type as keyof typeof TYPE_LABELS]?.[0] ?? r.type)}</td><td><ImportStatus status={r.status} /></td>
                  <td className="text-right tabular-nums">{r.rowsCreated}</td><td className="text-right tabular-nums">{r.rowsUpdated}</td><td className="text-right tabular-nums">{r.rowsSkipped}</td><td className="text-right tabular-nums">{r.rowsFailed}</td>
                  <td className="text-right"><Link className="btn btn-sm" href={`/import/${r.id}`}>{t('Open')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
