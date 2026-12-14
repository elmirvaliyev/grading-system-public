import { db } from '@/server/db';
import { requireUser, ROLES } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { localized } from '@/i18n/core';
import Link from 'next/link';
import { EditDialog, Field } from '@/components/action-form';
import { ActiveBadge, DeleteButton, ToggleActive } from '@/components/manage';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { isExpired, PLANS, usageOf, type PlanCode } from '@/server/licensing';
import { fmtDate } from '@/lib/format';
import { saveUserAction } from '@/app/actions/admin';
import { linkUserEmployeeAction } from '@/app/actions/core';
import { SearchSelect } from '@/components/search-select';
import { deleteRoleAction, deleteUserAction, saveRoleAction, toggleRoleAction, toggleUserAction } from '@/app/actions/manage';

const PERMISSION: Record<string, string> = {
  ADMIN: 'Company administrator — everything in the company: rules, roles and access',
  HR: 'HR user — positions, structures, evaluations, import',
  VIEWER: 'Viewer — read only',
  STRUCTURE: 'Structure manager — view only, limited to the assigned unit',
};

export default async function UsersPage() {
  const me = await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const [users, roles, history, units] = await Promise.all([
    // the accounts provisioned for this company; Platform Owner accounts are not company users
    db.user.findMany({ where: { platformOwner: false, companyId: me.companyId }, orderBy: { id: 'asc' }, include: { structureAccess: { where: { active: true }, include: { orgUnit: true } }, employee: true } }),
    db.role.findMany({ orderBy: [{ system: 'desc' }, { id: 'asc' }] }),
    db.auditLog.groupBy({ by: ['userId'], _count: true }),
    db.orgUnit.findMany({ where: { active: true } }),
  ]);
  // units as an indented tree for the "assigned unit" list
  const unitOptions: { id: number; label: string }[] = [];
  const walkUnits = (parentId: number | null, depth: number) => units.filter((x) => x.parentId === parentId).sort((a, b) => a.name.localeCompare(b.name, 'az')).forEach((x) => {
    unitOptions.push({ id: x.id, label: `${'— '.repeat(depth)}${x.name || '?'} (${x.type})` });
    walkUnits(x.id, depth + 1);
  });
  walkUnits(null, 0);
  const company = me.companyId ? await db.company.findUnique({ where: { id: me.companyId } }) : null;
  const usage = me.companyId ? await usageOf(me.companyId) : null;
  const expired = company ? await isExpired(company) : false;
  const scopeOf = (u: (typeof users)[number]) => u.structureAccess.map((g) => `${g.orgUnit.name || g.orgUnit.type}${g.includeChildren ? ` ${t('+ child units')}` : ''}`).join('; ');
  const acted = new Set(history.map((h) => h.userId));
  const roleName = (code: string) => { const r = roles.find((x) => x.code === code); return r ? localized({ name: r.code, nameAz: r.nameAz, nameEn: r.nameEn }, locale) : code; };
  // editing only: accounts are created by the Platform Owner, never here
  const userFields = (u: (typeof users)[number]) => (
    <>
      <Field label={t('Name')}><input name="name" defaultValue={u.name} required className="input" /></Field>
      <Field label={t('Role')}>
        <select name="role" defaultValue={u.role} className="input">
          {roles.filter((r) => r.active || r.code === u.role).map((r) => <option key={r.code} value={r.code}>{roleName(r.code)}</option>)}
        </select>
      </Field>
      <Field label={t('Assigned organisational unit')} hint={t('Mandatory for a Structure Manager, who sees only this unit. Other roles see the whole organisation.')}>
        <select name="orgUnitId" defaultValue={u.structureAccess[0]?.orgUnitId ?? ''} className="input">
          <option value="">{t('(none)')}</option>
          {unitOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
        </select>
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="includeChildren" defaultChecked={u.structureAccess[0]?.includeChildren ?? true} /> {t('Include child units')}
      </label>
      <Field label={t('New password (optional)')} hint={t('At least 8 characters.')}>
        <input name="password" type="password" minLength={8} className="input" autoComplete="new-password" />
      </Field>
    </>
  );
  const roleFields = (r?: (typeof roles)[number]) => (
    <>
      {!r && <Field label={t('Code')} hint={t('Letters, digits and _ ; stored in capitals.')}><input name="code" required className="input font-mono" /></Field>}
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={r?.nameAz ?? ''} required className="input" /></Field>
        <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={r?.nameEn ?? ''} required className="input" /></Field>
      </div>
      <Field label={t('Permission level')}>
        <select name="permission" defaultValue={r?.permission ?? 'VIEWER'} className="input" disabled={r?.system}>
          {ROLES.map((p) => <option key={p} value={p}>{t(PERMISSION[p])}</option>)}
        </select>
      </Field>
      {r?.system && <input type="hidden" name="permission" value={r.permission} />}
      <Field label={t('Description')}><input name="description" defaultValue={r?.description ?? ''} className="input" /></Field>
    </>
  );

  return (
    <>
      <PageHeader title={t('Users & Access')} subtitle={t('The accounts provisioned for your company: their roles, structure access and permissions')} />

      {usage && company && (
        <Notice tone={usage.free === 0 ? 'amber' : 'blue'}>
          <span data-license-indicator><b>{t('Licensed users')}: {usage.active} / {usage.licensed}</b></span>
          <span className="text-slate-600"> · {t('plan')}: {PLANS[company.plan as PlanCode]?.name ?? company.plan}{company.expiryDate && <> · <span data-license-expiry={fmtDate(company.expiryDate)}>{t('valid through {date} (inclusive)', { date: fmtDate(company.expiryDate) })}</span>{expired && <b className="text-red-700"> — {t('expired')}</b>}</>}</span>
          <div className="mt-1 text-xs">{t('Only active accounts count. New accounts are provisioned by the system provider — contact the system provider for additional users.')}</div>
        </Notice>
      )}

      <Card title={t('Users')} pad={false}>
        <table className="tbl">
          <thead><tr><th>{t('User')}</th><th>{t('E-mail')}</th><th>{t('Role')}</th><th>{t('Structure access')}</th><th>{t('Employee')}</th><th>{t('Language')}</th><th>{t('Created')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td className="font-medium">{u.name}{u.id === me.id && <span className="ml-2 text-xs text-slate-500">({t('you')})</span>}</td>
                <td>{u.email}</td>
                <td>{roleName(u.role)}</td>
                <td className="text-xs">{scopeOf(u) || <span className="text-slate-400">{t('Whole organisation')}</span>}</td>
                <td className="text-xs" data-user-employee>{u.employee ? <Link className="text-blue-700 hover:underline" href={`/core/employees/${u.employee.id}`}>{u.employee.employeeNo} · {u.employee.fullName}</Link> : <span className="text-slate-400">—</span>}</td>
                <td className="uppercase">{u.locale}</td>
                <td className="text-xs">{fmtDate(u.createdAt)}</td>
                <td><ActiveBadge active={u.active} /></td>
                <td className="whitespace-nowrap text-right">
                  <span className="inline-flex gap-1">
                    <Link href={`/admin/access?user=${u.id}`} className="btn btn-sm">{t('Permissions')}</Link>
                    <EditDialog action={saveUserAction} hidden={{ id: u.id }} title={t('Edit — {name}', { name: u.email })} label={t('Edit')}>{userFields(u)}</EditDialog>
                    <EditDialog action={linkUserEmployeeAction} hidden={{ userId: u.id }} title={t('Employee of — {name}', { name: u.email })} label={t('Employee')}>
                      <Field label={t('Employee')} hint={t('A login account belongs to at most one employee, and an employee to at most one account. Leave empty to unlink.')}>
                        <SearchSelect name="employeeId" source="employees" initial={u.employee ? { value: String(u.employee.id), label: `${u.employee.employeeNo} · ${u.employee.fullName}` } : null} />
                      </Field>
                    </EditDialog>
                    {u.id !== me.id && <ToggleActive action={toggleUserAction} hidden={{ id: u.id }} active={u.active} what={u.email} effect={t('The user can no longer sign in; their history is kept. The license seat becomes free.')} />}
                    {u.id !== me.id && <DeleteButton action={deleteUserAction} hidden={{ id: u.id }} what={u.email} note={acted.has(u.id) ? t('This user appears in the audit log, so the system will refuse; deactivate instead.') : undefined} />}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="px-4 py-2 text-xs text-slate-500">{t('Users who appear in the audit log cannot be deleted, so the trail stays complete. Deactivate them instead.')} {t('Activating an account needs a free license seat.')}</p>
      </Card>

      <Card title={t('Roles')} className="mt-4" pad={false} action={<EditDialog action={saveRoleAction} title={t('Add role')} label={t('Add')} className="btn btn-primary btn-sm">{roleFields()}</EditDialog>}>
        <table className="tbl">
          <thead><tr><th>{t('Role')}</th><th>{t('Code')}</th><th>{t('Permission level')}</th><th>{t('Description')}</th><th className="num">{t('Users')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {roles.map((r) => {
              const n = users.filter((u) => u.role === r.code).length;
              return (
                <tr key={r.id}>
                  <td className="font-medium">{roleName(r.code)}{r.system && <span className="ml-2"><Badge tone="blue">{t('system')}</Badge></span>}</td>
                  <td className="font-mono text-xs">{r.code}</td>
                  <td className="text-xs">{t(PERMISSION[r.permission] ?? r.permission)}</td>
                  <td className="max-w-xs text-xs text-slate-600">{r.description}</td>
                  <td className="num">{n}</td>
                  <td><ActiveBadge active={r.active} /></td>
                  <td className="whitespace-nowrap text-right">
                    <span className="inline-flex gap-1">
                      <Link href={`/admin/access?role=${r.code}`} className="btn btn-sm">{t('Permissions')}</Link>
                      <EditDialog action={saveRoleAction} hidden={{ id: r.id }} title={t('Edit — {name}', { name: r.code })} label={t('Edit')}>{roleFields(r)}</EditDialog>
                      {!r.system && <ToggleActive action={toggleRoleAction} hidden={{ id: r.id }} active={r.active} what={roleName(r.code)} effect={n ? t('{n} user(s) with this role will not be able to sign in.', { n }) : undefined} />}
                      {!r.system && <DeleteButton action={deleteRoleAction} hidden={{ id: r.id }} what={roleName(r.code)} note={n ? t('Users still have this role, so the system will refuse.') : undefined} />}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="px-4 py-2 text-xs text-slate-500">{t('Every role grants one permission level. The three system roles cannot be deleted or deactivated.')}</p>
      </Card>
    </>
  );
}
