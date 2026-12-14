import Link from 'next/link';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { ICON_NAMES } from '@/platform/icons';
import { EditDialog, Field } from '@/components/action-form';
import { ActiveBadge, DeleteButton, ToggleActive } from '@/components/manage';
import { Icon } from '@/components/sidebar';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { deleteModuleAction, saveModuleAction, toggleModuleAction } from '@/app/actions/platform';

export default async function ModulesPage() {
  await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const modules = await db.module.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], include: { pages: true, entities: true, _count: { select: { menuItems: true } } } });
  const fields = (m?: (typeof modules)[number]) => (
    <>
      {!m && <Field label={t('Code')} hint={t('Lowercase letters, digits and _ ; cannot be changed later.')}><input name="code" required className="input font-mono" /></Field>}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={m?.nameAz ?? ''} required className="input" /></Field>
        <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={m?.nameEn ?? ''} required className="input" /></Field>
        <Field label={t('Icon')}><select name="icon" defaultValue={m?.icon ?? 'box'} className="input">{ICON_NAMES.map((i) => <option key={i}>{i}</option>)}</select></Field>
        <Field label={t('Order')}><input name="sortOrder" defaultValue={m?.sortOrder ?? modules.length + 1} required className="input num" /></Field>
      </div>
      <Field label={t('Description')}><input name="description" defaultValue={m?.description ?? ''} className="input" /></Field>
      {(m?.active ?? true) && <input type="hidden" name="active" value="on" />}
    </>
  );
  return (
    <>
      <PageHeader title={t('Module Management')} subtitle={t('Business modules of the platform: each groups pages, entities, menu items and permissions')}>
        <EditDialog action={saveModuleAction} title={t('Add module')} label={t('Add')} className="btn btn-primary">{fields()}</EditDialog>
      </PageHeader>
      <Notice tone="blue">{t('A module is a container. Create its entities and forms in Entities & Forms, its pages in the Page Builder, place it in the menu in Menu Management, and decide who may use it in Access Management. The Grading module keeps its own calculation engine and is not configured here.')}</Notice>
      <Card pad={false}>
        <table className="tbl">
          <thead><tr><th>{t('Module')}</th><th>{t('Code')}</th><th>{t('Pages')}</th><th>{t('Entities')}</th><th className="num">{t('Menu items')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {modules.map((m) => (
              <tr key={m.id}>
                <td><span className="flex items-center gap-2 font-medium"><Icon name={m.icon} />{locale === 'az' ? m.nameAz : m.nameEn}{m.system && <Badge tone="blue">{t('system')}</Badge>}</span>{m.description && <div className="text-xs text-slate-500">{m.description}</div>}</td>
                <td className="font-mono text-xs">{m.code}</td>
                <td className="text-xs">{m.pages.length ? m.pages.map((p) => <Link key={p.id} href={`/admin/pages/${p.id}`} className="mr-2 text-brand-700 hover:underline">{locale === 'az' ? p.titleAz : p.titleEn}</Link>) : '—'}</td>
                <td className="text-xs">{m.entities.length ? m.entities.map((e) => <Link key={e.id} href={`/admin/entities/${e.id}`} className="mr-2 text-brand-700 hover:underline">{locale === 'az' ? e.nameAz : e.nameEn}</Link>) : '—'}</td>
                <td className="num">{m._count.menuItems}</td>
                <td><ActiveBadge active={m.active} /></td>
                <td className="whitespace-nowrap text-right">
                  <span className="inline-flex gap-1">
                    <Link href={`/admin/access?resource=module:${m.code}`} className="btn btn-sm">{t('Permissions')}</Link>
                    <EditDialog action={saveModuleAction} hidden={{ id: m.id }} title={t('Edit — {name}', { name: m.code })} label={t('Edit')}>{fields(m)}</EditDialog>
                    {!m.system && <ToggleActive action={toggleModuleAction} hidden={{ id: m.id }} active={m.active} what={m.nameEn} effect={t('Its menu, pages and entities become unavailable to everyone; the data is kept.')} />}
                    {!m.system && <DeleteButton action={deleteModuleAction} hidden={{ id: m.id }} what={m.nameEn} note={m.pages.length + m.entities.length + m._count.menuItems ? t('Pages, entities or menu items belong to it, so the system will refuse; deactivate instead.') : undefined} />}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
