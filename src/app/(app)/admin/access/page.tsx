import Link from 'next/link';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { localized } from '@/i18n/core';
import { ACTIONS, COMPETENCY_LIBRARY, COMPETENCY_PROFILES, COMPETENCY_SCALES, CORE_LOOKUPS, CORE_POSITIONS, CORE_STRUCTURE, decide, entityRes, loadGrants, moduleRes, pageRes } from '@/platform/permissions';
import { importRes, IMPORT_TYPES, TYPE_LABELS } from '@/server/import/engine';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { savePermissionsAction } from '@/app/actions/platform';

const ACTION_LABEL: Record<string, string> = { VIEW: 'View', CREATE: 'Create', EDIT: 'Edit', DELETE: 'Delete', EXPORT: 'Export', APPROVE: 'Approve' };

/** Access matrix: rows are modules with their pages and entities, columns are actions; per role or per user. */
export default async function AccessPage({ searchParams }: { searchParams: Promise<{ role?: string; user?: string; resource?: string }> }) {
  const me = await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const sp = await searchParams;
  const [roles, users, modules, pages, entities] = await Promise.all([
    db.role.findMany({ orderBy: [{ system: 'desc' }, { id: 'asc' }] }),
    db.user.findMany({ where: { active: true, platformOwner: false, companyId: me.companyId }, orderBy: { name: 'asc' } }),
    db.module.findMany({ orderBy: { sortOrder: 'asc' } }),
    db.page.findMany({ where: { status: { not: 'ARCHIVED' } }, orderBy: { slug: 'asc' } }),
    db.entity.findMany({ where: { active: true }, orderBy: { code: 'asc' } }),
  ]);
  const user = sp.user ? users.find((u) => String(u.id) === sp.user) : undefined;
  const role = user ? roles.find((r) => r.code === user.role) : roles.find((r) => r.code === sp.role) ?? roles.find((r) => r.permission !== 'ADMIN') ?? roles[0];
  const subjectType = user ? 'USER' : 'ROLE';
  const subjectKey = user ? String(user.id) : role!.code;
  const own = new Map((await db.permissionGrant.findMany({ where: { subjectType, subjectKey } })).map((g) => [`${g.resource}|${g.action}`, g.allow]));
  const roleName = (r: { code: string; nameAz: string; nameEn: string }) => localized({ name: r.code, nameAz: r.nameAz, nameEn: r.nameEn }, locale);
  const isAdminLevel = role?.permission === 'ADMIN';
  // for a user: what applies in the end (their own grants over the role's)
  const effective = user && role ? await loadGrants({ id: user.id, role: role.permission, roleCode: role.code }) : null;

  const rows: { resource: string; label: string; kind: string; depth: number; parent: string | null }[] = [];
  for (const m of modules) {
    if (m.code === 'admin') continue;
    rows.push({ resource: moduleRes(m.code), label: locale === 'az' ? m.nameAz : m.nameEn, kind: t('Module'), depth: 0, parent: null });
    for (const p of pages.filter((x) => x.moduleId === m.id)) rows.push({ resource: pageRes(p.slug), label: locale === 'az' ? p.titleAz : p.titleEn, kind: t('Page'), depth: 1, parent: m.code });
    for (const e of entities.filter((x) => x.moduleId === m.id)) rows.push({ resource: entityRes(e.code), label: locale === 'az' ? e.nameAz : e.nameEn, kind: t('Entity'), depth: 1, parent: m.code });
    // the import types: View = use the type, Create = add records, Edit = update existing records
    // Core HR master data with rights of their own (B1)
    if (m.code === 'core') for (const [resource, label] of [[CORE_STRUCTURE, 'Organisational Structure'], [CORE_POSITIONS, 'Positions'], [CORE_LOOKUPS, 'Lookups']] as const) rows.push({ resource, label: t(label), kind: t('Master data'), depth: 1, parent: m.code });
    // competencies (G1): libraries and profiles with rights of their own; APPROVE = activating a version
    if (m.code === 'competency') for (const [resource, label] of [[COMPETENCY_LIBRARY, 'Competency library'], [COMPETENCY_SCALES, 'Rating scales'], [COMPETENCY_PROFILES, 'Position profiles']] as const) rows.push({ resource, label: t(label), kind: t('Resource'), depth: 1, parent: m.code });
    if (m.code === 'import') for (const type of IMPORT_TYPES) rows.push({ resource: importRes(type), label: t(TYPE_LABELS[type][0]), kind: t('Import type'), depth: 1, parent: m.code });
  }
  for (const p of pages.filter((x) => x.moduleId === null)) rows.push({ resource: pageRes(p.slug), label: locale === 'az' ? p.titleAz : p.titleEn, kind: t('Page'), depth: 0, parent: null });
  for (const e of entities.filter((x) => x.moduleId === null)) rows.push({ resource: entityRes(e.code), label: locale === 'az' ? e.nameAz : e.nameEn, kind: t('Entity'), depth: 0, parent: null });

  const tab = (href: string, label: string, on: boolean) => (
    <Link key={href} href={href} className={`rounded-md border px-2.5 py-1.5 text-sm ${on ? 'border-brand-600 bg-brand-50 font-medium text-brand-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>{label}</Link>
  );

  return (
    <>
      <PageHeader title={t('Access Management')} subtitle={t('Who may view, create, edit, delete, export and approve — per module, page and entity')} />
      <Notice tone="blue">
        {t('Role permissions are the defaults. A permission set for a specific user overrides the role and can also deny. A setting on a page or entity overrides the setting of its module. Everything is checked on the server for every page, action and export, together with the user’s organisational scope.')}
      </Notice>

      <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t('By role')}</div>
      <div className="mb-4 flex flex-wrap gap-1.5">{roles.map((r) => tab(`/admin/access?role=${r.code}`, roleName(r), !user && role?.code === r.code))}</div>
      <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{t('By user (overrides the role)')}</div>
      <div className="mb-4 flex flex-wrap gap-1.5">{users.map((u) => tab(`/admin/access?user=${u.id}`, u.name, user?.id === u.id))}</div>

      <Card pad={false} title={user
        ? <>{t('User')}: {user.name} <span className="ml-2 text-xs font-normal text-slate-500">{user.email} · {t('Role')}: {role ? roleName(role) : user.role}</span></>
        : <>{t('Role')}: {role ? roleName(role) : ''} {role?.system && <span className="ml-2"><Badge tone="blue">{t('system')}</Badge></span>}</>}>
        {isAdminLevel ? (
          <p className="p-4 text-sm text-slate-600">{t('The Administrator permission level always has every permission, including the Admin Panel; it cannot be restricted here. To limit someone, give them another role.')}</p>
        ) : (
          <ActionForm action={savePermissionsAction} hidden={{ subjectType, subjectKey }}>
            <table className="tbl" data-access-matrix>
              <thead><tr><th>{t('Module / page / entity')}</th>{ACTIONS.map((a) => <th key={a} className="text-center">{t(ACTION_LABEL[a])}</th>)}{user && <th>{t('Result')}</th>}</tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.resource} className={`${r.depth === 0 ? 'bg-slate-50' : ''} ${sp.resource === r.resource ? 'outline outline-2 -outline-offset-2 outline-brand-500' : ''}`}>
                    <td style={{ paddingLeft: `${0.75 + r.depth * 1.25}rem` }}>
                      <input type="hidden" name="resource" value={r.resource} />
                      <span className={r.depth === 0 ? 'font-semibold' : ''}>{r.label}</span> <span className="text-xs text-slate-400">{r.kind}</span>
                    </td>
                    {ACTIONS.map((a) => {
                      const v = own.get(`${r.resource}|${a}`);
                      return (
                        <td key={a} className="text-center">
                          {user || r.depth > 0 ? (
                            // three-way: a user setting overrides the role; a page/entity setting overrides its module
                            <select name={`g|${r.resource}|${a}`} defaultValue={v === undefined ? 'inherit' : v ? 'allow' : 'deny'} className="rounded border border-slate-300 bg-white px-1 py-0.5 text-xs" aria-label={`${r.label} ${a}`}>
                              <option value="inherit">{user ? t('as role') : t('as module')}</option><option value="allow">✓ {t('allow')}</option><option value="deny">✗ {t('deny')}</option>
                            </select>
                          ) : <input type="checkbox" name={`g|${r.resource}|${a}`} value="allow" defaultChecked={v === true} aria-label={`${r.label} ${a}`} />}
                        </td>
                      );
                    })}
                    {user && effective && <td className="whitespace-nowrap text-xs text-slate-600">{ACTIONS.filter((a) => decide(effective, false, r.resource, a, r.parent)).map((a) => t(ACTION_LABEL[a])).join(', ') || <span className="text-red-700">{t('no access')}</span>}</td>}
                  </tr>
                ))}
                <tr><td className="font-semibold">{t('Admin Panel')}</td><td colSpan={ACTIONS.length + (user ? 1 : 0)} className="text-xs text-slate-500">✗ {t('Only the Administrator permission level; not available to this role.')}</td></tr>
              </tbody>
            </table>
            <div className="flex items-center gap-3 p-4">
              <SubmitButton>{t('Save permissions')}</SubmitButton>
              <span className="text-xs text-slate-500">{user ? t('“as role” removes the user-specific setting.') : t('Tick a module to grant it. For a page or entity, “as module” follows the module; allow or deny makes an exception.')}</span>
            </div>
          </ActionForm>
        )}
      </Card>
    </>
  );
}
