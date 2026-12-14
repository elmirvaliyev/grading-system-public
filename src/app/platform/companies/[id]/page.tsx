import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requirePlatform } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { localized } from '@/i18n/core';
import { installationCompanyId, isExpired, PLANS, usageOf, type PlanCode } from '@/server/licensing';
import { ActionForm, ConfirmButton, EditDialog, Field, SubmitButton } from '@/components/action-form';
import { ActiveBadge, ToggleActive } from '@/components/manage';
import { Badge, Card, Notice, PageHeader, Stat } from '@/components/ui';
import { UsageBar } from '@/components/license';
import { fmtDate } from '@/lib/format';
import { platformToggleUserAction, provisionUserAction, setCompanyStatusAction, updateCompanyAction } from '@/app/actions/licensing';

export const dynamic = 'force-dynamic';

/** One company: licence and subscription, status, and its licensed accounts. */
export default async function CompanyPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePlatform();
  const { t, locale } = await getI18n();
  const company = await db.company.findUnique({ where: { id: Number((await params).id) } });
  if (!company) notFound();
  const [usage, users, roles, installation] = await Promise.all([
    usageOf(company.id),
    db.user.findMany({ where: { companyId: company.id, platformOwner: false }, orderBy: { id: 'asc' } }),
    db.role.findMany({ where: { active: true }, orderBy: [{ system: 'desc' }, { id: 'asc' }] }),
    installationCompanyId(),
  ]);
  const roleName = (code: string) => { const r = roles.find((x) => x.code === code); return r ? localized({ name: r.code, nameAz: r.nameAz, nameEn: r.nameEn }, locale) : code; };
  const here = company.id === installation;
  const suspended = company.status !== 'ACTIVE';
  // the form is offered whenever the company can have users at all; the seat limit and the expiry
  // are decided by the server when it is submitted
  const canProvision = here && !suspended;
  const expired = await isExpired(company);
  const blocked = !here ? t('Users can be provisioned only for the company of this installation.') : suspended ? t('The company is suspended.') : expired ? t('The license has expired.') : usage.free === 0 ? t('The licensed user limit has been reached. Additional licenses are required.') : null;
  const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');

  return (
    <>
      <PageHeader title={company.name} subtitle={<>{PLANS[company.plan as PlanCode]?.name ?? company.plan} · {suspended ? <Badge tone="red">{t('Suspended')}</Badge> : <Badge tone="green">{t('Active')}</Badge>}{here && <span className="ml-2"><Badge tone="blue">{t('this installation')}</Badge></span>}</>}>
        <Link href="/platform" className="btn">← {t('Companies')}</Link>
        {suspended
          ? <ConfirmButton action={setCompanyStatusAction} hidden={{ id: company.id, suspend: '' }} danger={false} className="btn btn-primary" confirmLabel={t('Reactivate company')} message={t('Reactivate "{name}"? Its users can sign in again.', { name: company.name })}>{t('Reactivate company')}</ConfirmButton>
          : <ConfirmButton action={setCompanyStatusAction} hidden={{ id: company.id, suspend: 'on' }} className="btn btn-danger" confirmLabel={t('Suspend company')} message={t('Suspend "{name}"? None of its users will be able to sign in until the company is reactivated. No data is deleted.', { name: company.name })}>{t('Suspend company')}</ConfirmButton>}
      </PageHeader>
      {suspended && <Notice tone="red">{t('This company is suspended: its users cannot sign in.')}</Notice>}
      {expired && <Notice tone="amber">{t('The license was valid through {date} (inclusive) and has expired. New users cannot be provisioned until it is extended.', { date: fmtDate(company.expiryDate) })}</Notice>}

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4" data-license-usage>
        <Stat label={t('Licensed users')} value={usage.licensed} />
        <Stat label={t('Active users')} value={usage.active} hint={usage.inactive ? t('{n} inactive (not counted)', { n: usage.inactive }) : undefined} />
        <Stat label={t('Free seats')} value={usage.free} />
        <Stat label={t('License usage')} value={`${usage.percent}%`} hint={<UsageBar active={usage.active} licensed={usage.licensed} />} />
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
        <Card title={t('License and subscription')}>
          <ActionForm action={updateCompanyAction} hidden={{ id: company.id }} className="space-y-3">
            <Field label={t('Company name')}><input name="name" defaultValue={company.name} required className="input" /></Field>
            <Field label={t('License plan')}>
              <select name="plan" defaultValue={company.plan} className="input">
                {(Object.keys(PLANS) as PlanCode[]).map((p) => <option key={p} value={p}>{PLANS[p].name}{PLANS[p].seats ? ` — ${PLANS[p].seats} ${t('users')}` : ` — ${t('custom')}`}</option>)}
              </select>
            </Field>
            <Field label={t('Licensed users')} hint={t('Used for the Enterprise plan; Starter and Business have a fixed number. It cannot be lower than the number of active users.')}>
              <input name="licensedUsers" type="number" min={0} defaultValue={company.licensedUsers} className="input" />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('Start date')}><input name="startDate" type="date" defaultValue={day(company.startDate)} className="input" /></Field>
              <Field label={t('Expiry date')} hint={t('Valid through the whole of this day in the company time zone; the license expires when the next day begins.')}><input name="expiryDate" type="date" defaultValue={day(company.expiryDate)} className="input" /></Field>
            </div>
            <Field label={t('Notes')}><input name="notes" defaultValue={company.notes ?? ''} className="input" /></Field>
            <SubmitButton>{t('Save license')}</SubmitButton>
          </ActionForm>
        </Card>

        <Card title={<>{t('Licensed users')} <span className="text-xs font-normal text-slate-500">— {usage.active} / {usage.licensed}</span></>} pad={false}
          action={canProvision ? (
            <EditDialog action={provisionUserAction} hidden={{ companyId: company.id }} title={t('Provision user — {name}', { name: company.name })} label={t('Provision user')} className="btn btn-primary btn-sm" submitLabel={t('Provision user')}>
              <Field label={t('E-mail')}><input name="email" type="email" required className="input" /></Field>
              <Field label={t('Name')}><input name="name" required className="input" /></Field>
              <Field label={t('Role')} hint={t('The Company Administrator can change the role and assign the structure later.')}>
                <select name="role" defaultValue={users.length ? 'VIEWER' : 'ADMIN'} className="input">
                  {roles.filter((r) => r.permission !== 'STRUCTURE').map((r) => <option key={r.code} value={r.code}>{roleName(r.code)}</option>)}
                </select>
              </Field>
              <Field label={t('Initial password')} hint={t('At least 8 characters. Ask the user to change it at first sign-in.')}><input name="password" type="password" required minLength={8} className="input" autoComplete="new-password" /></Field>
            </EditDialog>
          ) : undefined}>
          {blocked && <p className="border-b border-slate-100 px-4 py-2 text-xs text-amber-800" data-no-provision>{blocked}</p>}
          <table className="tbl" data-company-users>
            <thead><tr><th>{t('User')}</th><th>{t('E-mail')}</th><th>{t('Role')}</th><th>{t('Created')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="font-medium">{u.name}</td><td>{u.email}</td><td>{roleName(u.role)}</td><td className="text-xs">{fmtDate(u.createdAt)}</td><td><ActiveBadge active={u.active} /></td>
                  <td className="text-right"><ToggleActive action={platformToggleUserAction} hidden={{ id: u.id }} active={u.active} what={u.email} effect={t('The user can no longer sign in; their history is kept. The license seat becomes free.')} /></td>
                </tr>
              ))}
              {users.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-sm text-slate-500">{t('No users yet. Provision the first Company Administrator.')}</td></tr>}
            </tbody>
          </table>
          <p className="px-4 py-2 text-xs text-slate-500">{t('Roles, structure access and page permissions of these users are managed by the Company Administrator.')}</p>
        </Card>
      </div>
    </>
  );
}
