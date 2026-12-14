// EXCEL = SYSTEM
// Reads the original workbook, runs the engine on the same inputs with the model imported from
// the workbook, and compares every intermediate and final value with Excel's own cached results.

import { describe, expect, it, beforeAll } from 'vitest';
import { legacyWorkbookPath } from '@/server/excel/workbook-path';
import fs from 'node:fs';
import { readLegacyWorkbook, toPositionInput, FACTOR_MAP, type LegacyWorkbook } from '@/server/excel/legacy-workbook';
import { budgetByUnit, evaluatePopulation } from '@/engine/engine';
import type { BreakdownNode, PopulationResult, PositionInput } from '@/engine/types';

const WORKBOOK = legacyWorkbookPath();

let wb: LegacyWorkbook;
let inputs: PositionInput[];
let out: PopulationResult;

const flatten = (n: BreakdownNode, acc = new Map<string, BreakdownNode>()) => {
  acc.set(n.code, n);
  n.children?.forEach((c) => flatten(c, acc));
  return acc;
};

/** Values must be identical doubles; `exact` counts how many are, `worst` the largest gap. */
const stats = { compared: 0, exact: 0, worst: 0, worstAt: '' };
function same(actual: number | null | undefined, expected: number, where: string) {
  stats.compared++;
  if (actual === expected) { stats.exact++; return; }
  const diff = Math.abs((actual ?? NaN) - expected);
  if (!(diff <= stats.worst)) { stats.worst = diff; stats.worstAt = where; }
  expect(actual, where).toBe(expected);
}

beforeAll(async () => {
  expect(fs.existsSync(WORKBOOK), `workbook not found at ${WORKBOOK}`).toBe(true);
  wb = await readLegacyWorkbook(WORKBOOK);
  inputs = wb.positions.map(toPositionInput);
  out = evaluatePopulation(wb.model, inputs);
});

describe('Excel parity', () => {
  it('reads all 290 positions and compiles the model without errors', () => {
    expect(wb.positions.length).toBe(290);
    expect(out.errors).toEqual([]);
  });

  it('group point totals equal the Indicators sheet (named *_point ranges)', () => {
    const nodes = flatten(out.results[0].breakdown);
    for (const [code, expected] of Object.entries(wb.expected.groupPoints)) same(nodes.get(code)!.maxPoints, expected, `points of ${code}`);
  });

  it('every coefficient, group %, group points, total, grade and salary range equals Excel', () => {
    for (const r of out.results) {
      const e = wb.expected.rows.get(r.key)!;
      const nodes = flatten(r.breakdown);
      for (const m of FACTOR_MAP) {
        const node = nodes.get(m.code)!;
        if (m.indicator) same(node.coefficient, e.coefficients[m.code], `${r.key} coefficient ${m.code}`);
        if (m.pctCol) same(node.pct, e.pct[m.code], `${r.key} % ${m.code} (${m.pctCol})`);
        if (m.pointsCol) same(node.points, e.points[m.code], `${r.key} points ${m.code} (${m.pointsCol})`);
      }
      same(r.total, e.total, `${r.key} total (CI)`);
      same(r.pct, e.totalPct, `${r.key} total % (CJ)`);
      expect(r.grade, `${r.key} grade (CK)`).toBe(e.grade);
      same(r.salaryMin, e.salaryMin, `${r.key} salary min (CL)`);
      same(r.salaryMid, e.salaryMid, `${r.key} salary mid (CM)`);
      same(r.salaryMax, e.salaryMax, `${r.key} salary max (CN)`);
    }
  });

  it('grade and salary structure equals ToRate!D:M for every grade', () => {
    expect(out.gradeTable.length).toBe(wb.expected.gradeTable.length);
    for (const e of wb.expected.gradeTable) {
      const row = out.gradeTable.find((g) => g.grade === e.grade)!;
      for (const [code, v] of Object.entries(e.values)) same(row.values[code], v, `grade ${e.grade} ${code}`);
    }
  });

  it('grade × position category distribution equals ToRate!O:AM', () => {
    const split = wb.expected.splitUnit;
    expect(split).not.toBe('');
    const count = new Map<string, number>();
    out.results.forEach((r, i) => {
      const p = wb.positions[i];
      const k = `${p.unit1Name === split ? 'split' : 'other'}|${r.grade}|${p.positionCategory}`;
      count.set(k, (count.get(k) ?? 0) + 1);
    });
    for (const d of wb.expected.distribution) expect(count.get(`${d.site}|${d.grade}|${d.category}`) ?? 0, `${d.site} grade ${d.grade} ${d.category}`).toBe(d.count);
  });

  it('budget per structure equals the Büdcə sheet', () => {
    // Excel adds the rows with SUMPRODUCT; the engine adds them in the same row order, so the
    // sums are compared to 1e-9 relative (a different summation order could differ in the last bit).
    const { rows, total } = budgetByUnit(inputs, out.results);
    const close = (a: number, b: number, where: string) => expect(Math.abs(a - b) <= Math.abs(b) * 1e-9, `${where}: ${a} vs ${b}`).toBe(true);
    expect(rows.length).toBe(wb.expected.budget.length);
    for (const e of wb.expected.budget) {
      const row = rows.find((x) => x.unit === e.unit)!;
      expect(row, `unit ${e.unit}`).toBeTruthy();
      expect(row.headcount).toBe(e.headcount);
      close(row.current, e.current, `${e.unit} current`);
      close(row.min, e.min, `${e.unit} min`); close(row.mid, e.mid, `${e.unit} mid`); close(row.max, e.max, `${e.unit} max`);
      close(row.growthMin!, e.growthMin, `${e.unit} growth min`); close(row.growthMid!, e.growthMid, `${e.unit} growth mid`); close(row.growthMax!, e.growthMax, `${e.unit} growth max`);
    }
    const t = wb.expected.budgetTotal;
    expect(total.headcount).toBe(t.headcount);
    close(total.current, t.current, 'total current'); close(total.min, t.min, 'total min'); close(total.mid, t.mid, 'total mid'); close(total.max, t.max, 'total max');
  });

  it('reports how many values were compared', () => {
    console.log(`Parity: ${stats.exact} of ${stats.compared} values bit-identical to Excel; largest difference ${stats.worst}${stats.worstAt ? ` at ${stats.worstAt}` : ''}`);
    expect(stats.exact).toBe(stats.compared);
  });
});
