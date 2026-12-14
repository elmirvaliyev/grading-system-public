import Link from 'next/link';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { EditDialog, Field } from '@/components/action-form';
import { ActiveBadge } from '@/components/manage';
import { Card, Notice, PageHeader } from '@/components/ui';
import { saveEntityAction } from '@/app/actions/platform';

export default async function EntitiesPage() {
  await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const [entities, modules] = await Promise.all([
    db.entity.findMany({ orderBy: { code: 'asc' }, include: { module: true, workflow: true, _count: { select: { fields: true, records: true } } } }),
    db.module.findMany({ orderBy: { sortOrder: 'asc' } }),
  ]);
  return (
    <>
      <PageHeader title={t('Entities & Forms')} subtitle={t('Business objects of the modules, their fields and the forms generated from them')}>
        <EditDialog action={saveEntityAction} title={t('Add entity')} label={t('Add')} className="btn btn-primary" submitLabel={t('Create entity')}>
          <Field label={t('Code')} hint={t('Lowercase letters, digits and _ ; cannot be changed later.')}><input name="code" required className="input font-mono" placeholder="competency" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Name (AZ)')}><input name="nameAz" required className="input" /></Field>
            <Field label={t('Name (EN)')}><input name="nameEn" required className="input" /></Field>
          </div>
          <Field label={t('Module')}><select name="moduleId" className="input"><option value="">{t('(none)')}</option>{modules.map((m) => <option key={m.id} value={m.id}>{locale === 'az' ? m.nameAz : m.nameEn}</option>)}</select></Field>
          <input type="hidden" name="active" value="on" />
        </EditDialog>
      </PageHeader>
      <Notice tone="blue">{t('An entity is a list of typed fields. The system generates its form, list, search, export and permission checks from that list — no SQL and no code. Each entity gets a ready-made screen at /e/<code> and can be placed on pages as a data grid or a form.')}</Notice>
      <Card pad={false}>
        <table className="tbl">
          <thead><tr><th>{t('Entity')}</th><th>{t('Code')}</th><th>{t('Module')}</th><th>{t('Workflow')}</th><th>{t('Scope field')}</th><th className="num">{t('Fields')}</th><th className="num">{t('Records')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {entities.map((e) => (
              <tr key={e.id}>
                <td className="font-medium">{locale === 'az' ? e.nameAz : e.nameEn}</td>
                <td className="font-mono text-xs">{e.code}</td>
                <td className="text-xs">{e.module ? (locale === 'az' ? e.module.nameAz : e.module.nameEn) : '—'}</td>
                <td className="text-xs">{e.workflow ? (locale === 'az' ? e.workflow.nameAz : e.workflow.nameEn) : '—'}</td>
                <td className="font-mono text-xs">{e.scopeField ?? '—'}</td>
                <td className="num">{e._count.fields}</td>
                <td className="num">{e._count.records}</td>
                <td><ActiveBadge active={e.active} /></td>
                <td className="whitespace-nowrap text-right">
                  <span className="inline-flex gap-1">
                    <Link href={`/e/${e.code}`} className="btn btn-sm">{t('View')}</Link>
                    <Link href={`/admin/entities/${e.id}`} className="btn btn-sm">{t('Edit')}</Link>
                  </span>
                </td>
              </tr>
            ))}
            {entities.length === 0 && <tr><td colSpan={9} className="py-8 text-center text-sm text-slate-500">{t('No entities yet.')}</td></tr>}
          </tbody>
        </table>
      </Card>
    </>
  );
}
