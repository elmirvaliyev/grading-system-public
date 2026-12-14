import ExcelJS from 'exceljs';
import { NextResponse } from 'next/server';
import { allowed, getScope, getSession } from '@/server/auth';
import { CORE_POSITIONS, CORE_STRUCTURE, moduleRes } from '@/platform/permissions';
import { audit } from '@/server/audit';
import { getI18n } from '@/i18n/server';
import { archiveExport } from '@/core/structure-archive';

export const dynamic = 'force-dynamic';
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '');

/**
 * Excel export of an ARCHIVED structure version (docs/11 step F), built from its frozen rows only: an "About" sheet,
 * the units, the positions (one row per position, the headcount in its own column) and — only with the employee
 * export right — the frozen assignments. Codes are text cells (leading zeros stay). The user's current scope applies
 * to the archived tree, as on the screen. Structure VIEW + positions EXPORT; the employee sheet also core EXPORT.
 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession();
  if (!user || user.role === 'PLATFORM' || !(await allowed(CORE_STRUCTURE, 'VIEW', 'core')) || !(await allowed(CORE_POSITIONS, 'EXPORT', 'core'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const companyId = user.companyId ?? 1;
  const people = (await allowed(moduleRes('core'), 'VIEW')) && (await allowed(moduleRes('core'), 'EXPORT'));
  const data = await archiveExport(companyId, Number((await params).id) || 0, { scope: await getScope(), employees: people });
  if (!data) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const { t, locale } = await getI18n();
  const v = data.version;
  const label = (x: { az: string; en: string } | null) => (x ? (locale === 'en' ? x.en : x.az) : '');

  const wb = new ExcelJS.Workbook();
  const sheet = (name: string, head: string[], widths: number[], textCols: number[], rows: (string | number | null)[][]) => {
    const ws = wb.addWorksheet(name);
    ws.columns = head.map((_, i) => ({ width: widths[i] ?? 16, style: textCols.includes(i) ? { numFmt: '@' } : {} }));
    ws.addRow(head).font = { bold: true };
    for (const r of rows) {
      const row = ws.addRow(r);
      // codes and keys as text: never a number that loses its zeros
      textCols.forEach((c) => { const cell = row.getCell(c + 1); if (cell.value !== null && cell.value !== undefined && cell.value !== '') { cell.value = String(cell.value); cell.numFmt = '@'; } });
    }
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    return ws;
  };
  const info = wb.addWorksheet(t('About'));
  info.columns = [{ width: 30 }, { width: 100 }];
  for (const [k, val] of [
    [t('Status'), t('ARCHIVED — a replaced structure version, read only.')],
    [t('Structure version'), `${v.id} · ${v.no} · ${v.name}`],
    [t('In force from'), day(v.effectiveFrom) || t('not known')], [t('In force to'), day(v.effectiveTo)],
    [t('Archived'), v.archivedAt ? v.archivedAt.toISOString().slice(0, 19).replace('T', ' ') : ''],
    [t('Source'), t('The frozen rows of the version: units, positions, codes, curation and KK as on its last day; assignments as recorded when it was replaced. Not today\'s structure.')],
    [t('Limits'), v.frozenDetail ? t('Changes made while the version was in force are not versions of their own; they are in the audit log.') : t('Frozen before curation, lookup names and assignments were kept with the version: they are not in this file.')],
    [t('Scope'), t('The units and positions you may see today, applied to the archived tree.')],
    [t('Employee assignments'), data.assignments ? t('included') : t('not included (no employee export right, or not kept)')],
    [t('Exported at'), new Date().toISOString().slice(0, 19).replace('T', ' ')],
  ]) info.addRow([k, val]).getCell(2).numFmt = '@';
  info.getColumn(1).font = { bold: true };

  sheet(t('Units'), [t('Unit ID'), t('Version row ID'), t('Code'), t('Unit'), t('Structure path'), t('Type'), t('Level'), t('Coding level'), t('Structure code'), 'KK', t('Curation head'), t('Positions'), t('Headcount'), t('Status')],
    [10, 12, 12, 36, 70, 18, 8, 16, 10, 6, 28, 10, 10, 10], [2, 8, 9],
    data.units.map((u) => [u.orgUnitId, u.rowId, u.code, u.name, u.path.join(' › '), label(u.typeName) || u.type, u.level, label(u.segment), u.segmentCode, u.kk, people ? u.head : null, u.positions, u.headcount, u.active ? t('Active') : t('Inactive')]));
  const unitPath = (rowId: number | null) => (rowId !== null ? data.byRow.get(rowId)?.path.join(' › ') ?? '' : '');
  sheet(t('Positions'), [t('Position ID'), t('Version row ID'), 'PCODE', t('Position'), t('Structure path'), t('Headcount'), t('Approved headcount'), t('Reports to (PCODE)'), t('Job family'), t('Position category'), t('Status')],
    [10, 12, 16, 40, 70, 10, 12, 16, 22, 22, 10], [2, 7],
    data.positions.map((p) => [p.positionId, p.id, p.pcode, p.titleDetail || p.title, unitPath(p.unitRowId), p.headcount, p.approvedHeadcount, p.reportsTo?.pcode ?? null, p.jobFamily, p.positionCategory, p.active ? t('Active') : t('Inactive')]));
  if (data.assignments) {
    const to = day(v.effectiveTo);
    // both units: the one the assignment recorded, and the position's unit on the last day (the screen places by it)
    sheet(t('Assignments'), [t('TabelNo'), t('Employee'), 'PCODE', t('Position'), t('Unit (in the assignment)'), t('Unit of the position (last day)'), t('Primary'), t('Start'), t('End (in this version)'), t('Assignment ID')],
      [14, 30, 16, 40, 36, 36, 8, 12, 22, 12], [0, 2],
      data.assignments.map((a) => [a.employee.employeeNo, a.employee.fullName, a.positionRow?.pcode ?? null, a.positionRow ? a.positionRow.titleDetail || a.positionRow.title : '', a.unitRow?.name ?? '', a.positionRow?.unitRowId != null ? data.byRow.get(a.positionRow.unitRowId)?.name ?? '' : '',
        a.isPrimary ? t('Yes') : t('No'), day(a.startDate), a.endDate && day(a.endDate) < to ? day(a.endDate) : `${to} (${t('last day of the version')})`, a.assignmentId]));
  }
  await audit(user, { action: 'EXPORT', entity: 'Structure archive', entityId: String(v.id), entityLabel: v.name, moduleCode: 'core', companyId, newValueJson: { units: data.units.length, positions: data.positions.length, assignments: data.assignments?.length ?? null } });
  return new NextResponse(new Uint8Array(await wb.xlsx.writeBuffer()), { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="structure-archive-${v.id}.xlsx"`,
  } });
}
