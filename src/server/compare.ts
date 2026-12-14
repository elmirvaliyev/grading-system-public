// Model comparison with assumptions for an indicator that has no answers yet.
// Read-only: it loads inputs, evaluates in memory and returns numbers. Nothing is written.

import ExcelJS from 'exceljs';
import { db } from '@/server/db';
import { loadModel, RuleError } from '@/server/model-repo';
import { loadPopulation } from '@/server/evaluation';
import { plain } from '@/server/excel/legacy-workbook';
import { evaluatePopulation } from '@/engine/engine';
import { movementStats, withAssumedAnswers, type MovementStats } from '@/engine/analysis';
import { fold } from '@/engine/expression';
import type { PopulationResult } from '@/engine/types';
import { InputError, text } from '@/app/actions/helpers';
import { requireActivePeriod } from './periods';

export interface ScenarioResult {
  label: string;
  detail: string;
  /** positions that were given a value / a value scoring more than 0 */
  assigned: number;
  scoring: number;
  /** scenario model vs baseline model */
  stats: MovementStats;
  /** this scenario vs the same model with the indicator at 0 for everyone: the indicator's own effect */
  indicator: {
    avgPointsAdded: number;
    maxPointsAdded: number;
    gradeChanged: number;
    up: number;
    down: number;
    maxScoreZero: number;
    maxScoreAfter: number;
    monthlyDelta: number;
    annualDelta: number;
    /** positions that received no value but still changed grade because thresholds moved */
    indirect: number;
  };
  movers: { pcode: string; title: string; category: string; value: string; points: number; gradeBaseline: number | null; gradeZero: number | null; gradeAfter: number | null }[];
}

export interface CompareData {
  baselineName: string;
  scenarioName: string;
  indicatorName: string;
  indicatorMaxPoints: number;
  scenarios: ScenarioResult[];
  notes: string[];
}

export async function runComparison(fd: FormData, role: string): Promise<CompareData> {
  {
    const baselineId = Number(text(fd, 'baselineId')), scenarioId = Number(text(fd, 'scenarioId'));
    const [baselineV, scenarioV] = await Promise.all([db.modelVersion.findUnique({ where: { id: baselineId } }), db.modelVersion.findUnique({ where: { id: scenarioId } })]);
    if (!baselineV || !scenarioV) throw new InputError('Choose the two model versions.');
    if (scenarioV.status === 'DRAFT' && role !== 'ADMIN') throw new RuleError('Only administrators can simulate draft versions.');
    const [baseline, scenario] = await Promise.all([loadModel(baselineId), loadModel(scenarioId)]);
    const code = text(fd, 'indicator');
    const factor = scenario.factors.find((f) => f.code === code && f.kind === 'INDICATOR' && f.sourceType === 'ANSWER');
    if (!factor) throw new InputError('Indicator not found in the scenario model.');
    // only the exact options of the scenario model can be assumed, so scoring is the model's own
    const options = new Map(factor.options.filter((o) => o.active).map((o) => [fold(o.label), o]));
    const option = (label: string, where: string) => {
      const o = options.get(fold(label));
      if (!o) throw new InputError(`${where}: "${label}" is not an option of ${factor.name}.`);
      return o;
    };

    // the answers of the active period (docs/08 §2.5); nothing is saved
    const period = await requireActivePeriod();
    if (period.modelVersionId !== baselineId) throw new RuleError('What-If compares against the methodology of the active evaluation period.');
    const population = await loadPopulation(period);
    if (!population.length) throw new RuleError('The baseline version has no evaluated positions.');
    const inputs = population.map((p) => p.input);
    const byPcode = new Map(population.map((p) => [p.position.pcode, p.position]));
    const management = new Set(fd.getAll('mgmtCategory').map(String));
    // the category the engine scores with (B3: from the job category reference)
    const categoryOf = new Map(inputs.map((i) => [i.key, i.attributes.position_category]));
    const isManagement = (pcode: string) => management.has(categoryOf.get(pcode) ?? '');
    const notes: string[] = [];

    // ---- assumptions: one or more named sets of pcode -> option label -----------------------------
    const sets: { label: string; detail: string; assumed: Map<string, string> }[] = [];
    const mode = text(fd, 'mode');
    const forManagement = (label: string, others: string) => {
      const m = new Map<string, string>();
      for (const p of population) {
        const v = isManagement(p.position.pcode) ? label : others;
        if (v) m.set(p.position.pcode, v);
      }
      return m;
    };
    if (mode === 'zero') {
      sets.push({ label: 'All positions = 0', detail: 'No position has a value', assumed: new Map() });
    } else if (mode === 'management') {
      if (!management.size) throw new InputError('Select at least one position category as management.');
      const value = option(text(fd, 'mgmtValue'), 'Management value').label;
      const others = text(fd, 'otherValue') ? option(text(fd, 'otherValue'), 'Other positions').label : '';
      sets.push({ label: `Management = ${value}`, detail: `${[...management].join(', ')}; all other positions ${others || 'no value'}`, assumed: forManagement(value, others) });
    } else if (mode === 'ladder') {
      if (!management.size) throw new InputError('Select at least one position category as management.');
      for (const o of [...options.values()].sort((a, b) => a.coefficient - b.coefficient)) {
        sets.push({ label: `Management = ${o.label}`, detail: `coefficient ${o.coefficient}; other positions no value`, assumed: forManagement(o.label, '') });
      }
    } else if (mode === 'custom') {
      const raw = JSON.parse(text(fd, 'custom') || '{}') as Record<string, string>;
      const m = new Map<string, string>();
      for (const [pcode, label] of Object.entries(raw)) {
        if (!label) continue;
        if (!byPcode.has(pcode)) throw new InputError(`Unknown Pcode ${pcode}.`);
        m.set(pcode, option(label, pcode).label);
      }
      sets.push({ label: 'Custom values by position', detail: `${m.size} positions given a value`, assumed: m });
    } else if (mode === 'import') {
      const file = fd.get('file');
      if (!(file instanceof File) || !file.size) throw new InputError('Choose the .xlsx file with the values.');
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await file.arrayBuffer());
      const ws = wb.worksheets[0];
      const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
      const header = new Map<string, number>();
      ws.getRow(1).eachCell((c, col) => header.set(norm(plain(c.value)), col));
      const pc = header.get('pcode'), vc = header.get(norm(factor.name)) ?? header.get(norm(factor.code)) ?? header.get('value');
      if (!pc || !vc) throw new InputError(`The first row must contain the columns "Pcode" and "${factor.name}". Download the template for the exact layout.`);
      const m = new Map<string, string>();
      const unknownPcode: string[] = [], badValue: string[] = [];
      const lower = new Map([...byPcode.keys()].map((k) => [k.toLowerCase(), k]));
      for (let r = 2; r <= ws.rowCount; r++) {
        const pcode = String(plain(ws.getRow(r).getCell(pc).value) ?? '').trim();
        const value = String(plain(ws.getRow(r).getCell(vc).value) ?? '').trim();
        if (!pcode || !value) continue;
        const key = lower.get(pcode.toLowerCase());
        if (!key) { unknownPcode.push(pcode); continue; }
        const o = options.get(fold(value));
        if (!o) { badValue.push(`${pcode}: "${value}"`); continue; }
        m.set(key, o.label);
      }
      if (unknownPcode.length) notes.push(`${unknownPcode.length} row(s) skipped — Pcode not found: ${unknownPcode.slice(0, 8).join(', ')}${unknownPcode.length > 8 ? '…' : ''}`);
      if (badValue.length) notes.push(`${badValue.length} row(s) skipped — value is not one of the model's options: ${badValue.slice(0, 8).join('; ')}${badValue.length > 8 ? '…' : ''}`);
      if (!m.size) throw new InputError(`No usable values in the file. ${notes.join(' ')}`);
      sets.push({ label: `Imported from ${file.name}`, detail: `${m.size} positions given a value`, assumed: m });
    } else {
      throw new InputError('Choose a simulation mode.');
    }

    // ---- evaluation ----------------------------------------------------------------------------
    const before = evaluatePopulation(baseline, inputs);
    const zeroInputs = withAssumedAnswers(inputs, code, new Map());
    const zero = evaluatePopulation(scenario, zeroInputs);
    if (zero.errors.length) throw new RuleError(`The scenario model has errors: ${zero.errors.join('; ')}`);
    const findNode = (r: PopulationResult['results'][number]) => {
      const stack = [r.breakdown];
      while (stack.length) { const n = stack.pop()!; if (n.code === code) return n; stack.push(...(n.children ?? [])); }
      return null;
    };
    const indicatorMaxPoints = findNode(zero.results[0])?.maxPoints ?? 0;

    const scenarios: ScenarioResult[] = sets.map((s) => {
      const scenInputs = withAssumedAnswers(inputs, code, s.assumed);
      const after = s.assumed.size ? evaluatePopulation(scenario, scenInputs) : zero;
      const own = movementStats(scenInputs, zero, after);
      const points = after.results.map((r, i) => r.total - zero.results[i].total);
      const rows = after.results.map((r, i) => ({ r, z: zero.results[i], b: before.results[i], pts: points[i] }));
      return {
        label: s.label, detail: s.detail, assigned: s.assumed.size, scoring: points.filter((p) => p > 0).length,
        stats: movementStats(scenInputs, before, after),
        indicator: {
          avgPointsAdded: points.reduce((a, b) => a + b, 0) / points.length,
          maxPointsAdded: Math.max(0, ...points),
          gradeChanged: own.up + own.down, up: own.up, down: own.down,
          maxScoreZero: zero.maxScore, maxScoreAfter: after.maxScore,
          monthlyDelta: own.diff, annualDelta: own.diff * 12,
          indirect: rows.filter((x) => x.pts === 0 && x.r.grade !== x.z.grade).length,
        },
        movers: rows.filter((x) => x.r.grade !== x.z.grade || x.pts > 0)
          .sort((x, y) => Math.abs((y.r.grade ?? 0) - (y.z.grade ?? 0)) - Math.abs((x.r.grade ?? 0) - (x.z.grade ?? 0)) || y.pts - x.pts)
          .slice(0, 400)
          .map((x) => {
            const p = byPcode.get(x.r.key)!;
            return { pcode: x.r.key, title: p.titleDetail || p.title, category: p.positionCategory, value: s.assumed.get(x.r.key) ?? '', points: x.pts, gradeBaseline: x.b.grade, gradeZero: x.z.grade, gradeAfter: x.r.grade };
          }),
      };
    });

    return { baselineName: baselineV.name, scenarioName: scenarioV.name, indicatorName: factor.name, indicatorMaxPoints, scenarios, notes };
  }
}
