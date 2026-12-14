// Comparing evaluation periods (roadmap B10; docs/08 §2.4, request of 2026-10-27).
//
// Positions are matched by their stable id — never by PCODE or title. A closed or archived period is read
// from its snapshot; the active one from today's data. A difference is computed only where it means
// something: the score only between periods with the SAME methodology version (same rules and scale), the
// grade number likewise; otherwise the values are shown side by side. Grade NAMES are never turned into
// "+1 grade". Methodology, scale and population of each period are shown. Access is today's rule (scope),
// applied to the units a position had in that period.

import { db, num, numOrNull } from './db';
import { inScope, type Scope } from './scope';
import { getResultViews } from './views';
import { frozenRows, isFrozen } from './period-close';
import { loadModel } from './model-repo';
import { curationAt } from '@/core/curation';
import { compileModel } from '@/engine/engine';

export interface CompareCell {
  pcode: string; title: string; unitId: number | null; unitName: string; kk: string;
  evaluated: boolean; total: number | null; grade: number | null; salaryMid: number | null; headcount: number; budget: number;
}
export interface ComparePeriod { id: number; name: string; status: string; versionId: number; versionName: string; gradeCount: number | null; maxScore: number | null; population: number; source: 'snapshot' | 'current data' }

async function cellsOf(period: { id: number; name: string; status: string; modelVersionId: number | null }, scope: Scope) {
  const out = new Map<number, CompareCell>();
  const frozen = isFrozen(period) ? await frozenRows({ ...period }) : null;
  if (frozen) {
    for (const r of frozen.rows) {
      if (!inScope(scope, r)) continue;
      const home = r.ctx.unitPath[r.ctx.unitPath.length - 1];
      out.set(r.positionId, { pcode: r.pcode, title: r.title, unitId: r.orgUnitId, unitName: home?.name ?? '', kk: r.kk, evaluated: r.inPopulation, total: r.inPopulation ? numOrNull(r.totalScore) : null, grade: r.inPopulation ? r.grade : null, salaryMid: r.inPopulation ? numOrNull(r.salaryMid) : null, headcount: r.headcount, budget: num(r.currentBudget) });
    }
    return { out, maxScore: frozen.snapshot.maxScore, population: frozen.snapshot.populationCount, model: frozen.snapshot.model, source: 'snapshot' as const };
  }
  // the active (or a migrated, never closed) period: today's data
  const views = await getResultViews(period, scope);
  const kk = await curationAt(db, 1);
  const units = new Map((await db.orgUnit.findMany({ select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const assessments = await db.assessment.findMany({ where: { periodId: period.id }, select: { positionId: true, position: { select: { pcode: true, title: true, titleDetail: true, orgUnitId: true, unit1Id: true, unit2Id: true, unit3Id: true, headcount: true, currentBudget: true } } } });
  const byPos = new Map(views.map((v) => [v.positionId, v]));
  for (const a of assessments) {
    const p = a.position;
    if (!inScope(scope, p)) continue;
    const v = byPos.get(a.positionId);
    out.set(a.positionId, { pcode: p.pcode, title: p.titleDetail || p.title, unitId: p.orgUnitId, unitName: p.orgUnitId ? units.get(p.orgUnitId) ?? '' : '', kk: p.orgUnitId ? kk.get(p.orgUnitId)?.code ?? '00' : '00', evaluated: !!v, total: v?.total ?? null, grade: v?.grade ?? null, salaryMid: v?.salaryMid ?? null, headcount: p.headcount, budget: num(p.currentBudget) });
  }
  const scores = views.map((v) => v.total).filter((t): t is number => t !== null);
  return { out, maxScore: scores.length ? Math.max(...scores) : null, population: views.length, model: period.modelVersionId ? await loadModel(period.modelVersionId) : null, source: 'current data' as const };
}

export interface CompareFilter { q?: string; unitId?: number | null; kk?: string | null }

export async function comparePeriods(periodIds: number[], scope: Scope, filter: CompareFilter = {}, companyId = 1) {
  const periods = (await db.evaluationPeriod.findMany({ where: { id: { in: periodIds }, companyId, domain: 'GRADING', status: { not: 'DRAFT' } }, include: { modelVersion: { select: { name: true } } } }))
    .sort((a, b) => (a.startDate?.getTime() ?? 0) - (b.startDate?.getTime() ?? 0) || a.id - b.id);
  const data = await Promise.all(periods.map((p) => cellsOf(p, scope)));
  const meta: ComparePeriod[] = periods.map((p, i) => {
    const gc = data[i].model ? compileModel(data[i].model!).params.grade_count : null;
    return { id: p.id, name: p.name, status: p.status, versionId: p.modelVersionId!, versionName: p.modelVersion?.name ?? '', gradeCount: typeof gc === 'number' ? gc : null, maxScore: data[i].maxScore, population: data[i].population, source: data[i].source };
  });
  const ids = [...new Set(data.flatMap((d) => [...d.out.keys()]))].sort((a, b) => a - b);
  const needle = (filter.q ?? '').trim().toLocaleLowerCase('az');
  const rows = ids.map((positionId) => {
    const cells = data.map((d) => d.out.get(positionId) ?? null);
    const known = cells.find((c) => c) as CompareCell;
    const diffs = cells.slice(1).map((c, i) => {
      const prev = cells[i], same = meta[i + 1].versionId === meta[i].versionId;
      return {
        score: same && prev?.total != null && c?.total != null ? Math.round((c.total - prev.total) * 1e6) / 1e6 : null,
        grade: same && prev?.grade != null && c?.grade != null ? c.grade - prev.grade : null,
        comparable: same,
        kkChanged: !!prev && !!c && prev.kk !== c.kk,
        unitChanged: !!prev && !!c && prev.unitId !== c.unitId,
        headcount: prev && c ? c.headcount - prev.headcount : null,
        budget: prev && c ? Math.round((c.budget - prev.budget) * 100) / 100 : null,
      };
    });
    const state = cells.map((c, i) => (!c ? (i > 0 && cells[i - 1] ? 'removed' : 'absent') : !c.evaluated ? 'not evaluated' : i > 0 && !cells[i - 1] ? 'added' : 'evaluated'));
    return { positionId, pcode: known.pcode, title: known.title, cells, diffs, state };
  }).filter((r) => (!needle || r.cells.some((c) => c && (c.pcode.toLocaleLowerCase('az').includes(needle) || c.title.toLocaleLowerCase('az').includes(needle))))
    && (!filter.unitId || r.cells.some((c) => c?.unitId === filter.unitId))
    && (!filter.kk || r.cells.some((c) => c?.kk === filter.kk)));
  const counts = meta.map((_, i) => ({
    added: rows.filter((r) => r.state[i] === 'added').length,
    removed: rows.filter((r) => r.state[i] === 'removed').length,
    notEvaluated: rows.filter((r) => r.state[i] === 'not evaluated').length,
  }));
  return { periods: meta, rows, counts };
}
