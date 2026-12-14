// The structure scope of competency results by the units recorded with each assessment at its creation (docs/12
// §7.9; migration 20261102120000). A closed or archived period is read only through these: the user's CURRENT grants
// over the RECORDED units, never today's tree. An assessment without recorded units (created before they were kept)
// is outside every structure scope — nothing is widened for a restricted user; company-wide access (scope null) sees it.

import type { Prisma } from '@prisma/client';
import { db, type Tx } from '@/server/db';
import { inScope, positionWhere, type Scope } from '@/server/scope';

type Client = Tx | typeof db;
export const FROZEN_STATUSES = ['CLOSED', 'ARCHIVED'];
type Recorded = { scopeRecordedAt: Date | null; homeUnitId: number | null; unitPathIds: number[] };
/** The structure scope over the recorded units: a grant with its children covers the units under it at creation. */
export function recordedScopeWhere(scope: Scope): Prisma.CompetencyAssessmentWhereInput {
  if (!scope) return {};
  const or = scope.grants.map((g): Prisma.CompetencyAssessmentWhereInput => (g.includeChildren ? { unitPathIds: { has: g.unitId } } : { homeUnitId: g.unitId }));
  return { scopeRecordedAt: { not: null }, OR: or.length ? or : [{ id: -1 }] };
}
export function inRecordedScope(scope: Scope, a: Recorded): boolean {
  if (!scope) return true;
  if (!a.scopeRecordedAt) return false;
  return scope.grants.some((g) => (g.includeChildren ? a.unitPathIds.includes(g.unitId) : a.homeUnitId === g.unitId));
}
/** How many results of a period a structure-scoped user does not see because their units were not recorded. */
export async function unrecordedCount(client: Client, companyId: number, scope: Scope, periodId: number) {
  return scope ? client.competencyAssessment.count({ where: { companyId, periodId, scopeRecordedAt: null } }) : 0;
}

/**
 * The scope rule of an assessment by its period: an active period is worked on with today's structure (G2: the
 * position's live units); a closed or archived one is read by the recorded units.
 */
export const assessmentScopeWhere = (scope: Scope, periodStatus: string): Prisma.CompetencyAssessmentWhereInput =>
  (FROZEN_STATUSES.includes(periodStatus) ? recordedScopeWhere(scope) : { position: positionWhere(scope) });
export const assessmentInScope = (scope: Scope, periodStatus: string, a: Recorded & { position: { unit1Id: number | null; unit2Id: number | null; unit3Id: number | null } }) =>
  (FROZEN_STATUSES.includes(periodStatus) ? inRecordedScope(scope, a) : inScope(scope, a.position));
