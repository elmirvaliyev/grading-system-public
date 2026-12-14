import Link from 'next/link';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { IMPORT_TYPES, TYPE_LABELS } from '@/server/import/engine';
import { Card, Empty, PageHeader } from '@/components/ui';
import { ImportStatus } from '@/components/import-status';

export const dynamic = 'force-dynamic';

/** Every import with its result. HR users see their own imports, administrators see all. */
export default async function ImportHistoryPage() {
  const user = await requireUser('ADMIN', 'HR');
  const { t } = await getI18n();
  const runs = await db.importRun.findMany({ where: { type: { in: [...IMPORT_TYPES] }, ...(user.role === 'ADMIN' ? {} : { userId: user.id }) }, orderBy: { id: 'desc' }, take: 200 });
  return (
    <>
      <PageHeader title={t('Import history')} subtitle={t('Who imported what, when, and with what result')}>
        <Link href="/import" className="btn">← {t('Data import')}</Link>
      </PageHeader>
      <Card pad={false}>
        {runs.length === 0 ? <Empty>{t('No imports yet.')}</Empty> : (
          <table className="tbl" data-import-history-table>
            <thead><tr>
              <th>#</th><th>{t('Date')}</th><th>{t('User')}</th><th>{t('File')}</th><th>{t('Import type')}</th><th>{t('Status')}</th>
              <th className="text-right">{t('Rows read')}</th><th className="text-right">{t('Created')}</th><th className="text-right">{t('Updated')}</th><th className="text-right">{t('Skipped')}</th><th className="text-right">{t('Failed')}</th><th>{t('Actions')}</th>
            </tr></thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className="tabular-nums">{r.id}</td>
                  <td className="whitespace-nowrap text-xs text-slate-600">{r.createdAt.toISOString().slice(0, 16).replace('T', ' ')}</td>
                  <td>{r.userName}</td><td>{r.fileName}</td><td>{t(TYPE_LABELS[r.type as keyof typeof TYPE_LABELS]?.[0] ?? r.type)}</td><td><ImportStatus status={r.status} /></td>
                  <td className="text-right tabular-nums">{r.rowsRead}</td><td className="text-right tabular-nums">{r.rowsCreated}</td><td className="text-right tabular-nums">{r.rowsUpdated}</td>
                  <td className="text-right tabular-nums">{r.rowsSkipped}</td><td className={`text-right tabular-nums ${r.rowsFailed ? 'font-medium text-red-700' : ''}`}>{r.rowsFailed}</td>
                  <td className="whitespace-nowrap">
                    <Link className="btn btn-sm" href={`/import/${r.id}`}>{t('Open')}</Link>{' '}
                    {r.status === 'COMPLETED' && r.report !== '[]' && <a className="btn btn-sm" href={`/api/import/${r.id}/report`}>{t('Error report')}</a>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
