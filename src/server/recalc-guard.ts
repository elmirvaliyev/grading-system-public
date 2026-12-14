// A master-data change that moves results of the ACTIVE grading period is never applied silently.
// A recalculation re-evaluates the whole period from today's inputs, so besides the change itself it also
// applies everything that was waiting for one — the population after a structure activation, and its
// review marks (src/core/structure-activation.ts). Before that happens the user sees the effect and
// approves it separately (the form field `gradingAck`); a change that moves nothing stores nothing.
// Which attributes a change touches is read from the period's own methodology: a name the model does not
// read is a display name for that model, and its change recalculates nothing (the model is not changed).

import { db, type Tx } from './db';
import { audit, type AuditUser } from './audit';
import { loadModel, RuleError } from './model-repo';
import { getActivePeriod } from './periods';
import { planRecalculation, recalculate } from './evaluation';
import { referencedNames } from '@/engine/expression';
import { POSITION_ATTRIBUTES, type ModelDefinition, type PositionAttribute } from '@/engine/types';

type Client = Tx | typeof db;

export const GRADING_ACK = 'gradingAck';

/** Refuses a change until its effect on the active period is approved; run() returns it with `ack`. */
export class GradingAckError extends RuleError {}

/** The position attributes a methodology reads: ATTRIBUTE indicators and the names in its formulas. */
export function attributesRead(model: ModelDefinition): Set<PositionAttribute> {
  const all = new Set<string>(POSITION_ATTRIBUTES);
  const read = new Set<PositionAttribute>();
  const take = (name: string | null | undefined) => { if (name && all.has(name)) read.add(name as PositionAttribute); };
  for (const f of model.factors) {
    if (f.sourceType === 'ATTRIBUTE') take(f.attributeKey);
    if (f.formula) referencedNames(f.formula).forEach(take);
  }
  for (const f of model.formulas) referencedNames(f.expression).forEach(take);
  return read;
}

/** The attributes the methodology of the active period reads (empty when no period is active). */
export async function activeAttributesRead(tx: Client = db): Promise<Set<PositionAttribute>> {
  const period = await getActivePeriod(tx);
  return period?.modelVersionId ? attributesRead(await loadModel(period.modelVersionId, tx)) : new Set();
}

export interface RecalcImpact { period: string; positions: number; changed: number; regraded: number; review: number }

/**
 * Called inside the transaction of a change, after it is written: recalculates the active period when that
 * moves a stored result or answers a review mark — only with the approval; otherwise the transaction is
 * rolled back with the effect as the message. Nothing to store: nothing is recalculated.
 */
export async function recalcAfterChange(tx: Tx, ack: boolean, user: AuditUser, what: string): Promise<RecalcImpact | null> {
  const period = await getActivePeriod(tx);
  if (!period) return null;
  const plan = await planRecalculation(period, tx);
  const impact: RecalcImpact = { period: period.name, positions: plan.population.length, changed: plan.changed.length + plan.fresh.length, regraded: plan.regraded, review: plan.review };
  if (!impact.changed && !impact.review) return impact;
  if (!ack) {
    throw new GradingAckError(`This change is an input of the active evaluation period "${impact.period}". Saving recalculates the whole period: ${impact.changed} of ${impact.positions} result(s) change, ${impact.regraded} of them to another grade; ${impact.review} review mark(s) left by a structure change are answered and removed. Approve the recalculation below and save again.`);
  }
  await recalculate(period, tx);
  await audit(user, { action: 'RESULT', entity: 'Evaluation period', entityLabel: period.name, entityId: String(period.id), field: 'Recalculation (approved)', newValue: `${what}: ${impact.changed} of ${impact.positions} result(s) changed, ${impact.regraded} regraded, ${impact.review} review mark(s) removed` }, tx);
  return impact;
}
