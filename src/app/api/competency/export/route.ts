import ExcelJS from 'exceljs';
import { NextResponse } from 'next/server';
import { db } from '@/server/db';
import { allowed, getScope, getSession } from '@/server/auth';
import { COMPETENCY_PARTICIPANTS } from '@/platform/permissions';
import { audit } from '@/server/audit';
import { getI18n } from '@/i18n/server';
import { archivedPeriod, archiveRowsWhere } from '@/core/competency-archive';
import { comparison } from '@/core/competency-compare';
import { levelsOf } from '@/core/competency-assessments';
import { CHANGE_TEXT, NOT_COMPARABLE_TEXT } from '@/lib/competency-texts';
import { CoreError } from '@/core/lookups';

export const dynamic = 'force-dynamic';
const MAX_ROWS = 20000;
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '');
const stamp = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 19).replace('T', ' ') : '');

/**
 * Excel export of the competency archive (G3.3, docs/12 §7.6): ?type=results|details&period=…(&q&status) — the results
 * or the competency lines of one closed/archived period — or ?type=compare&p=…&p=…(&q) — the comparison. The same
 * filter, company and structure scope as the screen; the right is competency:participants VIEW (who sees results on
 * the screen) — a general export right opens nothing here, and an employee has no export: their own results are on
 * "My results". PCODE and TabelNo are text cells.
 */
export async function GET(req: Request) {
  const user = await getSession();
  if (!user || !['ADMIN', 'HR'].includes(user.role) || !(await allowed(COMPETENCY_PARTICIPANTS, 'VIEW', 'competency'))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  const companyId = user.companyId ?? 1;
  const scope = await getScope();
  const url = new URL(req.url);
  const type = url.searchParams.get('type') ?? '';
  const q = (url.searchParams.get('q') ?? '').slice(0, 100), status = url.searchParams.get('status') ?? '';
  const { t, locale } = await getI18n();
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);

  const wb = new ExcelJS.Workbook();
  const sheet = (title: string, head: string[], widths: number[], textCols: number[], rows: (string | number | null)[][]) => {
    const ws = wb.addWorksheet(title);
    ws.columns = head.map((_, i) => ({ width: widths[i] ?? 16, style: textCols.includes(i) ? { numFmt: '@' } : {} }));
    ws.addRow(head).font = { bold: true };
    for (const r of rows) {
      const row = ws.addRow(r);
      // codes as text: a TabelNo or PCODE never becomes a number that loses its zeros
      textCols.forEach((c) => { const cell = row.getCell(c + 1); if (cell.value !== null && cell.value !== undefined && cell.value !== '') { cell.value = String(cell.value); cell.numFmt = '@'; } });
    }
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  };
  const about = (rows: [string, string][]) => {
    const ws = wb.addWorksheet(t('About'));
    ws.columns = [{ width: 28 }, { width: 110 }];
    for (const [k, v] of [...rows,
      [t('Source'), t('Position, PCODE and structure path are as recorded when each assessment was created — not the approved structure of the reference date. The rater was proposed from the position’s current reports-to link at that time (that link keeps no history). Today’s names, codes, structure and profiles do not change the archive.')],
      [t('Scope'), t('The results you may see on the screen: your company and structure scope, with the screen’s filter.')],
      [t('Exported at'), stamp(new Date())]] as [string, string][]) ws.addRow([k, v]).getCell(2).numFmt = '@';
    ws.getColumn(1).font = { bold: true };
  };
  const statusText: Record<string, string> = { DRAFT: 'Draft', SUBMITTED: 'Submitted', RETURNED: 'Returned for correction', COMPLETED: 'Review complete', PUBLISHED: 'Published', CANCELLED: 'Cancelled' };
  const file = (fname: string) => async () => new NextResponse(new Uint8Array(await wb.xlsx.writeBuffer()), { headers: {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${fname}"`,
  } });

  try {
    if (type === 'results' || type === 'details') {
      const p = await archivedPeriod(db, companyId, Number(url.searchParams.get('period')) || 0);
      if (!p) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      const where = archiveRowsWhere(companyId, scope, p.id, { q, status });
      const rows = await db.competencyAssessment.findMany({ where, orderBy: [{ employeeName: 'asc' }, { id: 'asc' }], take: MAX_ROWS,
        include: { profile: { select: { no: true } }, raters: { where: { endedAt: null }, select: { userName: true } }, items: { where: { supersededAt: null }, orderBy: { sortOrder: 'asc' }, include: { answers: { where: { current: true } } } } } });
      const s = p.summary;
      const scale = (id: number) => { const x = s.scales.find((v) => v.versionId === id); return x ? `${x.code} v${x.versionNo} · ${name(x)}` : `#${id}`; };
      about([[t('Period'), `${p.name} · ${day(p.startDate)} — ${day(p.endDate)} · ${t('Reference date')} ${day(p.referenceDate)}`], [t('Status'), t(p.status === 'CLOSED' ? 'Closed' : 'Archived')],
        [t('Model (as at closing)'), `${s.model.code} v${s.model.versionNo} · ${name(s.model)} · ${s.model.weighted ? t('weighted') : t('equal weights')}`], [t('Closed'), `${stamp(p.closedAt)} · ${p.closedBy ?? ''}`],
        [t('Display'), t('Scores shown with {n} decimals, half away from zero', { n: s.display.decimals })], [t('Filter'), [q && `${t('Search')}: ${q}`, status && `${t('Status')}: ${t(statusText[status] ?? status)}`].filter(Boolean).join(' · ') || t('All')]]);
      if (type === 'results') {
        sheet(t('Results'), [t('TabelNo'), t('Employee'), t('Assignment'), 'PCODE', t('Position (as recorded)'), t('Structure (as recorded)'), t('Reference date'), t('Profile'), t('Scale'), t('Weighting'), t('Rater'), t('Status'), t('Final score'), t('Exact weighted sum'), t('Exact weight sum'), t('Published')],
          [12, 30, 14, 16, 36, 60, 12, 9, 26, 12, 24, 18, 10, 14, 14, 20], [0, 3],
          rows.map((a) => [a.employeeNo, a.employeeName, a.isPrimary ? t('Primary') : t('Additional'), a.pcode, a.positionTitle, a.structurePath, day(a.referenceDate), `v${a.profile.no}`, scale(a.scaleVersionId), a.weighted ? t('weighted') : t('equal weights'),
            a.raters[0]?.userName ?? '', t(statusText[a.status] ?? a.status), a.finalScore, a.weightedSum, a.weightSum, stamp(a.publishedAt)]));
      } else {
        const lines = rows.flatMap((a) => { const levels = new Map(levelsOf(a).map((l) => [l.id, l])); return a.items.map((i) => {
          const ans = i.answers[0], l = ans ? levels.get(ans.levelId) : null;
          return [a.employeeNo, a.employeeName, a.pcode, a.positionTitle, t(statusText[a.status] ?? a.status), i.code, name(i), i.requiredScore, locale === 'az' ? i.requiredNameAz : i.requiredNameEn, i.weight, ans?.score ?? null, l ? name(l) : '', ans?.comment ?? '', ans?.authorName ?? ''];
        }); });
        sheet(t('Competency details'), [t('TabelNo'), t('Employee'), 'PCODE', t('Position (as recorded)'), t('Status'), t('Code'), t('Competency'), t('Required score'), t('Required level'), t('Weight'), t('Answer'), t('Level'), t('Comment'), t('Author')],
          [12, 30, 16, 36, 18, 12, 36, 10, 22, 8, 8, 22, 40, 24], [0, 2, 5], lines);
      }
      await audit(user, { action: 'EXPORT', entity: 'Competency archive', entityId: String(p.id), entityLabel: p.name, moduleCode: 'competency', companyId, newValueJson: { type, rows: rows.length, q, status } });
      return file(`competency-${type}-${p.id}.xlsx`)();
    }
    if (type === 'compare') {
      const ids = url.searchParams.getAll('p').map(Number);
      const c = await comparison(db, companyId, scope, { periodIds: ids, q }, 1, MAX_ROWS);
      const pname = (id: number) => c.periods.find((p) => p.id === id)?.name ?? String(id);
      about([[t('Periods'), c.periods.map((p) => `${p.name} (${day(p.startDate)} — ${day(p.endDate)})`).join('; ')],
        [t('Rule'), t('A difference of final scores is shown only when both results rest on the same scale version, weighting, competencies and weights (the same model version alone is not enough); a level difference only on the same scale version. Otherwise the reason is shown instead. Results are completed or published results; no percentages or result groups are derived.')],
        [t('Filter'), q ? `${t('Search')}: ${q}` : t('All')]]);
      const steps = c.periods.slice(1).map((p, i) => [c.periods[i].id, p.id]);
      sheet(t('Comparison'), [t('TabelNo'), t('Employee'), 'PCODE', t('Position (as recorded)'), t('Assignment'), t('Position changed'), ...c.periods.map((p) => p.name), ...steps.map(([a, b]) => `${pname(a)} → ${pname(b)}`), t('Changed')],
        [12, 30, 16, 36, 12, 40, ...c.periods.map(() => 14), ...steps.map(() => 30), 50], [0, 2],
        c.rows.map((r) => {
          const stepText = steps.map(([a, b]) => { const s = r.steps.find((x) => x.fromPeriodId === a && x.toPeriodId === b); return s ? (s.scoreDelta ?? `${t('not comparable')} (${s.notComparable.map((x) => t(NOT_COMPARABLE_TEXT[x])).join(', ')})`) : ''; });
          return [r.employeeNo, r.employeeName, r.pcode, r.positionTitle, r.isPrimary ? t('Primary') : t('Additional'), [r.positionChanged.map((o) => `${o.pcode} ${o.positionTitle}`).join(', '), r.ambiguous.length ? `${t('Not matched')}: ${r.ambiguous.map((x) => `${pname(x.periodId)} (${x.count})`).join(', ')}` : ''].filter(Boolean).join(' · '),
            ...r.cells.map((x) => x?.finalScore ?? null), ...stepText, [...new Set(r.steps.flatMap((s) => s.changes))].map((x) => t(CHANGE_TEXT[x])).join(', ')];
        }));
      sheet(t('Competencies'), [t('TabelNo'), t('Employee'), 'PCODE', t('From'), t('To'), t('Code'), t('Required (from → to)'), t('Actual from'), t('Actual to'), t('Difference'), t('Added'), t('Removed')],
        [12, 30, 16, 22, 22, 12, 18, 10, 10, 22, 30, 30], [0, 2, 5],
        c.rows.flatMap((r) => r.steps.flatMap((s) => [
          ...s.competencies.map((x) => [r.employeeNo, r.employeeName, r.pcode, pname(s.fromPeriodId), pname(s.toPeriodId), x.code, `${x.requiredFrom} → ${x.requiredTo}`, x.scoreFrom, x.scoreTo, x.levelDelta ?? (x.reason === 'SCALE_VERSION' ? t('different scale versions') : t('no answer')), '', '']),
          ...(s.added.length || s.removed.length ? [[r.employeeNo, r.employeeName, r.pcode, pname(s.fromPeriodId), pname(s.toPeriodId), '', '', null, null, '', s.added.join(', '), s.removed.join(', ')]] : []),
        ])));
      await audit(user, { action: 'EXPORT', entity: 'Competency comparison', entityLabel: c.periods.map((p) => p.name).join(' / '), moduleCode: 'competency', companyId, newValueJson: { periods: c.periods.map((p) => p.id), rows: c.rows.length, q } });
      return file('competency-comparison.xlsx')();
    }
    return NextResponse.json({ error: 'Unknown export' }, { status: 400 });
  } catch (e) {
    if (e instanceof CoreError) return NextResponse.json({ error: e.message }, { status: 400 });
    throw e;
  }
}
