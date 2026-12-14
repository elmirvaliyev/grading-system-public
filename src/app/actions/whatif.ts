'use server';

import { db } from '@/server/db';
import { authorize, ORG_WIDE, permit } from '@/server/auth';
import { moduleRes } from '@/platform/permissions';
import { loadModel, RuleError } from '@/server/model-repo';
import { loadPopulation } from '@/server/evaluation';
import { compareResults, evaluatePopulation } from '@/engine/engine';
import type { BudgetRow } from '@/engine/types';
import { InputError, parseNumber, run, text, type ActionResult } from './helpers';
import { requireActivePeriod } from '@/server/periods';

export interface ScenarioData {
  baselineName: string;
  scenarioName: string;
  overrides: string[];
  positions: number;
  changed: number;
  up: number;
  down: number;
  maxScoreBefore: number;
  maxScoreAfter: number;
  budgetBefore: BudgetRow;
  budgetAfter: BudgetRow;
  moves: [number | null, number | null, number][];
  distribution: { grade: number; before: number; after: number }[];
  thresholds: { grade: number; before: number | null; after: number | null; salaryMidBefore: number | null; salaryMidAfter: number | null }[];
  rows: { pcode: string; title: string; unit: string; headcount: number; scoreBefore: number; scoreAfter: number; gradeBefore: number | null; gradeAfter: number | null; midBefore: number | null; midAfter: number | null }[];
}

/**
 * Model-level what-if: evaluates the whole population under a scenario (another version and/or
 * temporary overrides) and compares it with the baseline version. Nothing is saved.
 */
export async function simulateModelAction(_: ActionResult<ScenarioData>, fd: FormData): Promise<ActionResult<ScenarioData>> {
  return run(async () => {
    const user = await authorize(...ORG_WIDE);
    await permit(moduleRes('grading'), 'VIEW');
    const baselineId = Number(text(fd, 'baselineId')), scenarioId = Number(text(fd, 'scenarioId'));
    const [baselineV, scenarioV] = await Promise.all([db.modelVersion.findUnique({ where: { id: baselineId } }), db.modelVersion.findUnique({ where: { id: scenarioId } })]);
    if (!baselineV || !scenarioV) throw new InputError('Choose the baseline and the scenario version.');
    // drafts are administrators' work in progress
    if (scenarioV.status === 'DRAFT' && user.role !== 'ADMIN') throw new RuleError('Only administrators can simulate draft versions.');

    const baseline = await loadModel(baselineId);
    const scenario = await loadModel(scenarioId);
    const overrides: string[] = [];

    for (const p of scenario.parameters) {
      const v = text(fd, `param_${p.code}`);
      if (v === '' || p.type === 'text') continue;
      const n = String(parseNumber(v, p.name));
      if (n !== p.value) { overrides.push(`${p.name}: ${p.value} → ${n}`); p.value = n; }
    }
    for (const f of scenario.factors) {
      const v = text(fd, `weight_${f.code}`);
      if (v === '') continue;
      const n = parseNumber(v, `Weight of ${f.name}`);
      if (n < 0) throw new InputError(`Weight of ${f.name} cannot be negative.`);
      if (n !== f.weight) { overrides.push(`Weight of ${f.name}: ${f.weight} → ${n}`); f.weight = n; }
    }
    if (text(fd, 'fixedBoundaries') === '1') {
      const rows = fd.getAll('grade').map(String).filter((g) => g !== '' && text(fd, `minScore_${g}`) !== '')
        .map((g) => ({ grade: Number(g), minScore: parseNumber(text(fd, `minScore_${g}`), `Grade ${g} minimum score`) }));
      if (!rows.length) throw new InputError('Enter at least one grade boundary.');
      const before = new Map(scenario.gradeBoundaries.map((b) => [b.grade, b.minScore]));
      overrides.push(`Fixed grade boundaries (${rows.length} grades)`);
      for (const r of rows) if (scenario.gradeMethod === 'FIXED' && before.get(r.grade) !== r.minScore) overrides.push(`Grade ${r.grade} minimum score: ${before.get(r.grade) ?? '—'} → ${r.minScore}`);
      scenario.gradeMethod = 'FIXED';
      scenario.gradeBoundaries = rows;
    }

    // What-If works with the answers of the active period (docs/08 §2.5) and saves nothing
    const period = await requireActivePeriod();
    if (period.modelVersionId !== baselineId) throw new RuleError('What-If compares against the methodology of the active evaluation period.');
    const population = await loadPopulation(period);
    if (!population.length) throw new RuleError('The baseline version has no evaluated positions.');
    const inputs = population.map((p) => p.input);
    const before = evaluatePopulation(baseline, inputs);
    const after = evaluatePopulation(scenario, inputs);
    if (after.errors.length) throw new RuleError(`The scenario has errors: ${after.errors.join('; ')}`);
    const cmp = compareResults(inputs, before, after);

    const grades = [...new Set([...before.gradeTable, ...after.gradeTable].map((g) => g.grade))].sort((a, b) => a - b);
    const count = (list: typeof before.results, g: number) => list.filter((r) => r.grade === g).length;
    const byKey = new Map(population.map((p) => [p.position.pcode, p.position]));
    return {
      ok: 'Simulation complete — nothing was saved',
      data: {
        baselineName: baselineV.name, scenarioName: scenarioV.name, overrides,
        positions: cmp.positions, changed: cmp.changed, up: cmp.up, down: cmp.down,
        maxScoreBefore: before.maxScore, maxScoreAfter: after.maxScore,
        budgetBefore: cmp.budgetBefore, budgetAfter: cmp.budgetAfter, moves: cmp.moves,
        distribution: grades.map((g) => ({ grade: g, before: count(before.results, g), after: count(after.results, g) })),
        thresholds: grades.map((g) => {
          const b = before.gradeTable.find((x) => x.grade === g), a = after.gradeTable.find((x) => x.grade === g);
          return { grade: g, before: b?.scoreMin ?? null, after: a?.scoreMin ?? null, salaryMidBefore: b?.salaryMid ?? null, salaryMidAfter: a?.salaryMid ?? null };
        }),
        rows: cmp.rows.filter((r) => r.gradeBefore !== r.gradeAfter).map((r) => {
          const p = byKey.get(r.key)!;
          return { pcode: r.key, title: p.titleDetail || p.title, unit: p.unit1?.name ?? '', headcount: r.headcount, scoreBefore: r.scoreBefore, scoreAfter: r.scoreAfter, gradeBefore: r.gradeBefore, gradeAfter: r.gradeAfter, midBefore: r.midBefore, midAfter: r.midAfter };
        }),
      },
    };
  });
}
