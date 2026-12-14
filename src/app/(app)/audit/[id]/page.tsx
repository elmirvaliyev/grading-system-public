import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { companyTimeZone } from '@/server/audit-query';
import { Badge, Card, PageHeader } from '@/components/ui';
import { fmtZoned } from '@/lib/format';
import { actionTone } from '@/lib/audit-tone';

export const dynamic = 'force-dynamic';

/** One audit entry: who, when, where from, and the values before and after side by side. */
export default async function AuditEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireUser('ADMIN');
  const { t } = await getI18n();
  const r = await db.auditLog.findFirst({ where: { id: Number((await params).id) || 0, companyId: me.companyId ?? -1 }, include: { employee: { select: { employeeNo: true, fullName: true } } } });
  if (!r) notFound();
  const tz = await companyTimeZone(me.companyId);
  const at = fmtZoned(r.createdAt, tz);
  const pretty = (v: unknown, text: string | null) => (v !== null && v !== undefined ? JSON.stringify(v, null, 2) : text ?? '—');
  const row = (label: string, value: React.ReactNode) => <div className="flex justify-between gap-3 border-b border-slate-100 py-1.5 text-sm last:border-0"><span className="text-slate-500">{t(label)}</span><span className="text-right">{value || '—'}</span></div>;
  return (
    <>
      <PageHeader title={`${t('Audit entry')} #${r.id}`} subtitle={<>{at.date} {at.time} ({tz}) · <Badge tone={actionTone(r.action)}>{t(r.action)}</Badge></>}>
        <Link href="/audit" className="btn">← {t('Audit Log')}</Link>
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={t('Who and where')}>
          {row('User', r.userName)}
          {row('Date', at.date)}{row('Time', `${at.time} (${tz})`)}
          {row('Stored as (UTC)', r.createdAt.toISOString())}
          {row('Module', r.moduleCode ? t(`module:${r.moduleCode}`) : '')}
          {row('IP address', r.ipAddress)}
          {row('Browser', <span className="text-xs">{r.userAgent}</span>)}
        </Card>
        <Card title={t('What')} className="lg:col-span-2">
          {row('Action', t(r.action))}
          {row('Item', `${t(r.entity.split(' · ')[0])} ${r.entityLabel}`)}
          {row('Record ID', r.entityId)}
          {row('Field', r.field)}
          {row('Employee', r.employee ? `${r.employee.employeeNo} · ${r.employee.fullName}` : '')}
          {row('Model version', r.modelVersionName)}
          {row('Description', r.description)}
        </Card>
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2" data-audit-diff>
        <Card title={t('Before')}><pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-3 text-xs">{pretty(r.oldValueJson, r.oldValue)}</pre></Card>
        <Card title={t('After')}><pre className="max-h-[32rem] overflow-auto whitespace-pre-wrap break-words rounded bg-slate-50 p-3 text-xs">{pretty(r.newValueJson, r.newValue)}</pre></Card>
      </div>
    </>
  );
}
