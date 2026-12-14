import Link from 'next/link';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { EditDialog, Field } from '@/components/action-form';
import { DeleteButton } from '@/components/manage';
import { Card, Notice, PageHeader, StatusBadge } from '@/components/ui';
import { fmtDate } from '@/lib/format';
import { cloneVersionAction, deleteDraftAction } from '@/app/actions/admin';

export default async function AdminPage() {
  await requireUser('ADMIN');
  const { t } = await getI18n();
  const versions = await db.modelVersion.findMany({ orderBy: { id: 'desc' }, include: { _count: { select: { assessments: true } } } });
  const names = new Map(versions.map((v) => [v.id, v.name]));
  const source = versions.find((v) => v.status === 'ACTIVE') ?? versions[0];
  const nextNo = Math.max(0, ...versions.map((v) => v.versionNo)) + 1;
  const cloneForm = (from: number, label: string, className = 'btn btn-sm') => (
    <EditDialog action={cloneVersionAction} title={t('Create a draft copy')} label={label} className={className} submitLabel={t('Create draft copy')}>
      <Field label={t('Copy rules from')}>
        <select name="sourceId" defaultValue={from} className="input">{versions.map((v) => <option key={v.id} value={v.id}>{v.name} ({t(v.status === 'ACTIVE' ? 'active' : v.status === 'DRAFT' ? 'draft' : 'archived')})</option>)}</select>
      </Field>
      <Field label={t('Name of the new draft')}><input name="name" required className="input" defaultValue={`Grading Model v${nextNo}`} /></Field>
    </EditDialog>
  );

  return (
    <>
      <PageHeader title={t('Admin Panel')} subtitle={t('Grading model versions — rules, weights, scoring options, parameters, formulas, grade and salary configuration')}>
        <Link href="/admin/users" className="btn">{t('Users & Roles')}</Link>
        <Link href="/admin/branding" className="btn">{t('Branding / Appearance')}</Link>
        {source && cloneForm(source.id, t('Add'), 'btn btn-primary')}
      </PageHeader>
      <Notice tone="blue">
        <b>{t('How rule changes work.')}</b> {t('An active or archived version is read-only, so past results always stay reproducible. To change anything: create a draft copy → edit it → test it in What-If → activate it. On activation all positions are re-evaluated under the new version; the old results remain under the old version.')}
      </Notice>

      <Card title={t('Model versions')} pad={false}>
        <table className="tbl">
          <thead><tr><th>{t('Version')}</th><th>{t('Status')}</th><th>{t('Effective from')}</th><th>{t('Effective to')}</th><th>{t('Grades / salary')}</th><th>{t('Based on')}</th><th className="num">{t('Assessments')}</th><th>{t('Created by')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.id}>
                <td><Link href={`/admin/models/${v.id}`} className="font-medium text-brand-700 hover:underline">{v.name}</Link><div className="text-xs text-slate-500">v{v.versionNo}</div></td>
                <td><StatusBadge status={v.status} /></td>
                <td>{fmtDate(v.effectiveFrom)}</td>
                <td>{fmtDate(v.effectiveTo)}</td>
                <td className="text-xs">{v.gradeMethod === 'FORMULA' ? t('Formula') : t('Fixed boundaries table')} / {v.salaryMethod === 'FORMULA' ? t('Formula') : t('Manual table')}</td>
                <td className="text-xs text-slate-600">{v.clonedFromId ? names.get(v.clonedFromId) ?? `#${v.clonedFromId}` : '—'}</td>
                <td className="num">{v._count.assessments}</td>
                <td className="text-xs text-slate-600">{v.createdBy}</td>
                <td className="whitespace-nowrap text-right">
                  <span className="inline-flex gap-1">
                    <Link href={`/admin/models/${v.id}`} className="btn btn-sm">{v.status === 'DRAFT' ? t('Edit') : t('View')}</Link>
                    {cloneForm(v.id, t('Copy'))}
                    {v.status === 'DRAFT' && <DeleteButton action={deleteDraftAction} hidden={{ versionId: v.id }} what={v.name} />}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="px-4 py-2 text-xs text-slate-500">{t('Active and archived versions cannot be deleted: assessments and the audit trail refer to them. Only drafts can be deleted.')}</p>
      </Card>
    </>
  );
}
