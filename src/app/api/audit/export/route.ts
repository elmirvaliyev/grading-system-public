import ExcelJS from 'exceljs';
import { NextResponse, type NextRequest } from 'next/server';
import { db } from '@/server/db';
import { getSession } from '@/server/auth';
import { audit } from '@/server/audit';
import { auditWhere, companyTimeZone, readFilters } from '@/server/audit-query';
import { getI18n } from '@/i18n/server';
import { fmtZoned } from '@/lib/format';

export const dynamic = 'force-dynamic';
const MAX_ROWS = 50000;

/** Filtered Audit Log as Excel (Company Administrator). The export itself is audited. */
export async function GET(req: NextRequest) {
  const user = await getSession();
  if (!user || user.role !== 'ADMIN') return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const { t } = await getI18n();
  const f = readFilters(Object.fromEntries(req.nextUrl.searchParams));
  const tz = await companyTimeZone(user.companyId);
  const rows = await db.auditLog.findMany({ where: await auditWhere(user.companyId, f, tz), orderBy: { id: 'desc' }, take: MAX_ROWS });
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(t('Audit Log'));
  ws.addRow(['ID', t('Date'), t('Time'), `UTC`, t('User'), t('Module'), t('Action'), t('Item'), t('Key'), t('Record ID'), t('Field'), t('Old value'), t('New value'), t('Description'), t('Model version'), t('IP address')]).font = { bold: true };
  for (const r of rows) {
    const at = fmtZoned(r.createdAt, tz);
    ws.addRow([r.id, at.date, at.time, r.createdAt.toISOString(), r.userName, r.moduleCode ?? '', r.action, r.entity, r.entityLabel, r.entityId ?? '', r.field ?? '', r.oldValue ?? '', r.newValue ?? '', r.description ?? '', r.modelVersionName ?? '', r.ipAddress ?? '']);
  }
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.columns.forEach((c, i) => { c.width = [8, 12, 10, 26, 22, 10, 22, 22, 22, 10, 18, 30, 30, 30, 22, 16][i] ?? 16; });
  await audit(user, { action: 'EXPORT', entity: 'AuditLog', entityLabel: `${rows.length} entries`, moduleCode: 'admin', description: `filters: ${JSON.stringify(f)}`, newValueJson: { filters: f, rows: rows.length, timeZone: tz } });
  return new NextResponse(new Uint8Array(await wb.xlsx.writeBuffer()), { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.xlsx"`,
  } });
}
