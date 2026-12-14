// Comparison statistics between two evaluations of the same population. Pure functions.

import { budgetByUnit } from './engine';
import type { PopulationResult, PositionInput } from './types';

export interface MovementStats {
  total: number;
  up: number;
  down: number;
  unchanged: number;
  /** mean of (grade after − grade before) over all positions */
  avgMove: number;
  /** largest single upward / downward move, in grades (0 if none) */
  maxUp: number;
  maxDown: number;
  maxScoreBefore: number;
  maxScoreAfter: number;
  avgScoreBefore: number;
  avgScoreAfter: number;
  monthlyBefore: number;
  monthlyAfter: number;
  annualBefore: number;
  annualAfter: number;
  diff: number;
  diffPct: number | null;
  distribution: { grade: number; before: number; after: number }[];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

export function movementStats(positions: PositionInput[], before: PopulationResult, after: PopulationResult): MovementStats {
  const b = new Map(before.results.map((r) => [r.key, r]));
  const moves: number[] = [];
  for (const a of after.results) {
    const o = b.get(a.key);
    if (o) moves.push((a.grade ?? 0) - (o.grade ?? 0));
  }
  const monthlyBefore = budgetByUnit(positions, before.results).total.mid;
  const monthlyAfter = budgetByUnit(positions, after.results).total.mid;
  const grades = [...new Set([...before.results, ...after.results].map((r) => r.grade ?? 0))].sort((x, y) => x - y);
  const count = (list: PopulationResult['results'], g: number) => list.filter((r) => (r.grade ?? 0) === g).length;
  return {
    total: moves.length,
    up: moves.filter((m) => m > 0).length,
    down: moves.filter((m) => m < 0).length,
    unchanged: moves.filter((m) => m === 0).length,
    avgMove: mean(moves),
    maxUp: Math.max(0, ...moves),
    maxDown: Math.min(0, ...moves),
    maxScoreBefore: before.maxScore,
    maxScoreAfter: after.maxScore,
    avgScoreBefore: mean(before.results.map((r) => r.total)),
    avgScoreAfter: mean(after.results.map((r) => r.total)),
    monthlyBefore, monthlyAfter,
    annualBefore: monthlyBefore * 12, annualAfter: monthlyAfter * 12,
    diff: monthlyAfter - monthlyBefore,
    diffPct: monthlyBefore ? monthlyAfter / monthlyBefore - 1 : null,
    distribution: grades.map((g) => ({ grade: g, before: count(before.results, g), after: count(after.results, g) })),
  };
}

/** Returns the population with one indicator's answer replaced per position (missing key = no answer). */
export function withAssumedAnswers(positions: PositionInput[], factorCode: string, assumed: Map<string, string>): PositionInput[] {
  return positions.map((p) => ({ ...p, answers: { ...p.answers, [factorCode]: assumed.get(p.key) ?? null } }));
}
