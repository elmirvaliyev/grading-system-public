import ExcelJS from 'exceljs';
import { NextResponse, type NextRequest } from 'next/server';
import { db, num, numOrNull } from '@/server/db';
import { allowed, getScope, getSession, ORG_WIDE } from '@/server/auth';
import { CORE_POSITIONS, moduleRes } from '@/platform/permissions';
import { inScope, positionWhere } from '@/server/scope';
import { loadModel, resolveVersion } from '@/server/model-repo';
import { resolvePeriod } from '@/server/periods';
import { frozenRows, isFrozen } from '@/server/period-close';
import { loadResults } from '@/server/evaluation';
import { getBudget, getGradeStructure, getResultViews } from '@/server/views';
import { POSITION_COLUMNS } from '@/server/excel/import';
import type { BreakdownNode } from '@/engine/types';
import { audit } from '@/server/audit';

type Row = (string | number | null)[];

function addSheet(wb: ExcelJS.Workbook, name: string, header: string[], rows: Row[]) {
  const ws = wb.addWorksheet(name);
  ws.addRow(header);
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8EEF9' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  rows.forEach((r) => ws.addRow(r));
  header.forEach((h, i) => { ws.getColumn(i + 1).width = Math.min(48, Math.max(12, h.length + 4)); });
  return ws;
}

function flatten(node: BreakdownNode, path: string[] = [], out: { node: BreakdownNode; path: string[] }[] = []) {
  out.push({ node, path });
  node.children?.forEach((c) => flatten(c, [...path, node.name], out));
  return out;
}
const breakdownHeader = ['Pcode', 'Position', 'Level', 'Group path', 'Factor / indicator', 'Type', 'Value', 'Coefficient', 'Weight', 'Max points', 'Points', 'Achieved %'];
const breakdownRows = (pcode: string, title: string, b: BreakdownNode): Row[] => flatten(b).map(({ node, path }) => [
  pcode, title, path.length, path.join(' › '), node.name, node.kind === 'GROUP' ? 'Group' : 'Indicator',
  node.kind === 'INDICATOR' ? node.value ?? '' : '', node.kind === 'INDICATOR' ? node.coefficient ?? 0 : null, node.weight, node.maxPoints, node.points, node.pct,
]);

export async function GET(req: NextRequest) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  // the position master data is Core HR (B1): its export follows the positions permission; every other
  // export here is grading data and needs the grading permission
  const exportType = req.nextUrl.searchParams.get('type') ?? '';
  const mayExport = exportType === 'positions' ? await allowed(CORE_POSITIONS, 'EXPORT', 'core') : await allowed(moduleRes('grading'), 'EXPORT');
  if (!mayExport) return NextResponse.json({ error: 'No export permission' }, { status: 403 });
  // exports carry exactly what the user may see on screen: the scope is resolved here, on the server
  const scope = await getScope();
  const sp = req.nextUrl.searchParams;
  const type = sp.get('type') ?? '';
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Grading Management System';
  let filename = type;

  if (type === 'breakdown') {
    const a = await db.assessment.findUnique({ where: { id: Number(sp.get('assessment')) || 0 }, include: { result: true, position: true, modelVersion: true, period: true } });
    // a closed or archived period: the position as its snapshot holds it (never today's name or code)
    const frozen = a && isFrozen(a.period) ? await db.periodSnapshotRow.findFirst({ where: { assessmentId: a.id, snapshot: { current: true } } }) : null;
    const snapshotted = a && isFrozen(a.period) ? (await db.periodSnapshot.count({ where: { periodId: a.periodId, current: true } })) > 0 : false;
    if (!a?.result || a.period.companyId !== (user.companyId ?? 1) || (snapshotted && !frozen) || !inScope(scope, frozen ?? a.position)) return NextResponse.json({ error: 'Assessment not found' }, { status: 404 });
    const pcode = frozen?.pcode ?? a.position.pcode;
    const title = frozen?.title ?? (a.position.titleDetail || a.position.title);
    addSheet(wb, 'Summary', ['Field', 'Value'], [
      ['Pcode', pcode], ['Position', title], ['Evaluation period', a.period.name], ['Model version', a.modelVersion.name], ['Total score', num(a.result.totalScore)],
      ['Total %', num(a.result.totalPct)], ['Grade', a.result.grade], ['Salary min', numOrNull(a.result.salaryMin)], ['Salary mid', numOrNull(a.result.salaryMid)],
      ['Salary max', numOrNull(a.result.salaryMax)], ['Highest score in population', num(a.result.maxScore)],
    ]);
    addSheet(wb, 'Breakdown', breakdownHeader, breakdownRows(pcode, title, JSON.parse(a.result.breakdown)));
    filename = `breakdown-${pcode}`;
  } else {
    // the evaluation period of the page (?period=, or the period of ?v=); its methodology version
    // (the What-If answers template belongs to a version — also a draft scenario — not to a period)
    const template = type === 'answers-template';
    // a link that names a period gets that period or nothing — never the active one in its place
    const period = template ? null : await resolvePeriod({ period: sp.get('period'), v: sp.get('v') }, user.companyId ?? 1);
    const version = template ? await resolveVersion(sp.get('v')) : period?.modelVersionId ? await db.modelVersion.findUnique({ where: { id: period.modelVersionId } }) : null;
    if (!version || (!template && !period)) return NextResponse.json({ error: 'No evaluation period' }, { status: 404 });
    const pv = period ? { ...period, modelVersionId: version.id } : null!;
    filename = `${type}-v${version.versionNo}`;

    // a closed or archived period: only its snapshot (names, units, headcount and results as they were frozen)
    const frozen = pv && isFrozen(pv) ? await frozenRows(pv) : null;
    if (type === 'grading' || type === 'breakdowns') {
      const rows = frozen
        ? frozen.rows.filter((r) => r.inPopulation && inScope(scope, r)).map((r) => ({
          position: { pcode: r.pcode, title: r.ctx.title, titleDetail: r.ctx.titleDetail, unit1: { name: r.ctx.chain[0]?.name ?? '' }, unit2: { name: r.ctx.chain[1]?.name ?? '' }, unit3: { name: r.ctx.chain[2]?.name ?? '' },
            positionCategory: r.ctx.positionCategory, jobFamily: r.ctx.jobFamily, marketMin: r.marketMin, marketMax: r.marketMax, headcount: r.headcount, currentBudget: r.currentBudget },
          result: r.breakdown ? { totalScore: r.totalScore!, totalPct: r.totalPct!, grade: r.grade, salaryMin: r.salaryMin, salaryMid: r.salaryMid, salaryMax: r.salaryMax, breakdown: r.breakdown } : null,
        }))
        : (await loadResults(pv)).filter((r) => inScope(scope, r.position));
      if (type === 'breakdowns') {
        addSheet(wb, 'Breakdowns', breakdownHeader, rows.flatMap((a) => (a.result ? breakdownRows(a.position.pcode, a.position.titleDetail || a.position.title, JSON.parse(a.result.breakdown)) : [])));
      } else {
        // one column per top-level block and per sub-group of the model
        const first = rows.find((r) => r.result);
        const groups = first ? flatten(JSON.parse(first.result!.breakdown) as BreakdownNode).filter((x) => x.node.kind === 'GROUP' && x.path.length > 0) : [];
        addSheet(wb, 'Grading results',
          ['Pcode', 'Position', 'Unit 1', 'Unit 2', 'Unit 3', 'Position category', 'Job family', ...groups.map((g) => `${g.node.name} (points)`), 'Total score', 'Total %', 'Grade', 'Salary min', 'Salary mid', 'Salary max', 'Market min', 'Market max', 'Headcount', 'Current budget', 'Model version'],
          rows.map((a) => {
            const p = a.position, r = a.result;
            const nodes = r ? new Map(flatten(JSON.parse(r.breakdown) as BreakdownNode).map((x) => [x.node.code, x.node])) : new Map<string, BreakdownNode>();
            return [p.pcode, p.titleDetail || p.title, p.unit1?.name ?? '', p.unit2?.name ?? '', p.unit3?.name ?? '', p.positionCategory, p.jobFamily,
              ...groups.map((g) => nodes.get(g.node.code)?.points ?? null),
              numOrNull(r?.totalScore), numOrNull(r?.totalPct), r?.grade ?? null, numOrNull(r?.salaryMin), numOrNull(r?.salaryMid), numOrNull(r?.salaryMax),
              numOrNull(p.marketMin), numOrNull(p.marketMax), p.headcount, num(p.currentBudget), version.name];
          }));
      }
    } else if (type === 'assessments') {
      const model = frozen ? frozen.snapshot.model : await loadModel(version.id);
      const factors = model.factors.filter((f) => f.kind === 'INDICATOR' && f.sourceType === 'ANSWER');
      if (frozen) {
        const rows = frozen.rows.filter((r) => r.inPopulation && inScope(scope, r));
        addSheet(wb, 'Assessments', [...POSITION_COLUMNS.map(([, title]) => title), ...factors.map((f) => f.name)], rows.map((r) => {
          const flat: Record<string, string | number | null> = {
            pcode: r.pcode, unit1Name: r.ctx.chain[0]?.name ?? '', unit1Type: r.ctx.chain[0]?.type ?? '', unit2Name: r.ctx.chain[1]?.name ?? '', unit2Type: r.ctx.chain[1]?.type ?? '',
            unit3Name: r.ctx.chain[2]?.name ?? '', unit3Type: r.ctx.chain[2]?.type ?? '', title: r.ctx.title, titleDetail: r.ctx.titleDetail, categoryL1: r.ctx.categoryL1, categoryL2: r.ctx.categoryL2,
            positionCategory: r.ctx.positionCategory, jobFamilyGroup: r.ctx.jobFamilyGroup, jobFamily: r.ctx.jobFamily, headcount: r.headcount,
            currentBudget: num(r.currentBudget), marketMin: numOrNull(r.marketMin), marketMax: numOrNull(r.marketMax),
          };
          return [...POSITION_COLUMNS.map(([key]) => flat[key] ?? null), ...factors.map((f) => r.ctx.answers[f.code] ?? null)];
        }));
      } else {
      const rows = await db.assessment.findMany({ where: { periodId: pv.id, status: 'COMPLETED', position: { active: true, ...positionWhere(scope) } }, include: { inputs: true, position: { include: { unit1: true, unit2: true, unit3: true } } } });
      rows.sort((a, b) => (a.position.rowNo ?? 1e9) - (b.position.rowNo ?? 1e9));
      addSheet(wb, 'Assessments', [...POSITION_COLUMNS.map(([, title]) => title), ...factors.map((f) => f.name)], rows.map((a) => {
        const p = a.position;
        const flat: Record<string, string | number | null> = {
          pcode: p.pcode, unit1Name: p.unit1?.name ?? '', unit1Type: p.unit1?.type ?? '', unit2Name: p.unit2?.name ?? '', unit2Type: p.unit2?.type ?? '',
          unit3Name: p.unit3?.name ?? '', unit3Type: p.unit3?.type ?? '', title: p.title, titleDetail: p.titleDetail, categoryL1: p.categoryL1, categoryL2: p.categoryL2,
          positionCategory: p.positionCategory, jobFamilyGroup: p.jobFamilyGroup, jobFamily: p.jobFamily, headcount: p.headcount,
          currentBudget: num(p.currentBudget), marketMin: numOrNull(p.marketMin), marketMax: numOrNull(p.marketMax),
        };
        const answers = new Map(a.inputs.map((i) => [i.factorCode, i.value]));
        return [...POSITION_COLUMNS.map(([key]) => flat[key] ?? null), ...factors.map((f) => answers.get(f.code) ?? null)];
      }));
      }
    } else if (type === 'positions') {
      const rows = await db.position.findMany({ where: positionWhere(scope), include: { unit1: true, unit2: true, unit3: true }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }] });
      addSheet(wb, 'Positions', ['Pcode', 'Position', 'Position (detailed)', 'Unit 1', 'Unit 1 type', 'Unit 2', 'Unit 2 type', 'Unit 3', 'Unit 3 type', 'Category 1', 'Category 2', 'Position category', 'Job family group', 'Job family', 'Headcount', 'Current budget', 'Market min', 'Market max', 'Active'],
        rows.map((p) => [p.pcode, p.title, p.titleDetail, p.unit1?.name ?? '', p.unit1?.type ?? '', p.unit2?.name ?? '', p.unit2?.type ?? '', p.unit3?.name ?? '', p.unit3?.type ?? '', p.categoryL1, p.categoryL2, p.positionCategory, p.jobFamilyGroup, p.jobFamily, p.headcount, num(p.currentBudget), numOrNull(p.marketMin), numOrNull(p.marketMax), p.active ? 'Yes' : 'No']));
    } else if (type === 'structure') {
      const { rows, model, maxScore } = await getGradeStructure(pv, scope);
      const cols = model.formulas.map((f) => f.code);
      addSheet(wb, 'Grade & salary structure', ['Grade', ...model.formulas.map((f) => f.name), 'Positions', 'Employees'],
        [...rows].sort((a, b) => b.grade - a.grade).map((g) => [g.grade, ...cols.map((c) => g.values[c] ?? null), g.positions, g.headcount]));
      addSheet(wb, 'Basis', ['Item', 'Value'], [['Model version', version.name], ['Grade method', model.gradeMethod], ['Salary method', model.salaryMethod], ['Highest score in population', maxScore],
        ...model.parameters.map((p): Row => [p.name, p.type === 'text' ? p.value : Number(p.value)]), ...model.formulas.map((f): Row => [`Formula: ${f.name}`, f.expression])]);
    } else if (type === 'budget') {
      const { rows, total } = await getBudget(pv, scope);
      addSheet(wb, 'Budget', ['Structure', 'Positions', 'Employees', 'Current payroll', 'Grading (min)', 'Grading (mid)', 'Grading (max)', 'Growth % (min)', 'Growth % (mid)', 'Growth % (max)'],
        [...rows, total].map((r) => [r.unit, r.positions, r.headcount, r.current, r.min, r.mid, r.max, r.growthMin, r.growthMid, r.growthMax]));
    } else if (type === 'answers-template') {
      // what-if tooling: organisation-wide roles only
      if (!ORG_WIDE.includes(user.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
      // template for What-If "import values from Excel": one row per position, one column to fill in
      const model = await loadModel(version.id);
      const factor = model.factors.find((f) => f.code === sp.get('indicator') && f.kind === 'INDICATOR');
      if (!factor) return NextResponse.json({ error: 'Indicator not found' }, { status: 404 });
      const positions = await db.position.findMany({ where: { active: true }, include: { unit1: true }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }] });
      const options = factor.options.filter((o) => o.active);
      const ws = addSheet(wb, 'Values', ['Pcode', 'Position', 'Structure', 'Position category', factor.name],
        positions.map((p) => [p.pcode, p.titleDetail || p.title, p.unit1?.name ?? '', p.positionCategory, null]));
      for (let r = 2; r <= positions.length + 1; r++) {
        ws.getCell(r, 5).dataValidation = { type: 'list', allowBlank: true, formulae: [`Options!$A$2:$A$${options.length + 1}`], showErrorMessage: true, error: 'Choose one of the options of the model' };
      }
      addSheet(wb, 'Options', ['Option', 'Coefficient'], options.map((o) => [o.label, o.coefficient]));
      filename = `what-if-values-${factor.code}`;
    } else if (type === 'matrix') {
      const views = await getResultViews(pv, scope);
      const cats = [...new Set(views.map((v) => v.positionCategory))];
      const grades = [...new Set(views.map((v) => v.grade))].sort((a, b) => (b ?? -1) - (a ?? -1));
      addSheet(wb, 'Grade x category', ['Structure', 'Grade', ...cats, 'Total'], [...new Set(views.map((v) => v.unit1))].flatMap((u) => grades.map((g): Row => {
        const cell = views.filter((v) => v.unit1 === u && v.grade === g);
        return [u, g, ...cats.map((c) => cell.filter((v) => v.positionCategory === c).length), cell.length];
      }).filter((r) => r[r.length - 1] !== 0)));
    } else {
      return NextResponse.json({ error: 'Unknown export type' }, { status: 400 });
    }
  }

  const buffer = await wb.xlsx.writeBuffer();
  await audit(user, { action: 'EXPORT', entity: 'Grading export', entityLabel: filename, moduleCode: 'grading', description: `type ${type}` });
  return new NextResponse(buffer as ArrayBuffer, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename.replace(/[^\w.-]+/g, '_')}.xlsx"`,
    },
  });
}
