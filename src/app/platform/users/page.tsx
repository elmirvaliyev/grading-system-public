import Link from 'next/link';
import { db } from '@/server/db';
import { requirePlatform } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { ActiveBadge } from '@/components/manage';
import { Badge, Card, PageHeader } from '@/components/ui';
import { fmtDate } from '@/lib/format';

export const dynamic = 'force-dynamic';

/** Every account of the platform: licensed users by company, and the Platform Owners. */
export default async function PlatformUsersPage() {
  await requirePlatform();
  const { t } = await getI18n();
  const [users, companies] = await Promise.all([db.user.findMany({ orderBy: [{ platformOwner: 'desc' }, { companyId: 'asc' }, { id: 'asc' }] }), db.company.findMany()]);
  const company = new Map(companies.map((c) => [c.id, c]));
  return (
    <>
      <PageHeader title={t('Users')} subtitle={t('All licensed accounts by company. New accounts are provisioned on the company page.')} />
      <Card pad={false}>
        <table className="tbl" data-platform-users>
          <thead><tr><th>{t('User')}</th><th>{t('E-mail')}</th><th>{t('Company')}</th><th>{t('Role')}</th><th>{t('Counts against the license')}</th><th>{t('Created')}</th><th>{t('Status')}</th></tr></thead>
          <tbody>
            {users.map((u) => {
              const c = u.companyId ? company.get(u.companyId) : null;
              return (
                <tr key={u.id}>
                  <td className="font-medium">{u.name}</td><td>{u.email}</td>
                  <td>{u.platformOwner ? <span className="text-slate-400">—</span> : c ? <Link href={`/platform/companies/${c.id}`}>{c.name}</Link> : '?'}</td>
                  <td>{u.platformOwner ? <Badge tone="blue">{t('Platform Owner')}</Badge> : <span className="font-mono text-xs">{u.role}</span>}</td>
                  <td>{u.platformOwner ? t('No') : u.active ? t('Yes') : t('No — inactive')}</td>
                  <td className="text-xs">{fmtDate(u.createdAt)}</td><td><ActiveBadge active={u.active} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="px-4 py-2 text-xs text-slate-500">{t('Platform Owner accounts are created from the command line of the server and never count against a company license.')}</p>
      </Card>
    </>
  );
}
