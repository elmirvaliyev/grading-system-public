import Link from 'next/link';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { auditWhere, companyTimeZone, readFilters, type AuditFilters } from '@/server/audit-query';
import { Badge, Card, Empty, PageHeader } from '@/components/ui';
import { fmtZoned } from '@/lib/format';
import { actionTone } from '@/lib/audit-tone';

export const dynamic = 'force-dynamic';
const PAGE = 100;
const MODULES = ['core', 'grading', 'import', 'admin', 'platform', 'auth'];

/** Admin Panel → Audit Log: the company's append-only trail with filters, detail and export. */
export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const me = await requireUser('ADMIN');
  const { t, tm } = await getI18n();
  const sp = await searchParams;
  const f = readFilters(sp);
  const n = Math.max(1, Number(sp.page) || 1);
  const tz = await companyTimeZone(me.companyId);
  const where = await auditWhere(me.companyId, f, tz);
  const base = { companyId: me.companyId ?? -1 };
  const [rows, total, entities, actions, users, units] = await Promise.all([
    db.auditLog.findMany({ where, orderBy: { id: 'desc' }, take: PAGE, skip: (n - 1) * PAGE }),
    db.auditLog.count({ where }),
    db.auditLog.findMany({ where: base, distinct: ['entity'], select: { entity: true } }),
    db.auditLog.findMany({ where: base, distinct: ['action'], select: { action: true } }),
    db.auditLog.findMany({ where: { ...base, userId: { not: null } }, distinct: ['userId'], select: { userId: true, userName: true } }),
    db.orgUnit.findMany({ where: { companyId: me.companyId ?? -1 }, orderBy: [{ level: 'asc' }, { name: 'asc' }], select: { id: true, name: true, level: true } }),
  ]);
  const kinds = [...new Set(entities.map((e) => e.entity.split(' · ')[0]))].sort();
  const query = (extra: Record<string, string>) => new URLSearchParams({ ...(Object.fromEntries(Object.entries(f)) as Record<string, string>), ...extra }).toString();
  const entityLabel = (e: string) => e.split(' · ').map((part, i) => (i === 0 ? t(part) : part)).join(' · ');
  const sel = (name: keyof AuditFilters, label: string, options: [string, string][]) => (
    <div><label className="label">{t(label)}</label>
      <select name={name} defaultValue={f[name] ?? ''} className="input"><option value="">{t('All')}</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
    </div>
  );

  return (
    <>
      <PageHeader title={t('Audit Log')} subtitle={t('{n} entries · times in {tz} · the trail cannot be edited or deleted', { n: total, tz })}>
        <a className="btn" href={`/api/audit/export?${query({})}`} data-audit-export>{t('Export to Excel')}</a>
      </PageHeader>
      <form className="mb-3 grid gap-2 md:grid-cols-4 xl:grid-cols-6" data-audit-filters>
        <div><label className="label">{t('Date from')}</label><input type="date" name="from" defaultValue={f.from} className="input" /></div>
        <div><label className="label">{t('Date to')}</label><input type="date" name="to" defaultValue={f.to} className="input" /></div>
        {sel('user', 'User', users.map((u) => [String(u.userId), u.userName]))}
        <div><label className="label">{t('Employee number')}</label><input name="employee" defaultValue={f.employee} className="input" /></div>
        {sel('module', 'Module', MODULES.map((m) => [m, t(`module:${m}`)]))}
        {sel('entity', 'What changed', kinds.map((k) => [k, t(k)]))}
        {sel('action', 'Action', actions.map((a) => a.action).sort().map((a) => [a, t(a)]))}
        {sel('unit', 'Structure', units.map((u) => [String(u.id), `${'· '.repeat(u.level - 1)}${u.name || '—'}`]))}
        <div><label className="label">{t('Record ID / key')}</label><input name="record" defaultValue={f.record} className="input" /></div>
        <div className="md:col-span-2"><label className="label">{t('Search')}</label><input name="q" defaultValue={f.q} className="input" placeholder={t('User, item, value…')} /></div>
        <div className="flex items-end gap-2"><button className="btn">{t('Filter')}</button>{Object.keys(f).length > 0 && <Link href="/audit" className="btn">{t('Clear')}</Link>}</div>
      </form>
      <Card pad={false}>
        {rows.length === 0 ? <Empty>{t('No audit entries match.')}</Empty> : (
          <table className="tbl" data-audit-rows>
            <thead><tr><th>{t('Date')}</th><th>{t('Time')}</th><th>{t('User')}</th><th>{t('Action')}</th><th>{t('Module')}</th><th>{t('Item')}</th><th>{t('Field')}</th><th>{t('Old value')}</th><th>{t('New value')}</th><th /></tr></thead>
            <tbody>
              {rows.map((r) => {
                const at = fmtZoned(r.createdAt, tz);
                return (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap text-xs">{at.date}</td>
                    <td className="whitespace-nowrap font-mono text-xs">{at.time}</td>
                    <td className="whitespace-nowrap">{r.userName}</td>
                    <td><Badge tone={actionTone(r.action)}>{t(r.action)}</Badge></td>
                    <td className="text-xs text-slate-500">{r.moduleCode ? t(`module:${r.moduleCode}`) : ''}</td>
                    <td><div className="text-xs text-slate-500">{entityLabel(r.entity)}</div><div>{r.entityLabel}</div></td>
                    <td className="text-xs">{r.field ?? ''}</td>
                    <td className="max-w-xs break-words text-xs text-slate-600">{r.oldValue ?? ''}</td>
                    <td className="max-w-xs break-words text-xs font-medium">{r.newValue ? tm(r.newValue) : ''}</td>
                    <td><Link className="btn btn-sm" href={`/audit/${r.id}`}>{t('Open')}</Link></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
      {total > PAGE && (
        <div className="mt-3 flex items-center gap-2 text-sm">
          {n > 1 && <Link className="btn btn-sm" href={`/audit?${query({ page: String(n - 1) })}`}>← {t('Newer')}</Link>}
          <span className="text-slate-500">{t('Page {n} of {m}', { n, m: Math.ceil(total / PAGE) })}</span>
          {n * PAGE < total && <Link className="btn btn-sm" href={`/audit?${query({ page: String(n + 1) })}`}>{t('Older')} →</Link>}
        </div>
      )}
    </>
  );
}
