// Read models for pages: stored results converted to plain numbers.
// Every function that returns position data takes the caller's Scope (see scope.ts) and returns
// only what that scope may see. The argument is required, so no caller can skip the filter.

import { cache } from 'react';
import { db, num, numOrNull } from './db';
import { loadModel, resolveVersion } from './model-repo';
import { redirect } from 'next/navigation';
import { requestedPeriod, resolvePeriod, type PeriodRef } from './periods';
import { frozenRows, isFrozen } from './period-close';
import { loadPopulation } from './evaluation';
import { inScope, type Scope } from './scope';
import { budgetByUnit, buildGradeTable, compileModel } from '@/engine/engine';
import type { PositionResult } from '@/engine/types';

export interface ResultView {
  assessmentId: number;
  positionId: number;
  pcode: string;
  title: string;
  unit1: string; unit2: string; unit3: string;
  unit1Id: number | null; unit2Id: number | null; unit3Id: number | null;
  positionCategory: string;
  jobFamily: string;
  headcount: number;
  currentBudget: number;
  marketMin: number | null; marketMax: number | null;
  total: number | null; pct: number | null; grade: number | null;
  salaryMin: number | null; salaryMid: number | null; salaryMax: number | null;
  warnings: string[];
  updatedAt: Date;
}

/**
 * Only the columns the lists show: the stored calculation breakdown (about 6 KB per result) is not
 * read here, it made these loads twice as slow (measured: scripts/perf-queries.ts). Same rows and
 * order as loadResults().
 */
async function loadResultRows(period: PeriodRef) {
  const rows = await db.assessment.findMany({
    where: { periodId: period.id, status: 'COMPLETED', position: { active: true } },
    select: {
      id: true, positionId: true, updatedAt: true,
      result: { select: { totalScore: true, totalPct: true, grade: true, salaryMin: true, salaryMid: true, salaryMax: true, warnings: true } },
      position: {
        select: {
          id: true, rowNo: true, pcode: true, title: true, titleDetail: true, unit1Id: true, unit2Id: true, unit3Id: true,
          unit1: { select: { name: true } }, unit2: { select: { name: true } }, unit3: { select: { name: true } },
          positionCategory: true, jobFamily: true, headcount: true, currentBudget: true, marketMin: true, marketMax: true,
        },
      },
    },
  });
  rows.sort((a, b) => (a.position.rowNo ?? 1e9) - (b.position.rowNo ?? 1e9) || a.position.id - b.position.id);
  return rows;
}

export async function getResultViews(period: PeriodRef | null, scope: Scope): Promise<ResultView[]> {
  if (!period) return [];
  // a closed or archived period: only its snapshot — today's names, units, headcount and the active flag
  // do not come in; the scope is today's rule, applied to the units the position had then
  if (isFrozen(period)) {
    const frozen = await frozenRows(period);
    if (frozen) return frozen.rows.filter((r) => r.inPopulation && inScope(scope, r)).map((r) => ({
      assessmentId: r.assessmentId, positionId: r.positionId, pcode: r.pcode, title: r.title,
      unit1: r.ctx.chain[0]?.name ?? '', unit2: r.ctx.chain[1]?.name ?? '', unit3: r.ctx.chain[2]?.name ?? '',
      unit1Id: r.unit1Id, unit2Id: r.unit2Id, unit3Id: r.unit3Id,
      positionCategory: r.ctx.positionCategory, jobFamily: r.ctx.jobFamily,
      headcount: r.headcount, currentBudget: num(r.currentBudget), marketMin: numOrNull(r.marketMin), marketMax: numOrNull(r.marketMax),
      total: numOrNull(r.totalScore), pct: numOrNull(r.totalPct), grade: r.grade,
      salaryMin: numOrNull(r.salaryMin), salaryMid: numOrNull(r.salaryMid), salaryMax: numOrNull(r.salaryMax),
      warnings: JSON.parse(r.warnings) as string[], updatedAt: frozen.snapshot.closedAt,
    }));
  }
  return (await loadResultRows(period)).filter((a) => inScope(scope, a.position)).map((a) => ({
    assessmentId: a.id, positionId: a.positionId, pcode: a.position.pcode, title: a.position.titleDetail || a.position.title,
    unit1: a.position.unit1?.name ?? '', unit2: a.position.unit2?.name ?? '', unit3: a.position.unit3?.name ?? '',
    unit1Id: a.position.unit1Id, unit2Id: a.position.unit2Id, unit3Id: a.position.unit3Id,
    positionCategory: a.position.positionCategory, jobFamily: a.position.jobFamily,
    headcount: a.position.headcount, currentBudget: num(a.position.currentBudget),
    marketMin: numOrNull(a.position.marketMin), marketMax: numOrNull(a.position.marketMax),
    total: numOrNull(a.result?.totalScore), pct: numOrNull(a.result?.totalPct), grade: a.result?.grade ?? null,
    salaryMin: numOrNull(a.result?.salaryMin), salaryMid: numOrNull(a.result?.salaryMid), salaryMax: numOrNull(a.result?.salaryMax),
    warnings: a.result ? (JSON.parse(a.result.warnings) as string[]) : [],
    updatedAt: a.updatedAt,
  }));
}

/**
 * Page context: the evaluation PERIOD being viewed (the requested one, else the active one — never a closed
 * one by itself), its methodology version, all periods and versions, and display settings. Without a period
 * the version falls back to the active one (model pages still work).
 */
// read once per request (the app layout and the page both need it); React's cache lives for one request
export const getContext = cache(async (v?: string, periodParam?: string) => {
  const [period, versions, periods, settings] = await Promise.all([
    resolvePeriod({ period: periodParam, v }),
    db.modelVersion.findMany({ orderBy: { id: 'asc' }, select: { id: true, name: true, status: true } }),
    db.evaluationPeriod.findMany({ where: { domain: 'GRADING', status: { not: 'DRAFT' } }, orderBy: [{ startDate: 'asc' }, { id: 'asc' }], select: { id: true, name: true, status: true, startDate: true, endDate: true, modelVersionId: true } }),
    db.systemSetting.findMany(),
  ]);
  const version = period?.modelVersionId ? await db.modelVersion.findUnique({ where: { id: period.modelVersionId } }) : await resolveVersion(v);
  const setting = (k: string, d: string) => settings.find((s) => s.key === k)?.value || d;
  return { period, periods, version, versions, currency: setting('currency', ''), organisation: setting('organisation', '') };
});

/** The archive page of a closed or archived period (one of its tabs). */
export const archiveHref = (periodId: number, tab?: string) => `/grading/archive/${periodId}${tab ? `?tab=${tab}` : ''}`;

/**
 * The daily result screens (Evaluation, Results, grade and salary structure, budget, reports) show the ACTIVE
 * period only (2026-10-28). An earlier link that names a closed or archived period (?period=, or ?v=) moves to
 * that period in the archive; a link to a period that does not exist (or a draft) is reported as missing —
 * the active period is never shown in its place. Without an active period there is nothing to show.
 */
export async function dailyContext(sp: { v?: string; period?: string }, archiveTab?: string) {
  const ctx = await getContext();
  const active = ctx.period?.status === 'ACTIVE' ? ctx.period : null;
  if (sp.period || sp.v) {
    const wanted = await requestedPeriod(sp);
    if (wanted && isFrozen(wanted)) redirect(archiveHref(wanted.id, archiveTab));
    if (!wanted || wanted.id !== active?.id) return { ctx, pv: null, active, missing: true };
  }
  return { ctx, pv: active && ctx.version ? { ...active, modelVersionId: ctx.version.id } : null, active, missing: false };
}

/**
 * Grade and salary structure of a version. The thresholds are those of the whole organisation
 * (they follow the organisation-wide highest score); the position and employee counts, and the
 * returned views, are limited to the caller's scope.
 */
export async function getGradeStructure(period: PeriodRef & { modelVersionId: number }, scope: Scope) {
  // a closed period: the rules and the population maximum as they were frozen
  const frozen = isFrozen(period) ? await frozenRows(period) : null;
  const [model, all] = await Promise.all([frozen ? frozen.snapshot.model : loadModel(period.modelVersionId), getResultViews(period, null)]);
  const scores = all.map((v) => v.total).filter((t): t is number => t !== null);
  const maxScore = frozen ? frozen.snapshot.maxScore : scores.length ? Math.max(...scores) : 0;
  const views = all.filter((v) => inScope(scope, v));
  const cm = compileModel(model);
  const table = buildGradeTable(cm, maxScore);
  const rows = table.map((g) => {
    const inGrade = views.filter((v) => v.grade === g.grade);
    return { ...g, positions: inGrade.length, headcount: inGrade.reduce((s, v) => s + v.headcount, 0) };
  });
  return { model, maxScore, rows, views, errors: cm.errors };
}

export async function getBudget(period: PeriodRef | null, scope: Scope) {
  if (!period) return budgetByUnit([], []);
  if (isFrozen(period)) {
    // the headcount, budget and units of the snapshot
    const frozen = await frozenRows(period);
    if (frozen) {
      const rows = frozen.rows.filter((r) => r.inPopulation && r.ctx.input && inScope(scope, r));
      return budgetByUnit(rows.map((r) => r.ctx.input!), rows.map((r) => ({ key: r.ctx.input!.key, salaryMin: numOrNull(r.salaryMin), salaryMid: numOrNull(r.salaryMid), salaryMax: numOrNull(r.salaryMax) }) as PositionResult));
    }
  }
  // the budget groups by unit names (read through the unit IDs, never in conflict) and uses stored
  // results only: a text/ID conflict elsewhere must not take the budget and the dashboard down
  const population = (await loadPopulation(period, undefined, { allowConflicts: true })).filter((p) => inScope(scope, p.position));
  const stored = new Map((await getResultViews(period, scope)).map((v) => [v.pcode, v]));
  const results = population.map((p) => {
    const v = stored.get(p.position.pcode);
    return { key: p.position.pcode, salaryMin: v?.salaryMin ?? null, salaryMid: v?.salaryMid ?? null, salaryMax: v?.salaryMax ?? null } as PositionResult;
  });
  return budgetByUnit(population.map((p) => p.input), results);
}

/** The period of a page with its version id, as the result functions take it (null without a period). */
export function periodOf(ctx: { period: { id: number; name: string; status: string; modelVersionId: number | null } | null; version: { id: number } | null }) {
  return ctx.period && ctx.version ? { ...ctx.period, modelVersionId: ctx.version.id } : null;
}

/** Text shown in the header for a restricted user, e.g. "Finance Department + child units". */
export function scopeLabel(scope: Scope, withChildren: string): string | null {
  if (!scope) return null;
  return scope.grants.map((g) => `${g.name || g.type}${g.includeChildren ? ` ${withChildren}` : ''}`).join('; ') || '—';
}
