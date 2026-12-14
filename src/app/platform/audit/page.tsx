import { db } from '@/server/db';
import { requirePlatform } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { Badge, Card, Empty, PageHeader } from '@/components/ui';
import { fmtDateTime } from '@/lib/format';

export const dynamic = 'force-dynamic';

/** License-sensitive events of every company: provisioning, (de)activation, licence changes, suspension. */
export default async function LicenseLogPage() {
  await requirePlatform();
  const { t } = await getI18n();
  const [rows, companies] = await Promise.all([
    db.auditLog.findMany({
      where: { OR: [{ entity: { in: ['License', 'Company'] } }, { entity: 'User', action: 'CREATE' }, { entity: 'User', field: 'active' }] },
      orderBy: { id: 'desc' }, take: 300,
    }),
    db.company.findMany(),
  ]);
  const name = new Map(companies.map((c) => [c.id, c.name]));
  return (
    <>
      <PageHeader title={t('License log')} subtitle={t('Who provisioned, activated or deactivated a user, changed a license or suspended a company — and when')} />
      <Card pad={false}>
        {rows.length === 0 ? <Empty>{t('No audit entries match.')}</Empty> : (
          <table className="tbl" data-license-log>
            <thead><tr><th>{t('Date / time (UTC)')}</th><th>{t('By')}</th><th>{t('Company')}</th><th>{t('Action')}</th><th>{t('Item')}</th><th>{t('Field')}</th><th>{t('Old value')}</th><th>{t('New value')}</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap text-xs text-slate-600">{fmtDateTime(r.createdAt)}</td>
                  <td>{r.userName}</td><td>{(r.companyId !== null && name.get(r.companyId)) || '—'}</td>
                  <td><Badge tone={r.action === 'CREATE' ? 'green' : 'slate'}>{t(r.action)}</Badge></td>
                  <td><span className="text-xs text-slate-500">{t(r.entity)}</span> {r.entityLabel}</td>
                  <td className="text-xs">{r.field}</td><td className="text-xs text-slate-600">{r.oldValue}</td><td className="text-xs">{r.newValue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
