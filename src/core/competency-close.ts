// Competency periods, stage G3.1 (docs/12 §7): the close summary, closing and archiving. A period closes only when no
// assessment is open (draft, submitted, returned) — nothing is completed with 0 or cancelled silently, and closing
// publishes nothing. The assessments already are the snapshot of the period (G2): closing writes only what that
// snapshot lacks and can still be renamed (model and scale names, the display rule) and the counts, in one
// transaction that holds the period row; the database guards (migration 20261102100000) then freeze the period. In a
// CLOSED period the one step left is publishing a completed result; archiving freezes that too, after HR confirms how
// many results stay unpublished.

import { createHash } from 'node:crypto';
import { db, type Tx } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { positionWhere, type Scope } from '@/server/scope';
import { businessDay } from './business-day';
import { CoreError } from './lookups';
import { ratersOf } from './competency-periods';

type Client = Tx | typeof db;
const OPEN = ['DRAFT', 'SUBMITTED', 'RETURNED'];
export const STATUS_ORDER = ['DRAFT', 'SUBMITTED', 'RETURNED', 'COMPLETED', 'PUBLISHED', 'CANCELLED'] as const;
/** How the final score is shown (competency-score.ts): exact sums kept, the division rounded once. */
export const DISPLAY_RULE = { decimals: 2, rounding: 'HALF_AWAY_FROM_ZERO' } as const;

export interface CloseCounts {
  participants: number; cancelled: number; byStatus: Record<string, number>;
  open: number; blocked: number; withScore: number; unpublished: number;
}
/** What closing wrote (CompetencyPeriod.closeSummary): what the snapshot lacks, "as at closing". */
export interface CloseSummary {
  closedOn: string; counts: CloseCounts; display: typeof DISPLAY_RULE;
  model: { id: number; code: string; nameAz: string; nameEn: string; versionId: number; versionNo: number; weighted: boolean; raters: string[]; requireAllAnswers: boolean; commentRequired: boolean };
  scales: { versionId: number; versionNo: number; scaleId: number; code: string; nameAz: string; nameEn: string }[];
}
export interface ArchiveSummary { archivedOn: string; unpublished: number }
export const closeSummaryOf = (p: { closeSummary: string | null }): CloseSummary | null => (p.closeSummary ? JSON.parse(p.closeSummary) as CloseSummary : null);
export const archiveSummaryOf = (p: { archiveSummary: string | null }): ArchiveSummary | null => (p.archiveSummary ? JSON.parse(p.archiveSummary) as ArchiveSummary : null);

/** The counts of the whole period (closing concerns every assessment, not only those in the user's scope). */
async function countsOf(client: Client, periodId: number): Promise<CloseCounts> {
  const [groups, blocked, withScore] = await Promise.all([
    client.competencyAssessment.groupBy({ by: ['status'], where: { periodId }, _count: { _all: true } }),
    client.competencyAssessment.count({ where: { periodId, status: { in: OPEN }, raterUserId: null } }),
    client.competencyAssessment.count({ where: { periodId, status: { not: 'CANCELLED' }, finalScore: { not: null } } }),
  ]);
  const byStatus = Object.fromEntries(STATUS_ORDER.map((s) => [s, groups.find((g) => g.status === s)?._count._all ?? 0]));
  const total = Object.values(byStatus).reduce((n, v) => n + v, 0);
  return { participants: total - byStatus.CANCELLED, cancelled: byStatus.CANCELLED, byStatus, open: OPEN.reduce((n, s) => n + byStatus[s], 0), blocked, withScore, unpublished: byStatus.COMPLETED };
}
const stampOf = (c: unknown) => createHash('sha256').update(JSON.stringify(c)).digest('hex').slice(0, 16);
/** What archiving rests on: the counts and exactly which completed results stay unpublished. */
async function archiveStampOf(client: Client, periodId: number, counts: CloseCounts) {
  const unpublished = await client.competencyAssessment.findMany({ where: { periodId, status: 'COMPLETED' }, orderBy: { id: 'asc' }, select: { id: true } });
  return stampOf(['archive', counts, unpublished.map((a) => a.id)]);
}

export interface ClosePreview {
  period: { id: number; name: string; status: string };
  counts: CloseCounts; stamp: string; canClose: boolean;
  /** for archiving a closed period: changes when a result is published after this preview */
  archiveStamp: string;
  /** open assessments in the user's scope (at most 50) and how many open ones are outside it */
  openRows: { id: number; employeeNo: string; employeeName: string; pcode: string; status: string; noRater: boolean }[];
  openOutsideScope: number;
}

/** What closing would find (reads only). */
export async function closePreview(client: Client, companyId: number, scope: Scope, periodId: number): Promise<ClosePreview> {
  const p = await client.competencyPeriod.findFirst({ where: { id: periodId, companyId } });
  if (!p) throw new CoreError('The period was not found.');
  const counts = await countsOf(client, p.id);
  const where = { periodId: p.id, status: { in: OPEN }, position: positionWhere(scope) };
  const [rows, inScope] = await Promise.all([
    client.competencyAssessment.findMany({ where, orderBy: [{ status: 'asc' }, { employeeName: 'asc' }, { id: 'asc' }], take: 50, select: { id: true, employeeNo: true, employeeName: true, pcode: true, status: true, raterUserId: true } }),
    client.competencyAssessment.count({ where }),
  ]);
  return {
    period: { id: p.id, name: p.name, status: p.status }, counts, stamp: stampOf(counts), canClose: p.status === 'ACTIVE' && counts.open === 0, archiveStamp: await archiveStampOf(client, p.id, counts),
    openRows: rows.map((r) => ({ id: r.id, employeeNo: r.employeeNo, employeeName: r.employeeName, pcode: r.pcode, status: r.status, noRater: r.raterUserId === null })),
    openOutsideScope: counts.open - inScope,
  };
}

/**
 * Closes an active period, in one transaction holding the period row (a save, submit or review that is under way
 * finishes first and is counted; one that comes later is refused by its own lock). Refused while any assessment is
 * open, or when the counts changed since HR looked at them (the stamp).
 */
export async function closePeriod(companyId: number, periodId: number, stamp: string, user: AuditUser) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CompetencyPeriod" WHERE "id" = ${periodId} AND "companyId" = ${companyId} FOR UPDATE`;
    const p = await tx.competencyPeriod.findFirst({ where: { id: periodId, companyId }, include: { modelVersion: { include: { model: true } } } });
    if (!p) throw new CoreError('The period was not found.');
    if (p.status !== 'ACTIVE') throw new CoreError('Only an active period is closed.');
    const counts = await countsOf(tx, p.id);
    if (counts.open) throw new CoreError(counts.open === 1 ? 'One assessment is not complete (draft, submitted or returned): complete it or cancel it with a reason before closing.' : `${counts.open} assessments are not complete (draft, submitted or returned): complete them or cancel them with a reason before closing.`);
    if (stampOf(counts) !== stamp) throw new CoreError('The assessments of the period changed since the check. Check the summary again before closing.');
    const versions = await tx.competencyAssessment.findMany({ where: { periodId: p.id, status: { not: 'CANCELLED' } }, distinct: ['scaleVersionId'], select: { scaleVersionId: true } });
    const scales = await tx.competencyScaleVersion.findMany({ where: { id: { in: versions.map((v) => v.scaleVersionId) } }, include: { scale: true }, orderBy: { id: 'asc' } });
    const mv = p.modelVersion;
    const summary: CloseSummary = {
      closedOn: await businessDay(tx, companyId), counts, display: DISPLAY_RULE,
      model: { id: mv.model.id, code: mv.model.code, nameAz: mv.model.nameAz, nameEn: mv.model.nameEn, versionId: mv.id, versionNo: mv.no, weighted: mv.weighted, raters: ratersOf(mv), requireAllAnswers: mv.requireAllAnswers, commentRequired: mv.commentRequired },
      scales: scales.map((v) => ({ versionId: v.id, versionNo: v.no, scaleId: v.scaleId, code: v.scale.code, nameAz: v.scale.nameAz, nameEn: v.scale.nameEn })),
    };
    await tx.competencyPeriod.update({ where: { id: p.id }, data: { status: 'CLOSED', closedAt: new Date(), closedBy: user.name, closeSummary: JSON.stringify(summary) } });
    await audit(user, { action: 'CLOSE', entity: 'Competency period', entityLabel: p.name, entityId: String(p.id), oldValue: 'ACTIVE', newValue: 'CLOSED', newValueJson: { counts },
      description: counts.unpublished ? `${counts.unpublished} completed result(s) stay unpublished; they are published only by an explicit HR step` : null, moduleCode: 'competency' }, tx);
    return summary;
  });
}

/**
 * Archives a closed period: from then on nothing of it changes, publication included. HR confirms what the preview
 * showed — which completed results stay unpublished (the employee does not see them). The transaction holds the period
 * row, so a publication under way finishes first (and the stamp no longer matches: refused, HR looks again) and one
 * that comes later waits and is refused as archived. An old confirmation is never applied silently.
 */
export async function archivePeriod(companyId: number, periodId: number, stamp: string, user: AuditUser) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CompetencyPeriod" WHERE "id" = ${periodId} AND "companyId" = ${companyId} FOR UPDATE`;
    const p = await tx.competencyPeriod.findFirst({ where: { id: periodId, companyId } });
    if (!p) throw new CoreError('The period was not found.');
    if (p.status !== 'CLOSED') throw new CoreError('Only a closed period is archived.');
    const counts = await countsOf(tx, p.id);
    if ((await archiveStampOf(tx, p.id, counts)) !== stamp) throw new CoreError('The results of the period changed since the check (a result may have been published). Check the summary again before archiving.');
    const unpublished = counts.unpublished;
    const summary: ArchiveSummary = { archivedOn: await businessDay(tx, companyId), unpublished };
    await tx.competencyPeriod.update({ where: { id: p.id }, data: { status: 'ARCHIVED', archivedAt: new Date(), archivedBy: user.name, archiveSummary: JSON.stringify(summary) } });
    await audit(user, { action: 'ARCHIVE', entity: 'Competency period', entityLabel: p.name, entityId: String(p.id), oldValue: 'CLOSED', newValue: 'ARCHIVED',
      description: unpublished ? `${unpublished} completed result(s) stay unpublished in the archive (confirmed)` : null, moduleCode: 'competency' }, tx);
    return summary;
  });
}
