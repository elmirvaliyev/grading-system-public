// Evaluation periods (roadmap B5–B10; docs/08 §2.2–§2.5, decisions of 2026-10-27).
//
// A period says WHEN and WHO is evaluated; the methodology version says HOW. A period takes its version when
// it is activated and keeps it; one version may serve several periods. One ACTIVE grading period per company
// (database index). Assessments belong to a period: one per position and period. Everything that writes
// assessments, inputs or results, and every recalculation, works on the ACTIVE period only.

import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from './db';
import { audit, type AuditUser } from './audit';
import { RuleError } from './model-repo';

type Client = PrismaClient | Prisma.TransactionClient;

/** What the result functions need of a period. */
export interface PeriodRef { id: number; modelVersionId: number | null; status: string; name: string }
export const PERIOD_STATUSES = ['DRAFT', 'ACTIVE', 'CLOSED', 'ARCHIVED'] as const;

export const getActivePeriod = (tx: Client = db, companyId = 1) =>
  tx.evaluationPeriod.findFirst({ where: { companyId, domain: 'GRADING', status: 'ACTIVE' } });

/** The active period, or a clear refusal: assessments are written in an active period only. */
export async function requireActivePeriod(tx: Client = db, companyId = 1) {
  const p = await getActivePeriod(tx, companyId);
  if (!p) throw new RuleError('There is no active evaluation period. An administrator starts one on the Evaluation periods page.');
  if (!p.modelVersionId) throw new RuleError('The active period has no methodology version.');
  return p as typeof p & { modelVersionId: number };
}

/**
 * The period a link asks for: ?period=<id>, or for the earlier links ?v=<version> — the active period when it
 * uses that version, else the most recent closed or archived one that did. Null when nothing matches: the
 * caller reports it and never shows another period instead (2026-10-28). Draft periods are not shown.
 */
export async function requestedPeriod(requested: { period?: string | null; v?: string | null }, companyId = 1) {
  if (requested.period) {
    const pid = Number(requested.period);
    return Number.isInteger(pid) ? db.evaluationPeriod.findFirst({ where: { id: pid, companyId, domain: 'GRADING', status: { not: 'DRAFT' } } }) : null;
  }
  const vid = Number(requested.v);
  if (!requested.v || !Number.isInteger(vid)) return null;
  return (await db.evaluationPeriod.findFirst({ where: { companyId, domain: 'GRADING', modelVersionId: vid, status: 'ACTIVE' } }))
    ?? db.evaluationPeriod.findFirst({ where: { companyId, domain: 'GRADING', modelVersionId: vid, status: { in: ['CLOSED', 'ARCHIVED'] } }, orderBy: [{ closedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }] });
}

/**
 * The period of a result: the requested one when a link names one (null if it does not exist — never a
 * substitute), else the ACTIVE period. A closed or archived period is never chosen by itself: the daily
 * screens show the active period only, past periods open in the period archive.
 */
export async function resolvePeriod(requested?: { period?: string | null; v?: string | null }, companyId = 1) {
  if (requested?.period || requested?.v) return requestedPeriod(requested, companyId);
  return getActivePeriod(db, companyId);
}

/** The population a draft methodology table is derived from: the active period, else the most recent closed one. */
export async function latestEvaluatedPeriod(companyId = 1) {
  return (await getActivePeriod(db, companyId)) ?? db.evaluationPeriod.findFirst({ where: { companyId, domain: 'GRADING', status: 'CLOSED' }, orderBy: [{ closedAt: { sort: 'desc', nulls: 'last' } }, { id: 'desc' }] });
}

export const listPeriods = (companyId = 1) =>
  db.evaluationPeriod.findMany({ where: { companyId, domain: 'GRADING' }, orderBy: [{ startDate: 'desc' }, { id: 'desc' }], include: { modelVersion: { select: { id: true, name: true, status: true } }, _count: { select: { assessments: true } } } });

const fmtDay = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '—');

export interface PeriodInput { name: string; startDate: Date | null; endDate: Date | null; note: string | null }
function checkInput(i: PeriodInput) {
  if (!i.name.trim()) throw new RuleError('The name of the period is required.');
  if (i.startDate && i.endDate && i.endDate < i.startDate) throw new RuleError('The end date is before the start date.');
}

export async function createPeriod(companyId: number, input: PeriodInput, user: AuditUser) {
  checkInput(input);
  return db.$transaction(async (tx) => {
    const p = await tx.evaluationPeriod.create({ data: { companyId, domain: 'GRADING', name: input.name.trim(), startDate: input.startDate, endDate: input.endDate, note: input.note?.trim() || null, createdBy: user.name } });
    await audit(user, { action: 'PERIOD_CREATE', entity: 'Evaluation period', entityLabel: p.name, entityId: String(p.id), newValue: `${fmtDay(p.startDate)} – ${fmtDay(p.endDate)}`, moduleCode: 'grading', companyId }, tx);
    return p;
  });
}

/** Name, dates and note of a draft or active period; a closed or archived period does not change. */
export async function updatePeriod(companyId: number, id: number, input: PeriodInput, user: AuditUser) {
  checkInput(input);
  await db.$transaction(async (tx) => {
    const before = await tx.evaluationPeriod.findFirst({ where: { id, companyId } });
    if (!before) throw new RuleError('Evaluation period not found.');
    if (!['DRAFT', 'ACTIVE'].includes(before.status)) throw new RuleError('A closed or archived period does not change.');
    const after = { name: input.name.trim(), startDate: input.startDate, endDate: input.endDate, note: input.note?.trim() || null };
    await tx.evaluationPeriod.update({ where: { id }, data: after });
    const show = (k: keyof typeof after, v: unknown) => (v instanceof Date ? fmtDay(v) : (v as string | null));
    await audit(user, (Object.keys(after) as (keyof typeof after)[]).filter((k) => show(k, before[k]) !== show(k, after[k]))
      .map((k) => ({ action: 'UPDATE', entity: 'Evaluation period', entityLabel: before.name, entityId: String(id), field: k, oldValue: show(k, before[k]), newValue: show(k, after[k]), moduleCode: 'grading', companyId })), tx);
  });
}

/** Removes a draft period without assessments (a mistake). */
export async function deletePeriod(companyId: number, id: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const p = await tx.evaluationPeriod.findFirst({ where: { id, companyId }, include: { _count: { select: { assessments: true } } } });
    if (!p) throw new RuleError('Evaluation period not found.');
    if (p.status !== 'DRAFT' || p._count.assessments) throw new RuleError('Only an empty draft period can be removed.');
    await tx.evaluationPeriod.delete({ where: { id } });
    await audit(user, { action: 'DELETE', entity: 'Evaluation period', entityLabel: p.name, entityId: String(id), moduleCode: 'grading', companyId }, tx);
  });
}

/**
 * DRAFT → ACTIVE with a methodology version (the company's active version). Refused while another period
 * is active (one at a time). The version stays with the period.
 */
export async function activatePeriod(companyId: number, id: number, versionId: number, user: AuditUser, recalc: (period: PeriodRef, tx: Prisma.TransactionClient) => Promise<unknown>) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`period:${companyId}`}))`;
    const p = await tx.evaluationPeriod.findFirst({ where: { id, companyId } });
    if (!p) throw new RuleError('Evaluation period not found.');
    if (p.status !== 'DRAFT') throw new RuleError('Only a draft period can be activated.');
    const active = await getActivePeriod(tx, companyId);
    if (active) throw new RuleError(`Another period is active: "${active.name}". Close it first; there is one active period at a time.`);
    const v = await tx.modelVersion.findFirst({ where: { id: versionId, companyId } });
    if (!v || v.status !== 'ACTIVE') throw new RuleError('Choose the active methodology version for the period.');
    const done = await tx.evaluationPeriod.update({ where: { id }, data: { status: 'ACTIVE', modelVersionId: v.id, activatedAt: new Date(), activatedBy: user.name } });
    // assessments copied into the draft period use its version from now on
    await tx.assessment.updateMany({ where: { periodId: id }, data: { modelVersionId: v.id } });
    await recalc(done, tx);
    await audit(user, { action: 'PERIOD_ACTIVATE', entity: 'Evaluation period', entityLabel: p.name, entityId: String(id), field: 'status', oldValue: 'DRAFT', newValue: `ACTIVE · ${v.name}`, modelVersionId: v.id, moduleCode: 'grading', companyId }, tx);
    return done;
  }, { timeout: 120000, maxWait: 20000 });
}

/**
 * The period the workbook loaders (system seed, development/test reference data) write their answers to: the
 * active period, or a new initial period made the same way as the migration's ("İlkin dövr (köçürülmüş)",
 * start = the version's effective date — not an evaluation date — and migrated = true).
 */
export async function ensureInitialPeriod(tx: Prisma.TransactionClient, versionId: number, userName: string) {
  const v = await tx.modelVersion.findUniqueOrThrow({ where: { id: versionId } });
  const active = await getActivePeriod(tx, v.companyId);
  if (active) {
    if (active.modelVersionId !== versionId) throw new RuleError(`The period "${active.name}" is active with another methodology version.`);
    return active as typeof active & { modelVersionId: number };
  }
  return (await tx.evaluationPeriod.create({ data: {
    companyId: v.companyId, domain: 'GRADING', name: 'İlkin dövr (köçürülmüş)', startDate: v.effectiveFrom, status: 'ACTIVE', modelVersionId: v.id, migrated: true,
    note: `Made when the workbook answers were loaded under model version "${v.name}". The start date is the version's effective date, not an evaluation date.`,
    createdBy: userName, activatedAt: new Date(), activatedBy: userName,
  } })) as Awaited<ReturnType<typeof getActivePeriod>> & { modelVersionId: number };
}

/**
 * Prepares a DRAFT period from an earlier one (roadmap B8; docs/08 §2.2): the participants — the positions
 * assessed there that are still active — become DRAFT assessments of the new period with the chosen
 * version. Copying the answers is a separate choice; a copied answer is not a confirmed result (DRAFT, not
 * in the population until it is saved on the evaluation form). The earlier period is only read. Running it
 * again adds only the positions that are not there yet.
 */
export async function prepareFromPeriod(companyId: number, periodId: number, input: { sourcePeriodId: number; versionId: number; copyAnswers: boolean }, user: AuditUser) {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`period:${companyId}`}))`;
    const p = await tx.evaluationPeriod.findFirst({ where: { id: periodId, companyId } });
    if (!p) throw new RuleError('Evaluation period not found.');
    if (p.status !== 'DRAFT') throw new RuleError('Only a draft period is prepared from an earlier one.');
    const source = await tx.evaluationPeriod.findFirst({ where: { id: input.sourcePeriodId, companyId, domain: 'GRADING' } });
    if (!source || source.id === p.id || source.status === 'DRAFT') throw new RuleError('Choose an earlier period that is active, closed or archived.');
    const v = await tx.modelVersion.findFirst({ where: { id: input.versionId, companyId } });
    if (!v || v.status === 'DRAFT') throw new RuleError('Choose the methodology version for the period.');
    await tx.evaluationPeriod.update({ where: { id: p.id }, data: { modelVersionId: v.id, sourcePeriodId: source.id } });
    // the participants of the earlier period (its snapshot when it was closed), still active today
    const snap = await tx.periodSnapshot.findFirst({ where: { periodId: source.id, current: true }, select: { rows: { select: { assessmentId: true, positionId: true } } } });
    const sourceRows = snap ? snap.rows : await tx.assessment.findMany({ where: { periodId: source.id }, select: { id: true, positionId: true } }).then((r) => r.map((a) => ({ assessmentId: a.id, positionId: a.positionId })));
    const active = new Set((await tx.position.findMany({ where: { companyId, active: true, deletedAt: null, id: { in: sourceRows.map((r) => r.positionId) } }, select: { id: true } })).map((x) => x.id));
    const already = new Set((await tx.assessment.findMany({ where: { periodId: p.id }, select: { positionId: true } })).map((a) => a.positionId));
    let added = 0, copied = 0;
    for (const r of sourceRows) {
      if (!active.has(r.positionId) || already.has(r.positionId)) continue;
      const inputs = input.copyAnswers ? await tx.assessmentInput.findMany({ where: { assessmentId: r.assessmentId }, select: { factorCode: true, value: true } }) : [];
      await tx.assessment.create({ data: { periodId: p.id, positionId: r.positionId, modelVersionId: v.id, status: 'DRAFT', copiedFromId: r.assessmentId, createdBy: user.name, inputs: { create: inputs } } });
      added++; if (inputs.length) copied++;
    }
    await audit(user, { action: 'UPDATE', entity: 'Evaluation period', entityLabel: p.name, entityId: String(p.id), field: 'participants', newValue: `from "${source.name}": ${added} position(s)${input.copyAnswers ? `, answers copied for ${copied} (drafts, not confirmed)` : ', without answers'}; version ${v.name}`, modelVersionId: v.id, moduleCode: 'grading', companyId }, tx);
    return { added, copied, skipped: sourceRows.length - added };
  }, { timeout: 120000, maxWait: 20000 });
}
