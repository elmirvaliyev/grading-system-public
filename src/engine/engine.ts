// Calculation engine. Pure functions: model definition + inputs in, results out.
// No database, no UI, and no business constants — every number comes from the model.

import { evaluate, evaluateNumber, fold, parse, ExpressionError, type Node, type Value } from './expression';
import type {
  BreakdownNode, BudgetRow, FactorDef, GradeRow, ModelDefinition, PopulationResult,
  PositionInput, PositionResult,
} from './types';

/** Formula columns the engine itself needs; any others are extra informational columns. */
export const REQUIRED_FORMULAS = ['score_min', 'salary_min', 'salary_mid', 'salary_max'] as const;
/** Variables every grade-table formula may use in addition to parameters and earlier columns. */
export const GRADE_TABLE_VARS = ['g', 'max_score'];

interface TreeNode {
  def: FactorDef;
  points: number;
  children: TreeNode[];
  formulaAst?: Node;
  optionIndex: Map<string, number>;
}

export interface CompiledModel {
  model: ModelDefinition;
  root: TreeNode;
  params: Record<string, Value>;
  formulas: { code: string; ast: Node }[];
  errors: string[];
}

export function numericParams(model: ModelDefinition): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const p of model.parameters) {
    if (!p.active) continue;
    out[p.code] = p.type === 'text' ? p.value : Number(p.value);
  }
  return out;
}

export function compileModel(model: ModelDefinition): CompiledModel {
  const errors: string[] = [];
  const params = numericParams(model);
  const roots = model.factors.filter((f) => f.parentCode === null && f.active);
  if (roots.length !== 1) throw new Error(`The model must have exactly one active root factor (found ${roots.length}).`);
  const totalPoint = params.total_point;
  if (typeof totalPoint !== 'number' || !Number.isFinite(totalPoint)) throw new Error('Parameter "total_point" is missing or not a number.');

  const byParent = new Map<string, FactorDef[]>();
  for (const f of model.factors) {
    if (f.parentCode === null || !f.active) continue;
    const list = byParent.get(f.parentCode) ?? [];
    list.push(f);
    byParent.set(f.parentCode, list);
  }
  const build = (def: FactorDef, parentPoints: number): TreeNode => {
    const points = parentPoints * def.weight;
    const node: TreeNode = { def, points, children: [], optionIndex: new Map() };
    for (const o of def.options) if (o.active && !node.optionIndex.has(fold(o.label))) node.optionIndex.set(fold(o.label), o.coefficient);
    if (def.kind === 'INDICATOR' && def.sourceType === 'FORMULA') {
      try { node.formulaAst = parse(def.formula ?? ''); } catch (e) { errors.push(`${def.name}: ${(e as Error).message}`); }
    }
    node.children = (byParent.get(def.code) ?? [])
      .sort((a, b) => a.calcOrder - b.calcOrder)
      .map((c) => build(c, points));
    return node;
  };
  const root = build(roots[0], totalPoint);

  const formulas: CompiledModel['formulas'] = [];
  for (const f of [...model.formulas].sort((a, b) => a.sortOrder - b.sortOrder)) {
    try { formulas.push({ code: f.code, ast: parse(f.expression) }); } catch (e) { errors.push(`Formula ${f.code}: ${(e as Error).message}`); }
  }
  for (const code of REQUIRED_FORMULAS) {
    const fixed = (code === 'score_min' && model.gradeMethod === 'FIXED') || (code !== 'score_min' && model.salaryMethod === 'MANUAL');
    if (!fixed && !formulas.some((f) => f.code === code)) errors.push(`Required formula "${code}" is missing.`);
  }
  return { model, root, params, formulas, errors };
}

function indicatorCoefficient(node: TreeNode, pos: PositionInput, cm: CompiledModel): Pick<BreakdownNode, 'value' | 'coefficient' | 'matched' | 'note'> {
  const def = node.def;
  const lookup = (v: string | null | undefined) => (v === null || v === undefined ? undefined : node.optionIndex.get(fold(String(v))));

  if (def.sourceType === 'FORMULA') {
    if (!node.formulaAst) return { value: null, coefficient: 0, matched: false, note: 'Formula could not be parsed' };
    try {
      const coefficient = evaluateNumber(node.formulaAst, {
        vars: { ...cm.params, ...pos.attributes },
        // like Excel IFNA(VLOOKUP(...),0): an unknown label scores 0
        funcs: { COEF: (args) => lookup(String(args[0])) ?? 0 },
      });
      return { value: null, coefficient, matched: true };
    } catch (e) {
      return { value: null, coefficient: 0, matched: false, note: (e as Error).message };
    }
  }
  const raw = def.sourceType === 'ATTRIBUTE'
    ? pos.attributes[def.attributeKey as keyof PositionInput['attributes']]
    : pos.answers[def.code];
  const value = raw === null || raw === undefined ? null : String(raw);
  const c = lookup(value);
  if (c === undefined) {
    return { value, coefficient: 0, matched: false, note: value === null || value === '' ? 'No value' : 'Value is not in the option list (scores 0)' };
  }
  return { value, coefficient: c, matched: true };
}

function scoreNode(node: TreeNode, pos: PositionInput, cm: CompiledModel, warnings: string[]): BreakdownNode {
  const { def } = node;
  const base = { code: def.code, name: def.name, kind: def.kind, weight: def.weight, maxPoints: node.points };
  if (def.kind === 'INDICATOR') {
    const r = indicatorCoefficient(node, pos, cm);
    if (!r.matched) warnings.push(`${def.name}: ${r.note}`);
    // informative only; the group total below is the authoritative figure
    return { ...base, source: def.sourceType ?? 'ANSWER', ...r, pct: r.coefficient!, points: r.coefficient! * node.points };
  }
  const children = node.children.map((c) => scoreNode(c, pos, cm, warnings));
  const indicators = children.filter((c) => c.kind === 'INDICATOR');
  const groups = children.filter((c) => c.kind === 'GROUP');
  let points = 0, pct = 0;
  if (indicators.length) {
    // Excel: pct = c1*w1 + c2*w2 + ... ; points = pct * group points
    for (const c of indicators) pct += c.coefficient! * c.weight;
    points = pct * node.points;
  }
  if (groups.length) {
    // Excel: points = child + child + ... ; pct = points / group points
    for (const g of groups) points += g.points;
    pct = node.points === 0 ? 0 : points / node.points;
  }
  return { ...base, pct, points, children };
}

export function scorePosition(cm: CompiledModel, pos: PositionInput): Omit<PositionResult, 'grade' | 'salaryMin' | 'salaryMid' | 'salaryMax'> {
  const warnings: string[] = [];
  const breakdown = scoreNode(cm.root, pos, cm, warnings);
  return { key: pos.key, total: breakdown.points, pct: breakdown.pct, breakdown, warnings };
}

export function buildGradeTable(cm: CompiledModel, maxScore: number): GradeRow[] {
  const { model, params } = cm;
  const gradeCount = Number(params.grade_count);
  const fixedMin = new Map(model.gradeBoundaries.map((b) => [b.grade, b.minScore]));
  const manual = new Map(model.salaryRanges.map((s) => [s.grade, s]));
  const grades = model.gradeMethod === 'FIXED'
    ? [...fixedMin.keys()].sort((a, b) => a - b)
    : Array.from({ length: (Number.isFinite(gradeCount) ? gradeCount : 0) + 1 }, (_, i) => i);

  const rows: GradeRow[] = [];
  let prev: Record<string, number | null> = {};
  for (const g of grades) {
    const values: Record<string, number | null> = {};
    const vars: Record<string, Value | null> = { ...params, g, max_score: maxScore };
    for (const f of cm.formulas) vars[`prev_${f.code}`] = prev[f.code] ?? 0;
    const set = (code: string, v: number | null) => { values[code] = v; vars[code] = v ?? 0; };
    for (const f of cm.formulas) {
      if (f.code === 'score_min' && model.gradeMethod === 'FIXED') { set(f.code, fixedMin.get(g) ?? null); continue; }
      const m = model.salaryMethod === 'MANUAL' ? manual.get(g) : undefined;
      if (model.salaryMethod === 'MANUAL' && ['salary_min', 'salary_mid', 'salary_max'].includes(f.code)) {
        set(f.code, m ? (f.code === 'salary_min' ? m.min : f.code === 'salary_mid' ? m.mid : m.max) : null);
        continue;
      }
      try {
        const v = evaluateNumber(f.ast, { vars });
        set(f.code, Number.isFinite(v) ? v : null);
      } catch (e) {
        if (!(e instanceof ExpressionError)) throw e;
        set(f.code, null);
      }
    }
    // methods that bypass formulas still need their columns even if no formula row exists
    if (model.gradeMethod === 'FIXED' && !('score_min' in values)) values.score_min = fixedMin.get(g) ?? null;
    if (model.salaryMethod === 'MANUAL') {
      const m = manual.get(g);
      values.salary_min = m?.min ?? null; values.salary_mid = m?.mid ?? null; values.salary_max = m?.max ?? null;
    }
    rows.push({ grade: g, values, scoreMin: values.score_min ?? null, salaryMin: values.salary_min ?? null, salaryMid: values.salary_mid ?? null, salaryMax: values.salary_max ?? null });
    prev = values;
  }
  return rows;
}

/** Excel XLOOKUP(score, thresholds, grades, , -1): exact match or the next smaller threshold. */
export function lookupGrade(table: GradeRow[], score: number): GradeRow | null {
  let best: GradeRow | null = null;
  for (const row of table) {
    if (row.scoreMin === null || row.scoreMin > score) continue;
    if (!best || row.scoreMin > best.scoreMin! || (row.scoreMin === best.scoreMin && row.grade > best.grade)) best = row;
  }
  return best;
}

export function evaluatePopulation(model: ModelDefinition, positions: PositionInput[]): PopulationResult {
  const cm = compileModel(model);
  const scored = positions.map((p) => scorePosition(cm, p));
  const maxScore = scored.length ? Math.max(...scored.map((s) => s.total)) : 0;
  const gradeTable = buildGradeTable(cm, maxScore);
  const results: PositionResult[] = scored.map((s) => {
    const row = lookupGrade(gradeTable, s.total);
    return { ...s, grade: row?.grade ?? null, salaryMin: row?.salaryMin ?? null, salaryMid: row?.salaryMid ?? null, salaryMax: row?.salaryMax ?? null };
  });
  return { maxScore, gradeTable, results, errors: cm.errors };
}

/** Budget impact per level-1 structure (Excel sheet "Büdcə"). */
export function budgetByUnit(positions: PositionInput[], results: PositionResult[]): { rows: BudgetRow[]; total: BudgetRow } {
  const byKey = new Map(results.map((r) => [r.key, r]));
  const rows = new Map<string, BudgetRow>();
  const blank = (unit: string): BudgetRow => ({ unit, positions: 0, headcount: 0, current: 0, min: 0, mid: 0, max: 0, growthMin: null, growthMid: null, growthMax: null });
  for (const p of positions) {
    const unit = p.attributes.unit1_name || '—';
    const row = rows.get(unit) ?? blank(unit);
    rows.set(unit, row);
    const r = byKey.get(p.key);
    row.positions += 1;
    row.headcount += p.headcount;
    row.current += p.currentBudget;
    row.min += (r?.salaryMin ?? 0) * p.headcount;
    row.mid += (r?.salaryMid ?? 0) * p.headcount;
    row.max += (r?.salaryMax ?? 0) * p.headcount;
  }
  const total = blank('Total');
  const growth = (row: BudgetRow) => {
    row.growthMin = row.current ? row.min / row.current - 1 : null;
    row.growthMid = row.current ? row.mid / row.current - 1 : null;
    row.growthMax = row.current ? row.max / row.current - 1 : null;
  };
  for (const row of rows.values()) {
    growth(row);
    total.positions += row.positions; total.headcount += row.headcount; total.current += row.current;
    total.min += row.min; total.mid += row.mid; total.max += row.max;
  }
  growth(total);
  return { rows: [...rows.values()], total };
}

export interface Comparison {
  positions: number;
  changed: number;
  up: number;
  down: number;
  /** [fromGrade, toGrade, count] */
  moves: [number | null, number | null, number][];
  rows: { key: string; scoreBefore: number; scoreAfter: number; gradeBefore: number | null; gradeAfter: number | null; midBefore: number | null; midAfter: number | null; headcount: number }[];
  budgetBefore: BudgetRow;
  budgetAfter: BudgetRow;
}

/** What-if: compare two evaluations of the same population. */
export function compareResults(positions: PositionInput[], before: PopulationResult, after: PopulationResult): Comparison {
  const b = new Map(before.results.map((r) => [r.key, r]));
  const moves = new Map<string, [number | null, number | null, number]>();
  const rows: Comparison['rows'] = [];
  let changed = 0, up = 0, down = 0;
  const head = new Map(positions.map((p) => [p.key, p.headcount]));
  for (const a of after.results) {
    const o = b.get(a.key);
    if (!o) continue;
    rows.push({ key: a.key, scoreBefore: o.total, scoreAfter: a.total, gradeBefore: o.grade, gradeAfter: a.grade, midBefore: o.salaryMid, midAfter: a.salaryMid, headcount: head.get(a.key) ?? 0 });
    if (o.grade !== a.grade) {
      changed++;
      if ((a.grade ?? -1) > (o.grade ?? -1)) up++; else down++;
      const k = `${o.grade}>${a.grade}`;
      const m = moves.get(k) ?? [o.grade, a.grade, 0];
      m[2]++;
      moves.set(k, m);
    }
  }
  return {
    positions: rows.length, changed, up, down,
    moves: [...moves.values()].sort((x, y) => (x[0] ?? -1) - (y[0] ?? -1) || (x[1] ?? -1) - (y[1] ?? -1)),
    rows,
    budgetBefore: budgetByUnit(positions, before.results).total,
    budgetAfter: budgetByUnit(positions, after.results).total,
  };
}

/** Names a grade-table formula at position `index` may reference. */
export function allowedFormulaVars(model: ModelDefinition, code: string): string[] {
  const ordered = [...model.formulas].sort((a, b) => a.sortOrder - b.sortOrder);
  const idx = ordered.findIndex((f) => f.code === code);
  const earlier = (idx === -1 ? ordered : ordered.slice(0, idx)).map((f) => f.code);
  return [
    ...GRADE_TABLE_VARS,
    ...model.parameters.filter((p) => p.active).map((p) => p.code),
    ...earlier,
    ...ordered.map((f) => `prev_${f.code}`),
  ];
}

export { evaluate };
