// Closing, archiving and reopening evaluation periods (roadmap B6/B7; docs/08 §2.3–§2.4, decisions of
// 2026-10-27), and reading a closed period from its snapshot.
//
// Closing freezes one consistent state in ONE transaction, with the period locked (writes in the period
// wait for it, and fail afterwards — database guard): a last recalculation, then per assessment the
// position (id, PCODE, title), its structure (home unit path and the grading chain unit1..3 — both, and
// whether they differ), its curation head and KK on the day of closing, the answers and the engine input,
// headcount and budget, the result and breakdown; and for the period the methodology, its labels, the
// population and the grade table it produced. Reports of a closed or archived period read only this.
//
// Reopening (administrator, with a reason): ARCHIVED → CLOSED, CLOSED → ACTIVE (when no other period is
// active). The snapshot stays as history (current = false); closing again makes a new one.

import type { Prisma } from '@prisma/client';
import { db, num } from './db';
import { audit, type AuditUser } from './audit';
import { loadModel, RuleError } from './model-repo';
import { positionInclude, recalculate, toPositionInput } from './evaluation';
import { getActivePeriod, type PeriodRef } from './periods';
import { labelMaps } from './display-labels';
import { consistencyReport } from '@/core/consistency';
import { curationAt, day } from '@/core/curation';
import { businessDate } from '@/core/business-day';
import type { ModelDefinition, PositionInput } from '@/engine/types';

type Tx = Prisma.TransactionClient;
export const FROZEN = ['CLOSED', 'ARCHIVED'];
export const isFrozen = (p: { status: string }) => FROZEN.includes(p.status);

async function lockPeriod(tx: Tx, companyId: number, periodId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`period:${companyId}`}))`;
  await tx.$queryRaw`SELECT "id" FROM "EvaluationPeriod" WHERE "id" = ${periodId} FOR UPDATE`;
}

export interface RowContext {
  title: string; titleDetail: string;
  unitPath: { id: number; code: string | null; name: string; type: string }[];
  chain: { level: number; id: number | null; name: string; type: string }[];
  chainDiffers: boolean;
  curation: { headId: number; code: string; employeeId: number; name: string; assignmentId: number; direct: boolean; fromUnitId: number } | null;
  answers: Record<string, string | null>;
  input: PositionInput | null;
  positionCategory: string; jobFamily: string; jobFamilyGroup: string; categoryL1: string; categoryL2: string;
}

/** ACTIVE → CLOSED with the snapshot. */
export async function closePeriod(companyId: number, periodId: number, user: AuditUser) {
  return db.$transaction(async (tx) => {
    await lockPeriod(tx, companyId, periodId);
    const p = await tx.evaluationPeriod.findFirst({ where: { id: periodId, companyId } });
    if (!p) throw new RuleError('Evaluation period not found.');
    if (p.status !== 'ACTIVE' || !p.modelVersionId) throw new RuleError('Only the active period can be closed.');
    // the last calculation, in the state that is frozen now
    const calc = await recalculate(p, tx);
    const model = await loadModel(p.modelVersionId, tx);
    const version = await tx.modelVersion.findUniqueOrThrow({ where: { id: p.modelVersionId } });
    const asOf = await businessDate(tx, companyId);
    const [assessments, units, heads, structure, labelsAz, labelsEn] = await Promise.all([
      tx.assessment.findMany({ where: { periodId }, include: { inputs: true, result: true, position: { include: positionInclude } } }),
      tx.orgUnit.findMany({ where: { companyId }, select: { id: true, parentId: true, code: true, name: true, type: true } }),
      tx.curationHead.findMany({ where: { companyId }, include: { employee: { select: { fullName: true } } } }),
      consistencyReport(companyId, null),
      labelMaps(p.modelVersionId, 'az'), labelMaps(p.modelVersionId, 'en'),
    ]);
    const curation = await curationAt(tx, companyId, asOf);
    const unitById = new Map(units.map((u) => [u.id, u]));
    const pathOf = (id: number | null) => { const out: RowContext['unitPath'] = []; for (let u = id !== null ? unitById.get(id) : undefined, g = 0; u && g < 50; u = u.parentId !== null ? unitById.get(u.parentId) : undefined, g++) out.unshift({ id: u.id, code: u.code, name: u.name, type: u.type }); return out; };
    const differs = new Set(structure.filter((i) => i.relation === 'structure').map((i) => i.id));
    const population = new Set(calc.out.results.map((r) => r.key));
    const rows: Prisma.PeriodSnapshotRowCreateManyInput[] = assessments.map((a) => {
      const pos = a.position;
      const answers = Object.fromEntries(a.inputs.map((i) => [i.factorCode, i.value]));
      let input: PositionInput | null = null;
      try { input = toPositionInput(pos, answers, { allowConflicts: true }); } catch { input = null; }
      const cur = pos.orgUnitId !== null ? curation.get(pos.orgUnitId) : undefined;
      const head = cur ? heads.find((h) => h.id === cur.headId) : undefined;
      const inPopulation = a.status === 'COMPLETED' && pos.active && population.has(pos.pcode);
      const context: RowContext = {
        title: pos.title, titleDetail: pos.titleDetail,
        unitPath: pathOf(pos.orgUnitId),
        chain: ([1, 2, 3] as const).map((l) => { const id = pos[`unit${l}Id` as 'unit1Id']; const u = id !== null ? unitById.get(id) : undefined; return { level: l, id, name: u?.name ?? '', type: u?.type ?? '' }; }),
        chainDiffers: differs.has(pos.id),
        curation: cur && head ? { headId: head.id, code: head.code, employeeId: head.employeeId, name: head.employee.fullName, assignmentId: cur.assignmentId, direct: cur.direct, fromUnitId: cur.fromUnitId } : null,
        answers, input,
        positionCategory: pos.positionCategory, jobFamily: pos.jobFamily, jobFamilyGroup: pos.jobFamilyGroup, categoryL1: pos.categoryL1, categoryL2: pos.categoryL2,
      };
      const r = inPopulation ? a.result : null;
      return {
        snapshotId: 0, assessmentId: a.id, positionId: pos.id, pcode: pos.pcode, title: pos.titleDetail || pos.title, positionActive: pos.active,
        assessmentStatus: a.status, inPopulation, orgUnitId: pos.orgUnitId, unit1Id: pos.unit1Id, unit2Id: pos.unit2Id, unit3Id: pos.unit3Id,
        curationHeadId: head?.id ?? null, kk: head?.code ?? '00', headcount: pos.headcount, currentBudget: pos.currentBudget, marketMin: pos.marketMin, marketMax: pos.marketMax,
        totalScore: r?.totalScore ?? null, totalPct: r?.totalPct ?? null, grade: r?.grade ?? null, salaryMin: r?.salaryMin ?? null, salaryMid: r?.salaryMid ?? null, salaryMax: r?.salaryMax ?? null,
        breakdown: r?.breakdown ?? null, warnings: r?.warnings ?? '[]', context: JSON.stringify(context),
      };
    });
    const notes = [
      'The grading attributes come from the grading chain (Structure 1–3) of each position; the home unit path is stored next to it.',
      ...(differs.size ? [`${differs.size} position(s) have a structure chain that differs from the tree: ${assessments.filter((a) => differs.has(a.position.id)).map((a) => a.position.pcode).join(', ')}. Both are kept; nothing was corrected.`] : []),
      `Curation heads and names as on ${day(asOf)}.`,
    ];
    const last = await tx.periodSnapshot.aggregate({ where: { periodId }, _max: { closeNo: true } });
    const snap = await tx.periodSnapshot.create({ data: {
      companyId, periodId, closeNo: (last._max.closeNo ?? 0) + 1, closedBy: user.name, asOf,
      modelVersionId: version.id, versionName: version.name, model: JSON.stringify(model), labels: JSON.stringify({ az: labelsAz, en: labelsEn }),
      maxScore: String(calc.out.maxScore), gradeTable: JSON.stringify(calc.out.gradeTable), populationCount: calc.positions, notes: JSON.stringify(notes),
    } });
    await tx.periodSnapshotRow.createMany({ data: rows.map((r) => ({ ...r, snapshotId: snap.id })) });
    await tx.evaluationPeriod.update({ where: { id: periodId }, data: { status: 'CLOSED', closedAt: new Date(), closedBy: user.name } });
    await audit(user, { action: 'PERIOD_CLOSE', entity: 'Evaluation period', entityLabel: p.name, entityId: String(periodId), field: 'status', oldValue: 'ACTIVE', newValue: `CLOSED · snapshot ${snap.closeNo}: ${rows.length} assessments, population ${calc.positions}, highest score ${calc.out.maxScore}`, modelVersionId: version.id, moduleCode: 'grading', companyId }, tx);
    return snap;
  }, { timeout: 300000, maxWait: 20000 });
}

/** CLOSED → ARCHIVED: kept and readable, never chosen by itself. */
export async function archivePeriod(companyId: number, periodId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    await lockPeriod(tx, companyId, periodId);
    const p = await tx.evaluationPeriod.findFirst({ where: { id: periodId, companyId } });
    if (!p) throw new RuleError('Evaluation period not found.');
    if (p.status !== 'CLOSED') throw new RuleError('Only a closed period can be archived.');
    await tx.evaluationPeriod.update({ where: { id: periodId }, data: { status: 'ARCHIVED', archivedAt: new Date(), archivedBy: user.name } });
    await audit(user, { action: 'PERIOD_ARCHIVE', entity: 'Evaluation period', entityLabel: p.name, entityId: String(periodId), field: 'status', oldValue: 'CLOSED', newValue: 'ARCHIVED', moduleCode: 'grading', companyId }, tx);
  });
}

/** One step back (decision of 2026-10-27): ARCHIVED → CLOSED, or CLOSED → ACTIVE; administrator, with a reason. */
export async function reopenPeriod(companyId: number, periodId: number, reason: string, user: AuditUser & { role?: string }) {
  const why = reason.trim();
  if (!why) throw new RuleError('Give the reason for reopening.');
  await db.$transaction(async (tx) => {
    await lockPeriod(tx, companyId, periodId);
    const p = await tx.evaluationPeriod.findFirst({ where: { id: periodId, companyId } });
    if (!p) throw new RuleError('Evaluation period not found.');
    if (p.status === 'ARCHIVED') {
      await tx.evaluationPeriod.update({ where: { id: periodId }, data: { status: 'CLOSED', archivedAt: null, archivedBy: null, reopenedAt: new Date(), reopenedBy: user.name } });
      await audit(user, { action: 'PERIOD_UNARCHIVE', entity: 'Evaluation period', entityLabel: p.name, entityId: String(periodId), field: 'status', oldValue: 'ARCHIVED', newValue: `CLOSED · reason: ${why}`, moduleCode: 'grading', companyId }, tx);
      return;
    }
    if (p.status !== 'CLOSED') throw new RuleError('Only a closed or archived period can be reopened.');
    const active = await getActivePeriod(tx, companyId);
    if (active) throw new RuleError(`Another period is active: "${active.name}". Close it first; there is one active period at a time.`);
    const v = p.modelVersionId ? await tx.modelVersion.findUnique({ where: { id: p.modelVersionId } }) : null;
    if (!v || v.status === 'DRAFT') throw new RuleError('The methodology version of the period is not available.');
    // the snapshot stays as history; a new close makes the next one
    await tx.periodSnapshot.updateMany({ where: { periodId, current: true }, data: { current: false } });
    await tx.evaluationPeriod.update({ where: { id: periodId }, data: { status: 'ACTIVE', closedAt: null, closedBy: null, reopenedAt: new Date(), reopenedBy: user.name } });
    await audit(user, { action: 'PERIOD_REOPEN', entity: 'Evaluation period', entityLabel: p.name, entityId: String(periodId), field: 'status', oldValue: 'CLOSED', newValue: `ACTIVE · reason: ${why}`, modelVersionId: p.modelVersionId, moduleCode: 'grading', companyId }, tx);
  });
}

// ───────────────────────────── reading a frozen period

export async function currentSnapshot(periodId: number) {
  return db.periodSnapshot.findFirst({ where: { periodId, current: true }, include: { rows: true } });
}

export type SnapshotRow = Prisma.PeriodSnapshotRowGetPayload<object> & { ctx: RowContext };

/** The rows of a frozen period that were part of its population, in a stable order; null without a snapshot. */
export async function frozenRows(period: PeriodRef) {
  const snap = await currentSnapshot(period.id);
  if (!snap) return null;
  const rows = snap.rows.map((r) => ({ ...r, ctx: JSON.parse(r.context) as RowContext }));
  rows.sort((a, b) => a.positionId - b.positionId);
  return { snapshot: { ...snap, rows: undefined, model: JSON.parse(snap.model) as ModelDefinition, labels: JSON.parse(snap.labels) as { az: Awaited<ReturnType<typeof labelMaps>>; en: Awaited<ReturnType<typeof labelMaps>> }, notes: JSON.parse(snap.notes) as string[], maxScore: num(snap.maxScore) }, rows };
}

