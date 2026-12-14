import Link from 'next/link';
import { db } from '@/server/db';
import { requirePlatform } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { installationCompanyId, isExpired, PLANS, usageOf, type PlanCode } from '@/server/licensing';
import { EditDialog, Field } from '@/components/action-form';
import { Badge, Card, Notice, PageHeader, Stat } from '@/components/ui';
import { UsageBar } from '@/components/license';
import { fmtDate } from '@/lib/format';
import { createCompanyAction } from '@/app/actions/licensing';

export const dynamic = 'force-dynamic';

/** Companies with their plan, licence and how much of it is in use. */
export default async function PlatformHome() {
  await requirePlatform();
  const { t } = await getI18n();
  const companies = await db.company.findMany({ orderBy: { id: 'asc' } });
  const usage = await Promise.all(companies.map((c) => usageOf(c.id)));
  const installation = await installationCompanyId();
  const expired = await Promise.all(companies.map((c) => isExpired(c)));
  const licensed = usage.reduce((s, u) => s + u.licensed, 0), active = usage.reduce((s, u) => s + u.active, 0);

  return (
    <>
      <PageHeader title={t('Companies')} subtitle={t('Each company with its license plan, licensed users and how many are in use')}>
        <EditDialog action={createCompanyAction} title={t('Add company')} label={t('Add company')} className="btn btn-primary" submitLabel={t('Create company')}>
          <Field label={t('Company name')}><input name="name" required className="input" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('License plan')}>
              <select name="plan" defaultValue="STARTER" className="input">
                {(Object.keys(PLANS) as PlanCode[]).map((p) => <option key={p} value={p}>{PLANS[p].name}{PLANS[p].seats ? ` — ${PLANS[p].seats} ${t('users')}` : ` — ${t('custom')}`}</option>)}
              </select>
            </Field>
            <Field label={t('Licensed users')} hint={t('Used for the Enterprise plan; Starter and Business have a fixed number.')}><input name="licensedUsers" type="number" min={0} className="input" /></Field>
            <Field label={t('Start date')}><input name="startDate" type="date" className="input" /></Field>
            <Field label={t('Expiry date')} hint={t('Valid through the whole of this day in the company time zone; the license expires when the next day begins.')}><input name="expiryDate" type="date" className="input" /></Field>
          </div>
          <Field label={t('Notes')}><input name="notes" className="input" /></Field>
        </EditDialog>
      </PageHeader>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label={t('Companies')} value={companies.length} hint={t('{n} suspended', { n: companies.filter((c) => c.status !== 'ACTIVE').length })} />
        <Stat label={t('Licensed users')} value={licensed} />
        <Stat label={t('Active users')} value={active} />
        <Stat label={t('License usage')} value={`${licensed ? Math.round((active / licensed) * 100) : 0}%`} />
      </div>

      <Card pad={false}>
        <table className="tbl" data-companies>
          <thead><tr><th>{t('Company')}</th><th>{t('Plan')}</th><th className="text-right">{t('Licensed users')}</th><th className="text-right">{t('Active users')}</th><th>{t('License usage')}</th><th>{t('Status')}</th><th>{t('Expiry date')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {companies.map((c, i) => (
              <tr key={c.id}>
                <td className="font-medium"><Link href={`/platform/companies/${c.id}`}>{c.name}</Link>{c.id === installation && <span className="ml-2"><Badge tone="blue">{t('this installation')}</Badge></span>}</td>
                <td>{PLANS[c.plan as PlanCode]?.name ?? c.plan}</td>
                <td className="text-right tabular-nums">{usage[i].licensed}</td>
                <td className="text-right tabular-nums">{usage[i].active}</td>
                <td><UsageBar active={usage[i].active} licensed={usage[i].licensed} /></td>
                <td>{c.status === 'ACTIVE' ? <Badge tone="green">{t('Active')}</Badge> : <Badge tone="red">{t('Suspended')}</Badge>}</td>
                <td className="whitespace-nowrap">{fmtDate(c.expiryDate)}{expired[i] && <span className="ml-1 text-xs font-medium text-red-700">{t('expired')}</span>}</td>
                <td className="text-right"><Link className="btn btn-sm" href={`/platform/companies/${c.id}`}>{t('Manage')}</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title={t('License plans')} pad={false}>
          <table className="tbl">
            <thead><tr><th>{t('Plan')}</th><th>{t('Licensed users')}</th></tr></thead>
            <tbody>{(Object.keys(PLANS) as PlanCode[]).map((p) => <tr key={p}><td className="font-medium">{PLANS[p].name}</td><td>{PLANS[p].seats ?? t('agreed individually')}</td></tr>)}</tbody>
          </table>
          <p className="px-4 py-3 text-xs text-slate-500">{t('Only active users count against the license. Payment is not handled by the system.')}</p>
        </Card>
        <Notice tone="blue">
          <b>{t('One company per installation, for now.')}</b> {t('The business data of this installation is not yet separated by company, so licensed users can be provisioned only for the company marked “this installation”. Other companies can be registered with their license in advance.')}
        </Notice>
      </div>
    </>
  );
}
