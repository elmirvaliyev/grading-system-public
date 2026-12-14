// Competency periods, stage G3.2 (docs/12 §7.3): the archive — closed and archived periods, their participants and
// each result, read only. Everything shown comes from the assessment snapshot (G2) and the close summary; today's
// names, PCODEs, positions, structure and profiles are never read in their place.
// Access (docs/12 §7.9): competency:participants VIEW, checked on every request, and the user's CURRENT structure
// grants applied to the units RECORDED with the assessment when it was created (homeUnitId, unitPathIds) — not to
// today's tree, so a later move of the employee, position or unit changes nothing, and a revoked grant ends access.
// An assessment created before the units were recorded (scopeRecordedAt NULL) is not visible under a structure scope:
// there is no reliable record to place it, and today's structure is not taken for one. Company-wide access (no
// structure scope: Administrator, HR) sees every result of the company. Being a past rater gives no access here.

import type { Prisma } from '@prisma/client';
import { db, type Tx } from '@/server/db';
import type { Scope } from '@/server/scope';
import { recordedScopeWhere, inRecordedScope } from './competency-scope';
export { recordedScopeWhere, inRecordedScope, unrecordedCount } from './competency-scope';
import { closeSummaryOf, archiveSummaryOf } from './competency-close';
import { levelsOf } from './competency-assessments';

type Client = Tx | typeof db;
export const ARCHIVE_STATUSES = ['CLOSED', 'ARCHIVED'];
export const ARCHIVE_PAGE = 50;

export interface ArchiveFilter { q?: string; status?: string }

/** Closed and archived periods of the company, newest first, paged in the database. */
export async function archivePeriods(client: Client, companyId: number, filter: ArchiveFilter, page: number) {
  const where: Prisma.CompetencyPeriodWhereInput = { companyId, status: ARCHIVE_STATUSES.includes(filter.status ?? '') ? filter.status : { in: ARCHIVE_STATUSES },
    ...(filter.q?.trim() ? { name: { contains: filter.q.trim(), mode: 'insensitive' as const } } : {}) };
  const total = await client.competencyPeriod.count({ where });
  const pages = Math.max(1, Math.ceil(total / ARCHIVE_PAGE));
  const current = Math.min(Math.max(1, page || 1), pages);
  const rows = await client.competencyPeriod.findMany({ where, orderBy: [{ endDate: 'desc' }, { id: 'desc' }], skip: (current - 1) * ARCHIVE_PAGE, take: ARCHIVE_PAGE });
  return { total, pages, current, rows: rows.map((p) => ({ ...p, summary: closeSummaryOf(p), archive: archiveSummaryOf(p) })) };
}

/** One period of the archive (null when it is not closed or archived, or not the company's). */
export async function archivedPeriod(client: Client, companyId: number, id: number) {
  const p = await client.competencyPeriod.findFirst({ where: { id, companyId, status: { in: ARCHIVE_STATUSES } } });
  return p ? { ...p, summary: closeSummaryOf(p)!, archive: archiveSummaryOf(p) } : null;
}

/** The participants of an archived period that the user may see, with the screen's filter (the export uses the same). */
export function archiveRowsWhere(companyId: number, scope: Scope, periodId: number, filter: ArchiveFilter): Prisma.CompetencyAssessmentWhereInput {
  const like = { contains: filter.q?.trim() ?? '', mode: 'insensitive' as const };
  return { AND: [
    { companyId, periodId, period: { status: { in: ARCHIVE_STATUSES } } }, recordedScopeWhere(scope),
    filter.status ? { status: filter.status } : {},
    filter.q?.trim() ? { OR: [{ employeeNo: like }, { employeeName: like }, { pcode: like }, { positionTitle: like }] } : {},
  ] };
}

export async function archiveRows(client: Client, companyId: number, scope: Scope, periodId: number, filter: ArchiveFilter, page: number) {
  const where = archiveRowsWhere(companyId, scope, periodId, filter);
  const [total, byStatus] = await Promise.all([client.competencyAssessment.count({ where }), client.competencyAssessment.groupBy({ by: ['status'], where: archiveRowsWhere(companyId, scope, periodId, {}), _count: { _all: true } })]);
  const pages = Math.max(1, Math.ceil(total / ARCHIVE_PAGE));
  const current = Math.min(Math.max(1, page || 1), pages);
  const rows = await client.competencyAssessment.findMany({ where, orderBy: [{ employeeName: 'asc' }, { id: 'asc' }], skip: (current - 1) * ARCHIVE_PAGE, take: ARCHIVE_PAGE,
    include: { raters: { where: { endedAt: null }, select: { userName: true } } } });
  return { total, pages, current, rows, byStatus: Object.fromEntries(byStatus.map((s) => [s.status, s._count._all])) as Record<string, number> };
}

/** One result of an archived period, as recorded: lines, current answers with their authors, raters, status history. */
export async function archivedAssessment(client: Client, companyId: number, scope: Scope, periodId: number, id: number) {
  const a = await client.competencyAssessment.findFirst({
    where: { id, periodId, companyId, period: { status: { in: ARCHIVE_STATUSES } } },
    include: {
      profile: { select: { no: true } },
      items: { where: { supersededAt: null }, orderBy: { sortOrder: 'asc' }, include: { answers: { where: { current: true } } } },
      raters: { orderBy: { assignedAt: 'asc' } }, events: { orderBy: { at: 'asc' } },
    },
  });
  if (!a || !inRecordedScope(scope, a)) return null;
  return { ...a, levels: levelsOf(a) };
}
