import { NextResponse } from 'next/server';
import ExcelJS from 'exceljs';
import { db } from '@/server/db';
import { allowed, getSession } from '@/server/auth';
import { moduleRes } from '@/platform/permissions';
import { getI18n } from '@/i18n/server';
import { buildPlan, errorCode, importRes, isImportType, viewRun, type Issue } from '@/server/import/engine';

export const dynamic = 'force-dynamic';

/** Validation report of one import: row, field, source value, error code, reason. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession();
  const row = await db.importRun.findUnique({ where: { id: Number((await params).id) } });
  if (!user || !row || !isImportType(row.type) || !['ADMIN', 'HR'].includes(user.role) || (row.userId !== user.id && user.role !== 'ADMIN')) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  if (!(await allowed(moduleRes('import'), 'VIEW')) || !(await allowed(importRes(row.type), 'VIEW', 'import'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const { t, tm } = await getI18n();
  const run = viewRun(row);
  const issues: Issue[] = run.status === 'PREVIEW' && run.sheet
    ? (await buildPlan({ type: run.type, mode: run.mode, allowScored: run.allowScored, mapping: run.mapping, sheet: run.sheet, companyId: user.companyId ?? 1 })).issues
    : JSON.parse(row.report);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(t('Errors'));
  ws.columns = [{ width: 8 }, { width: 34 }, { width: 34 }, { width: 12 }, { width: 22 }, { width: 70 }];
  ws.addRow([t('Row'), t('Field'), t('Source value'), t('Level'), t('Code'), t('Reason')]).font = { bold: true };
  for (const i of issues) ws.addRow([i.row, t(i.field), i.value || t('empty'), t(i.level === 'error' ? 'Error' : 'Warning'), i.code ?? errorCode(i.reason, i.level), tm(i.reason)]);
  return new NextResponse(new Uint8Array(await wb.xlsx.writeBuffer()), { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="import-${row.id}-report.xlsx"`,
  } });
}
