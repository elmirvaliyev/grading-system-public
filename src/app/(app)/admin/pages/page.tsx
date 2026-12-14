import Link from 'next/link';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { EditDialog, Field } from '@/components/action-form';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { fmtDateTime } from '@/lib/format';
import { savePageAction } from '@/app/actions/platform';

const pageStatusTone =(s: string) => (s === 'PUBLISHED' ? 'green' : s === 'DRAFT' ? 'amber' : 'slate') as 'green' | 'amber' | 'slate';

export default async function PagesPage() {
  await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const [pages, modules, sections] = await Promise.all([
    db.page.findMany({ orderBy: { slug: 'asc' }, include: { module: true } }),
    db.module.findMany({ where: { active: true }, orderBy: { sortOrder: 'asc' } }),
    db.menuItem.findMany({ where: { type: 'SECTION' }, orderBy: { sortOrder: 'asc' } }),
  ]);
  return (
    <>
      <PageHeader title={t('Page Builder')} subtitle={t('Pages assembled from the component library and saved as configuration')}>
        <EditDialog action={savePageAction} title={t('Add page')} label={t('Add')} className="btn btn-primary" submitLabel={t('Create page')}>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Title (AZ)')}><input name="titleAz" required className="input" /></Field>
            <Field label={t('Title (EN)')}><input name="titleEn" required className="input" /></Field>
          </div>
          <Field label={t('Route')} hint={t('Opened as /p/<route>, for example performance/evaluation.')}><input name="slug" required className="input font-mono" placeholder="performance/evaluation" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Module')}><select name="moduleId" className="input"><option value="">{t('(none)')}</option>{modules.map((m) => <option key={m.id} value={m.id}>{locale === 'az' ? m.nameAz : m.nameEn}</option>)}</select></Field>
            <Field label={t('Add to menu section')}><select name="menuParentId" className="input"><option value="">{t('(do not add)')}</option>{sections.map((s) => <option key={s.id} value={s.id}>{locale === 'az' ? s.titleAz : s.titleEn}</option>)}</select></Field>
          </div>
          <input type="hidden" name="accessMode" value="PERMISSION" />
        </EditDialog>
      </PageHeader>
      <Notice tone="blue">{t('A new page starts as a draft. Build it, check the preview, then publish. Editing a published page changes only its draft until you publish again. Pages cannot contain HTML or scripts — only the listed components.')}</Notice>
      <Card pad={false}>
        <table className="tbl">
          <thead><tr><th>{t('Page')}</th><th>{t('Route')}</th><th>{t('Module')}</th><th>{t('Access')}</th><th>{t('Status')}</th><th>{t('Updated')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {pages.map((p) => (
              <tr key={p.id}>
                <td className="font-medium">{locale === 'az' ? p.titleAz : p.titleEn}{p.status === 'PUBLISHED' && p.config !== p.draftConfig && <span className="ml-2"><Badge tone="amber">{t('unpublished changes')}</Badge></span>}</td>
                <td className="font-mono text-xs">/p/{p.slug}</td>
                <td className="text-xs">{p.module ? (locale === 'az' ? p.module.nameAz : p.module.nameEn) : '—'}</td>
                <td className="text-xs">{t(p.accessMode === 'AUTH' ? 'Everyone signed in' : p.accessMode === 'ROLES' ? 'Selected roles' : p.accessMode === 'USERS' ? 'Selected users' : 'By permission')}</td>
                <td><Badge tone={pageStatusTone(p.status)}>{t(p.status === 'PUBLISHED' ? 'Published' : p.status === 'DRAFT' ? 'Draft' : 'Archived')}</Badge></td>
                <td className="whitespace-nowrap text-xs text-slate-500">{fmtDateTime(p.updatedAt)} · {p.updatedBy}</td>
                <td className="whitespace-nowrap text-right">
                  <span className="inline-flex gap-1">
                    {p.status === 'PUBLISHED' && <Link href={`/p/${p.slug}`} className="btn btn-sm">{t('View')}</Link>}
                    <Link href={`/admin/pages/${p.id}`} className="btn btn-sm">{t('Edit')}</Link>
                  </span>
                </td>
              </tr>
            ))}
            {pages.length === 0 && <tr><td colSpan={7} className="py-8 text-center text-sm text-slate-500">{t('No pages yet.')}</td></tr>}
          </tbody>
        </table>
      </Card>
    </>
  );
}
