import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { ICON_NAMES } from '@/platform/icons';
import { ActionButton, EditDialog, Field } from '@/components/action-form';
import { ActiveBadge, DeleteButton, ToggleActive } from '@/components/manage';
import { Icon } from '@/components/sidebar';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { deleteMenuItemAction, moveMenuItemAction, saveMenuItemAction, toggleMenuItemAction } from '@/app/actions/platform';

export default async function MenuPage() {
  await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const [items, pages, modules, roles] = await Promise.all([
    db.menuItem.findMany({ orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
    db.page.findMany({ orderBy: { slug: 'asc' } }),
    db.module.findMany({ orderBy: { sortOrder: 'asc' } }),
    db.role.findMany({ where: { active: true } }),
  ]);
  const title = (x: { titleAz: string; titleEn: string }) => (locale === 'az' ? x.titleAz : x.titleEn);
  const tree: { it: (typeof items)[number]; depth: number; first: boolean; last: boolean }[] = [];
  const walk = (parentId: number | null, depth: number) => {
    const list = items.filter((i) => i.parentId === parentId);
    list.forEach((it, i) => { tree.push({ it, depth, first: i === 0, last: i === list.length - 1 }); walk(it.id, depth + 1); });
  };
  walk(null, 0);
  const sections = tree.filter((x) => x.it.type === 'SECTION');

  const fields = (m?: (typeof items)[number]) => {
    const chosen = m ? (JSON.parse(m.roles) as string[]) : [];
    return (
      <>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('Type')}>
            <select name="type" defaultValue={m?.type ?? 'LINK'} className="input"><option value="LINK">{t('Menu item (link)')}</option><option value="SECTION">{t('Section (dropdown)')}</option></select>
          </Field>
          <Field label={t('Parent section')}>
            <select name="parentId" defaultValue={m?.parentId ?? ''} className="input">
              <option value="">{t('(top level)')}</option>
              {sections.filter((s) => s.it.id !== m?.id).map((s) => <option key={s.it.id} value={s.it.id}>{'— '.repeat(s.depth)}{title(s.it)}</option>)}
            </select>
          </Field>
          <Field label={t('Title (AZ)')}><input name="titleAz" defaultValue={m?.titleAz ?? ''} required className="input" /></Field>
          <Field label={t('Title (EN)')}><input name="titleEn" defaultValue={m?.titleEn ?? ''} required className="input" /></Field>
          <Field label={t('Icon')}><select name="icon" defaultValue={m?.icon ?? 'dot'} className="input">{ICON_NAMES.map((i) => <option key={i}>{i}</option>)}</select></Field>
          <Field label={t('Order')}><input name="sortOrder" defaultValue={m?.sortOrder ?? 99} required className="input num" /></Field>
          <Field label={t('Opens a page from the Page Builder')}>
            <select name="pageId" defaultValue={m?.pageId ?? ''} className="input"><option value="">{t('(none)')}</option>{pages.map((p) => <option key={p.id} value={p.id}>{title(p)} — /p/{p.slug}</option>)}</select>
          </Field>
          <Field label={t('…or a route')} hint={t('For built-in screens, e.g. /positions, or an entity screen /e/<code>.')}><input name="route" defaultValue={m?.route ?? ''} className="input font-mono" placeholder="/e/competency" /></Field>
          <Field label={t('Module')} hint={t('The item is shown only when the module is active and the user may view it.')}>
            <select name="moduleId" defaultValue={m?.moduleId ?? ''} className="input"><option value="">{t('(none)')}</option>{modules.map((x) => <option key={x.id} value={x.id}>{locale === 'az' ? x.nameAz : x.nameEn}</option>)}</select>
          </Field>
        </div>
        <fieldset>
          <legend className="label">{t('Show only to these roles (none ticked = decided by permissions)')}</legend>
          <div className="flex flex-wrap gap-3 text-sm">{roles.map((r) => <label key={r.code} className="flex items-center gap-1.5"><input type="checkbox" name="roles" value={r.code} defaultChecked={chosen.includes(r.code)} /> {locale === 'az' ? r.nameAz : r.nameEn}</label>)}</div>
        </fieldset>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="visible" defaultChecked={m?.visible ?? true} /> {t('Visible in the menu')}</label>
        {(m?.active ?? true) && <input type="hidden" name="active" value="on" />}
      </>
    );
  };

  return (
    <>
      <PageHeader title={t('Menu Management')} subtitle={t('Sections, items and their order. The sidebar is built from this table for each user.')}>
        <EditDialog action={saveMenuItemAction} title={t('Add menu item')} label={t('Add')} className="btn btn-primary" wide>{fields()}</EditDialog>
      </PageHeader>
      <Notice tone="blue">{t('Hiding a menu item does not protect its page: every page and action checks the user’s permission on the server. A section is shown only when the user can open at least one of its items.')}</Notice>
      <Card pad={false}>
        <table className="tbl">
          <thead><tr><th>{t('Title')}</th><th>{t('Type')}</th><th>{t('Opens')}</th><th>{t('Module')}</th><th>{t('Roles')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {tree.map(({ it, depth, first, last }) => {
              const page = pages.find((p) => p.id === it.pageId);
              const roleList = JSON.parse(it.roles) as string[];
              return (
                <tr key={it.id} className={it.type === 'SECTION' ? 'bg-slate-50' : ''}>
                  <td style={{ paddingLeft: `${0.75 + depth * 1.25}rem` }}>
                    <span className={`flex items-center gap-2 ${it.type === 'SECTION' ? 'font-semibold' : ''}`}><Icon name={it.icon} />{title(it)}</span>
                    <div className="text-xs text-slate-400">{locale === 'az' ? it.titleEn : it.titleAz}</div>
                  </td>
                  <td className="text-xs">{it.type === 'SECTION' ? t('Section') : t('Item')}</td>
                  <td className="font-mono text-xs">{page ? `/p/${page.slug}` : it.route ?? ''}{page && page.status !== 'PUBLISHED' && <span className="ml-2 font-sans"><Badge tone="amber">{t('page not published')}</Badge></span>}</td>
                  <td className="text-xs">{modules.find((x) => x.id === it.moduleId)?.code ?? ''}</td>
                  <td className="text-xs">{roleList.join(', ')}</td>
                  <td><ActiveBadge active={it.active} />{!it.visible && <span className="ml-1"><Badge>{t('hidden')}</Badge></span>}</td>
                  <td className="whitespace-nowrap text-right">
                    <span className="inline-flex gap-1">
                      {!first && <ActionButton action={moveMenuItemAction} hidden={{ id: it.id, dir: 'up' }}>↑</ActionButton>}
                      {!last && <ActionButton action={moveMenuItemAction} hidden={{ id: it.id, dir: 'down' }}>↓</ActionButton>}
                      <EditDialog action={saveMenuItemAction} hidden={{ id: it.id }} title={t('Edit — {name}', { name: title(it) })} label={t('Edit')} wide>{fields(it)}</EditDialog>
                      <ToggleActive action={toggleMenuItemAction} hidden={{ id: it.id }} active={it.active} what={title(it)} />
                      <DeleteButton action={deleteMenuItemAction} hidden={{ id: it.id }} what={title(it)} note={it.type === 'SECTION' ? t('A section that still has items cannot be deleted.') : undefined} />
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </>
  );
}
