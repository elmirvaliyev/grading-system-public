// Runs the engine against the database: loads a PERIOD's population, evaluates it with the period's
// methodology version and stores the results. Grades depend on the whole population (thresholds follow
// the highest score), so a period is always evaluated as a whole — and only the ACTIVE period is
// (decisions of 2026-10-27: the population is the COMPLETED assessments of the period).

import type { Prisma } from '@prisma/client';
import { db, dec, decOrNull, num, numOrNull, type Tx } from './db';
import { audit, type AuditUser } from './audit';
import { getActiveVersion, loadModel, modelProblems, RuleError } from './model-repo';
import { getActivePeriod, type PeriodRef } from './periods';
import { evaluatePopulation } from '@/engine/engine';
import type { ModelDefinition, PopulationResult, PositionInput } from '@/engine/types';
import { conflictMessage, gradingAttributes, GRADING_INCLUDE, type AttributeConflict } from '@/core/grading-attributes';

type Client = Tx | typeof db;

export const positionInclude = GRADING_INCLUDE satisfies Prisma.PositionInclude;
export type PositionWithUnits = Prisma.PositionGetPayload<{ include: typeof positionInclude }>;

/** Raised instead of calculating when text and ID of an attribute disagree (B3): nothing is substituted. */
export class AttributeConflictError extends RuleError {
  constructor(readonly conflicts: AttributeConflict[]) { super(conflictMessage(conflicts)); }
}

/** The engine input of a position: attributes from the ID sources (src/core/grading-attributes.ts). */
export function toPositionInput(p: PositionWithUnits, answers: Record<string, string | null>, opts: { allowConflicts?: boolean } = {}): PositionInput {
  const { attributes, conflicts } = gradingAttributes(p);
  if (conflicts.length && !opts.allowConflicts) throw new AttributeConflictError(conflicts);
  return {
    key: p.pcode,
    attributes,
    answers,
    headcount: p.headcount,
    currentBudget: num(p.currentBudget),
  };
}

export interface PopulationItem {
  position: PositionWithUnits;
  assessmentId: number;
  input: PositionInput;
}

/**
 * The population of a period: its COMPLETED assessments of active positions, in workbook row order
 * (copied answers that are not confirmed yet — DRAFT — are not part of it). Refuses
 * (AttributeConflictError) when any position has a text/ID conflict, so the engine never runs on a
 * substituted value. allowConflicts is only for readers that use no conflicting attribute (the budget view:
 * unit names, headcount and budget); conflicting attributes then keep their legacy text.
 */
export async function loadPopulation(period: PeriodRef, tx: Client = db, opts: { allowConflicts?: boolean } = {}): Promise<PopulationItem[]> {
  const assessments = await tx.assessment.findMany({
    where: { periodId: period.id, status: 'COMPLETED', position: { active: true } },
    include: { inputs: true, position: { include: positionInclude } },
  });
  assessments.sort((a, b) => (a.position.rowNo ?? 1e9) - (b.position.rowNo ?? 1e9) || a.position.id - b.position.id);
  const conflicts = assessments.flatMap((a) => gradingAttributes(a.position).conflicts);
  if (conflicts.length && !opts.allowConflicts) throw new AttributeConflictError(conflicts);
  return assessments.map((a) => ({
    position: a.position,
    assessmentId: a.id,
    input: toPositionInput(a.position, Object.fromEntries(a.inputs.map((i) => [i.factorCode, i.value])), { allowConflicts: true }),
  }));
}

/**
 * What a recalculation of the ACTIVE period would store, without writing anything: the results that change
 * (and how many of them get another grade), the ones calculated for the first time, and the review marks it
 * answers. recalculate() stores exactly this; src/server/recalc-guard.ts shows it before an approval.
 */
export async function planRecalculation(period: PeriodRef, tx: Client = db) {
  const current = await tx.evaluationPeriod.findUnique({ where: { id: period.id }, select: { status: true, modelVersionId: true } });
  if (!current || current.status !== 'ACTIVE' || !current.modelVersionId) throw new RuleError('Only the active evaluation period is recalculated; a closed or archived period keeps its results.');
  const model = await loadModel(current.modelVersionId, tx);
  const population = await loadPopulation(period, tx);
  const out = evaluatePopulation(model, population.map((p) => p.input));
  if (out.errors.length) throw new RuleError(`The model has errors: ${out.errors.join('; ')}`);
  const existing = new Map((await tx.assessmentResult.findMany({ where: { assessment: { periodId: period.id } } })).map((r) => [r.assessmentId, r]));
  const fresh: Prisma.AssessmentResultCreateManyInput[] = [];
  const changed: { id: number; data: Prisma.AssessmentResultUpdateInput }[] = [];
  let regraded = 0;
  for (let i = 0; i < population.length; i++) {
    const r = out.results[i];
    const data = {
      totalScore: dec(r.total), totalPct: dec(r.pct), grade: r.grade, salaryMin: decOrNull(r.salaryMin), salaryMid: decOrNull(r.salaryMid), salaryMax: decOrNull(r.salaryMax),
      maxScore: dec(out.maxScore), breakdown: JSON.stringify(r.breakdown), warnings: JSON.stringify(r.warnings),
    };
    const old = existing.get(population[i].assessmentId);
    if (!old) { fresh.push({ assessmentId: population[i].assessmentId, ...data }); continue; }
    const same = old.breakdown === data.breakdown && old.grade === data.grade && old.salaryMin === data.salaryMin
      && old.salaryMid === data.salaryMid && old.salaryMax === data.salaryMax && old.maxScore === data.maxScore;
    if (!same) {
      changed.push({ id: old.id, data });
      if (old.grade !== data.grade) regraded++;
    }
  }
  const review = await tx.assessment.count({ where: { periodId: period.id, reviewReason: { not: null } } });
  return { model, population, out, changed, fresh, regraded, review };
}

/** Re-evaluates the ACTIVE period as a whole and stores every result that changed. */
export async function recalculate(period: PeriodRef, tx: Client = db): Promise<{ positions: number; updated: number; out: PopulationResult }> {
  const plan = await planRecalculation(period, tx);
  for (const c of plan.changed) await tx.assessmentResult.update({ where: { id: c.id }, data: { ...c.data, calculatedAt: new Date() } });
  if (plan.fresh.length) await tx.assessmentResult.createMany({ data: plan.fresh });
  // the results now follow today's inputs: a review asked for by a structure activation is answered
  if (plan.review) await tx.assessment.updateMany({ where: { periodId: period.id, reviewReason: { not: null } }, data: { reviewReason: null, reviewMarkedAt: null } });
  return { positions: plan.population.length, updated: plan.changed.length + plan.fresh.length, out: plan.out };
}

/** Recalculates the active period, if there is one (after a change of positions, units or answers). */
export async function recalculateActive(tx: Client = db) {
  const p = await getActivePeriod(tx);
  return p ? recalculate(p, tx) : null;
}

/** Evaluate any model definition against the answers of a period, without saving. */
export async function simulate(model: ModelDefinition, inputsFrom: PeriodRef) {
  const population = await loadPopulation(inputsFrom);
  const inputs = population.map((p) => p.input);
  return { population, inputs, out: evaluatePopulation(model, inputs) };
}

/**
 * Makes a draft version the company's active methodology (the previous active one is archived). Decision of
 * 2026-10-27: a period keeps its version, so this is refused while a period is active — close the period
 * first; the new version is then used by a NEW period. Nothing is copied and nothing is recalculated here:
 * the answers of a period stay with it (a new period may copy them, as drafts).
 */
export async function activateVersion(versionId: number, effectiveFrom: Date, user: AuditUser) {
  return db.$transaction(async (tx) => {
    const v = await tx.modelVersion.findUnique({ where: { id: versionId } });
    if (!v) throw new RuleError('Model version not found.');
    if (v.status !== 'DRAFT') throw new RuleError('Only a draft version can be activated.');
    const problems = modelProblems(await loadModel(versionId, tx));
    if (problems.length) throw new RuleError(`Cannot activate: ${problems.join('; ')}`);
    const period = await getActivePeriod(tx, v.companyId);
    if (period) throw new RuleError(`The evaluation period "${period.name}" is active and keeps its methodology. Close the period first; the new version is then used by a new period.`);
    const previous = await getActiveVersion(tx);
    if (previous) {
      const closeOn = new Date(effectiveFrom.getTime() - 24 * 3600 * 1000);
      await tx.modelVersion.update({ where: { id: previous.id }, data: { status: 'ARCHIVED', effectiveTo: closeOn } });
      await audit(user, { action: 'ARCHIVE', entity: 'Model version', entityLabel: previous.name, field: 'status', oldValue: 'ACTIVE', newValue: 'ARCHIVED', modelVersionId: previous.id }, tx);
    }
    await tx.modelVersion.update({ where: { id: versionId }, data: { status: 'ACTIVE', effectiveFrom, effectiveTo: null, activatedAt: new Date() } });
    await audit(user, { action: 'ACTIVATE', entity: 'Model version', entityLabel: v.name, field: 'status', oldValue: 'DRAFT', newValue: `ACTIVE from ${effectiveFrom.toISOString().slice(0, 10)} — used by the next evaluation period`, modelVersionId: versionId }, tx);
    return { positions: 0, updated: 0 };
  }, { timeout: 120000, maxWait: 20000 });
}

export async function deactivateVersion(versionId: number, user: AuditUser) {
  const v = await db.modelVersion.findUnique({ where: { id: versionId } });
  if (!v || v.status !== 'ACTIVE') throw new RuleError('Only the active version can be deactivated.');
  const period = await getActivePeriod(db, v.companyId);
  if (period?.modelVersionId === versionId) throw new RuleError(`The evaluation period "${period.name}" is active with this version. Close the period first.`);
  await db.modelVersion.update({ where: { id: versionId }, data: { status: 'ARCHIVED', effectiveTo: new Date() } });
  await audit(user, { action: 'DEACTIVATE', entity: 'Model version', entityLabel: v.name, field: 'status', oldValue: 'ACTIVE', newValue: 'ARCHIVED', modelVersionId: versionId });
}

/** Stored results of a period (its COMPLETED assessments of active positions) with their positions, in row order. */
export async function loadResults(period: PeriodRef) {
  // a closed or archived period is read from its snapshot (src/server/period-close.ts), never from today's positions
  if (['CLOSED', 'ARCHIVED'].includes(period.status)) throw new RuleError('A closed or archived period is read from its snapshot.');
  const rows = await db.assessment.findMany({
    where: { periodId: period.id, status: 'COMPLETED', position: { active: true } },
    include: { result: true, position: { include: positionInclude } },
  });
  rows.sort((a, b) => (a.position.rowNo ?? 1e9) - (b.position.rowNo ?? 1e9) || a.position.id - b.position.id);
  return rows;
}
export type ResultRow = Awaited<ReturnType<typeof loadResults>>[number];
