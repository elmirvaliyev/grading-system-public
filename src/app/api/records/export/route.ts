import ExcelJS from 'exceljs';
import { NextResponse, type NextRequest } from 'next/server';
import { allowed, getScope, getSession } from '@/server/auth';
import { getLocale } from '@/i18n/server';
import { allOptions, listRecords, loadEntity } from '@/platform/entities';
import { entityRes } from '@/platform/permissions';
import { display } from '@/platform/render';
import { audit } from '@/server/audit';

/** Excel export of a configurable entity: needs the EXPORT permission and contains only records inside the user's scope. */
export async function GET(req: NextRequest) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const entity = await loadEntity(req.nextUrl.searchParams.get('entity') ?? '');
  if (!entity || !entity.active) return NextResponse.json({ error: 'Entity not found' }, { status: 404 });
  if (!(await allowed(entityRes(entity.code), 'EXPORT', entity.module?.code))) return NextResponse.json({ error: 'No export permission' }, { status: 403 });
  const [scope, locale] = await Promise.all([getScope(), getLocale()]);
  const [records, options] = await Promise.all([listRecords(entity, scope), allOptions(entity, scope, locale)]);
  const fields = entity.fields.filter((f) => f.visible && f.type !== 'attachment');
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet((locale === 'az' ? entity.nameAz : entity.nameEn).slice(0, 30));
  ws.addRow(['#', ...fields.map((f) => (locale === 'az' ? f.labelAz : f.labelEn)), ...(entity.workflow ? ['Status'] : [])]);
  ws.getRow(1).font = { bold: true };
  for (const r of records) {
    ws.addRow([r.id, ...fields.map((f) => { const v = r.data[f.code]; return typeof v === 'number' ? v : display(f, v, options, 'Yes', 'No'); }), ...(entity.workflow ? [r.status ?? ''] : [])]);
  }
  const buffer = await wb.xlsx.writeBuffer();
  await audit(user, { action: 'EXPORT', entity: `Record · ${entity.code}`, entityLabel: `${entity.code}.xlsx`, moduleCode: 'admin' });
  return new NextResponse(buffer as ArrayBuffer, {
    headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${entity.code}.xlsx"` },
  });
}
