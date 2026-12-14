import ExcelJS from 'exceljs';
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { allowed, getSession } from '@/server/auth';
import { CORE_POSITIONS, CORE_STRUCTURE } from '@/platform/permissions';
import { audit } from '@/server/audit';
import { getI18n } from '@/i18n/server';
import { exportRows } from '@/core/structure-draft-codes';
import { draftRevision } from '@/core/structure-drafts';

export const dynamic = 'force-dynamic';

/**
 * The positions of a structure DRAFT for matching employees (docs/11 step C). Only positions with an issued code
 * that still fits their path are on the first sheet — one row per position (not per headcount); the others are
 * listed apart without a code. Every code and key is a text cell (leading zeros and the 13 characters stay).
 * Administrator with the EXPORT right on core:positions. No contact or personal data beyond the curation head's name.
 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSession();
  if (!user || user.role !== 'ADMIN' || !(await allowed(CORE_POSITIONS, 'EXPORT', 'core')) || !(await allowed(CORE_STRUCTURE, 'VIEW', 'core'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const companyId = user.companyId ?? 1;
  const versionId = Number((await params).id) || 0;
  let data: Awaited<ReturnType<typeof exportRows>>;
  try { data = await exportRows(companyId, versionId); } catch { return NextResponse.json({ error: 'Not found' }, { status: 404 }); }
  if (data.version.status !== 'DRAFT') return NextResponse.json({ error: 'Only a draft is exported here' }, { status: 409 });
  const { t, tm } = await getI18n();
  const revision = draftRevision(data.version);
  const exportId = `SV${data.version.id}-${createHash('sha1').update(revision).digest('hex').slice(0, 6)}-${data.stamp}`;

  const wb = new ExcelJS.Workbook();
  const head = [t('Structure version ID'), t('Structure version'), t('Export ID'), t('Position ID'), t('Position version row ID'), t('External key'), t('New PCODE'), t('Previous PCODE'), t('Position'), t('Structure path'), t('Curation head'), t('KK'), t('Headcount')];
  const sheet = (name: string, rows: (string | number | null)[][], textCols: number[]) => {
    const ws = wb.addWorksheet(name);
    ws.columns = head.map((h, i) => ({ width: [10, 28, 26, 10, 12, 16, 16, 16, 36, 60, 28, 6, 10][i] ?? 16, style: textCols.includes(i) ? { numFmt: '@' } : {} }));
    ws.addRow(head).font = { bold: true };
    for (const r of rows) {
      const row = ws.addRow(r);
      // codes, keys and ids as text: never a number that loses its zeros
      textCols.forEach((c) => { const cell = row.getCell(c + 1); if (cell.value !== null && cell.value !== undefined) { cell.value = String(cell.value); cell.numFmt = '@'; } });
    }
    ws.views = [{ state: 'frozen', ySplit: 1 }];
    return ws;
  };
  const line = (x: (typeof data.valid)[number], code: boolean) => [
    data.version.id, data.version.name, exportId, x.row.positionId, x.row.id, x.row.externalRef, code ? x.row.pcode : null, x.line.previous ?? (x.row.positionId !== null && !code ? x.row.pcode : null),
    x.row.title, x.path, x.line.head, x.line.kk, x.row.headcount,
  ];
  // the stable id stays empty for a position new in the draft: the version row id tells it apart
  sheet(t('Positions'), data.valid.map((x) => line(x, true)), [2, 5, 6, 7, 11]);
  const pending = sheet(t('Not ready'), data.notReady.map((x) => [...line(x, false), tm(x.line.reason ?? (x.line.state === 'TO_ISSUE' ? 'The code is not issued yet.' : ''))]), [2, 5, 6, 7, 11]);
  pending.getRow(1).getCell(head.length + 1).value = t('Reason');
  const info = wb.addWorksheet(t('About'));
  info.columns = [{ width: 30 }, { width: 90 }];
  for (const [k, v] of [
    [t('Status'), t('DRAFT — not in force. These codes are not for any current assignment until the structure version is activated.')],
    [t('Structure version'), `${data.version.id} · ${data.version.name}`], [t('Draft revision'), revision], [t('Export ID'), exportId], [t('Code stamp'), data.stamp],
    [t('Effective date'), data.version.effectiveFrom ? data.version.effectiveFrom.toISOString().slice(0, 10) : t('not set')],
    [t('Exported at'), new Date().toISOString().slice(0, 19).replace('T', ' ')],
    [t('Positions with a fixed code'), String(data.valid.length)], [t('Positions not ready'), String(data.notReady.length)],
    [t('Use'), t('An employee change file refers to a position by its New PCODE and the position version row ID; both are checked against the draft when the file is imported.')],
  ]) info.addRow([k, v]).getCell(2).numFmt = '@';
  info.getColumn(1).font = { bold: true };
  await audit(user, { action: 'DRAFT_EXPORT', entity: 'Structure draft', entityId: String(data.version.id), entityLabel: exportId, moduleCode: 'core', companyId, newValueJson: { exportId, stamp: data.stamp, revision, positions: data.valid.length, notReady: data.notReady.length } });
  return new NextResponse(new Uint8Array(await wb.xlsx.writeBuffer()), { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="structure-draft-${data.version.id}-positions.xlsx"`,
  } });
}
