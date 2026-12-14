import Link from 'next/link';
import { allowed, requireAccess } from '@/server/auth';
import { moduleRes } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { listEmployees } from '@/core/employees';
import { lookupLabel } from '@/core/lookups';
import { ActiveBadge } from '@/components/manage';
import { Card, Empty, PageHeader } from '@/components/ui';
import { fmtDate } from '@/lib/format';

export const dynamic = 'force-dynamic';

/** Employee master: server-side search, filter and paging; a Structure Manager sees their units only. */
export default async function EmployeesPage({ searchParams }: { searchParams: Promise<{ q?: string; show?: string; page?: string }> }) {
  const { user, scope } = await requireAccess();
  const { t, locale } = await getI18n();
  const { q = '', show = '', page = '1' } = await searchParams;
  const status = show === 'inactive' ? 'inactive' : show === 'all' ? 'all' : 'active';
  const list = await listEmployees(user.companyId ?? 1, scope, { q, status, page: Number(page) || 1, pageSize: 50 });
  const canCreate = !scope && (await allowed(moduleRes('core'), 'CREATE'));
  const pages = Math.max(1, Math.ceil(list.total / list.pageSize));
  const link = (p: number) => `/core/employees?${new URLSearchParams({ ...(q ? { q } : {}), ...(show ? { show } : {}), page: String(p) })}`;

  return (
    <>
      <PageHeader title={t('Employees')} subtitle={t('{n} employees · an employee is a person; a login account is linked to an employee separately', { n: list.total })}>
        {(await allowed(moduleRes('core'), 'EXPORT')) && <a className="btn" href={`/api/core/export?kind=employees${q ? `&q=${encodeURIComponent(q)}` : ''}&show=${status}`}>{t('Export')}</a>}
        {canCreate && <Link href="/core/employees/new" className="btn btn-primary">{t('Add')}</Link>}
      </PageHeader>
      <form className="mb-3 flex flex-wrap items-end gap-2">
        <div><label className="label">{t('Search')}</label><input name="q" defaultValue={q} placeholder={t('Number, name, e-mail…')} className="input w-64" /></div>
        <div>
          <label className="label">{t('Status')}</label>
          <select name="show" defaultValue={show} className="input"><option value="">{t('Active')}</option><option value="inactive">{t('Inactive')}</option><option value="all">{t('All')}</option></select>
        </div>
        <button className="btn">{t('Filter')}</button>
        {(q || show) && <Link href="/core/employees" className="btn">{t('Clear')}</Link>}
      </form>
      <Card pad={false}>
        {list.rows.length === 0 ? <Empty>{t('No employees match the filter.')}</Empty> : (
          <table className="tbl" data-employees>
            <thead><tr><th>{t('Employee number')}</th><th>{t('Name')}</th><th>{t('Position')}</th><th>{t('Organisational unit')}</th><th>{t('Hire date')}</th><th>{t('Employee status')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {list.rows.map((e) => {
                const a = e.assignments[0];
                return (
                  <tr key={e.id}>
                    <td className="font-mono text-xs">{e.employeeNo}</td>
                    <td className="font-medium">{e.fullName}</td>
                    <td className="text-xs">{a ? `${a.position.pcode} · ${a.position.titleDetail || a.position.title}` : <span className="text-amber-700">{t('No current assignment')}</span>}</td>
                    <td className="text-xs text-slate-600">{a?.orgUnit.name ?? '—'}</td>
                    <td className="text-xs">{fmtDate(e.hireDate)}</td>
                    <td className="text-xs">{lookupLabel(e.status, locale) || '—'}</td>
                    <td><ActiveBadge active={e.active} /></td>
                    <td className="text-right"><Link href={`/core/employees/${e.id}`} className="btn btn-sm">{t('Open')}</Link></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
      {pages > 1 && (
        <div className="mt-3 flex items-center gap-2 text-sm" data-pager>
          {list.page > 1 && <Link className="btn btn-sm" href={link(list.page - 1)}>← {t('Previous')}</Link>}
          <span className="text-slate-600">{t('Page {p} of {n}', { p: list.page, n: pages })}</span>
          {list.page < pages && <Link className="btn btn-sm" href={link(list.page + 1)}>{t('Next')} →</Link>}
        </div>
      )}
    </>
  );
}
