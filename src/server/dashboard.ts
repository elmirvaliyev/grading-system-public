// The figures of the dashboard: an overview of the HR platform, not of grading alone. Each figure is read only
// when the user may open the page it belongs to (the same rule as the menu: permission level of the route and
// VIEW on its resource), within the user's structure scope. Counts and sums come from aggregate queries; no list
// is loaded to be counted. Grading is a section of its own and needs no active period for the rest to show.

import { db } from './db';
import { allowed, type SessionUser } from './auth';
import { positionWhere, type Scope } from './scope';
import { getActivePeriod } from './periods';
import { levelsOfRoute, moduleRes, routeResource } from '@/platform/permissions';
import { employeeWhere } from '@/core/employees';
import { qualityReport } from '@/core/quality';
import { activeStructureVersion } from '@/core/structure-versions';
import { businessDate } from '@/core/business-day';

/** May the user open this route? The rule requireUser() applies to the page itself. */
export async function mayOpen(user: SessionUser, route: string) {
  const levels = levelsOfRoute(route);
  if (levels && !levels.includes(user.role)) return false;
  const res = routeResource(route);
  return !res || allowed(res.resource, 'VIEW', res.parent);
}

export const QUICK_LINKS = ['/structures', '/positions', '/core/employees', '/structures/versions', '/grading/periods', '/import'] as const;

export async function dashboardData(user: SessionUser, scope: Scope) {
  const companyId = user.companyId ?? 1;
  const [employees, positions, structure, versions, quality, grading, ...links] = await Promise.all([
    mayOpen(user, '/core/employees'), mayOpen(user, '/positions'), mayOpen(user, '/structures'), mayOpen(user, '/structures/versions'),
    mayOpen(user, '/core/data-quality'), allowed(moduleRes('grading'), 'VIEW'), ...QUICK_LINKS.map((r) => mayOpen(user, r)),
  ]);
  const pos = { AND: [{ companyId, deletedAt: null, active: true }, positionWhere(scope)] };
  const today = await businessDate(db, companyId); // assignments start on a day of the company's calendar

  const [employeeCount, positionAgg, unitCount, primaryByPosition, version, draft, issues, period, frozenPeriods] = await Promise.all([
    employees ? db.employee.count({ where: { AND: [employeeWhere(companyId, scope), { active: true }] } }) : null,
    positions ? db.position.aggregate({ where: pos, _count: { _all: true }, _sum: { headcount: true } }) : null,
    structure ? db.orgUnit.count({ where: { companyId, deletedAt: null, active: true, ...(scope ? { id: { in: [...scope.unitIds] } } : {}) } }) : null,
    // vacancies: per active position, its headcount minus the employees whose current primary assignment it is (never below 0)
    positions && employees ? db.employeeAssignment.groupBy({ by: ['positionId'], where: { companyId, status: 'ACTIVE', isPrimary: true, startDate: { lte: today }, position: pos }, _count: { _all: true } }) : null,
    structure ? activeStructureVersion(companyId) : null,
    versions ? db.structureVersion.findFirst({ where: { companyId, status: 'DRAFT' } }) : null,
    quality ? qualityReport(companyId, scope) : null,
    grading ? getActivePeriod(db, companyId) : null,
    grading ? db.evaluationPeriod.count({ where: { companyId, domain: 'GRADING', status: { in: ['CLOSED', 'ARCHIVED'] } } }) : null,
  ]);

  let vacancies: number | null = null;
  if (primaryByPosition && positionAgg) {
    const taken = new Map(primaryByPosition.map((g) => [g.positionId, g._count._all]));
    const heads = await db.position.findMany({ where: { ...pos, id: { in: [...taken.keys()] } }, select: { id: true, headcount: true } });
    const filled = heads.reduce((n, p) => n + Math.min(p.headcount, taken.get(p.id) ?? 0), 0);
    vacancies = Math.max(0, (positionAgg._sum.headcount ?? 0) - filled);
  }

  return {
    employees: employeeCount,
    positions: positionAgg ? positionAgg._count._all : null,
    headcount: positionAgg ? positionAgg._sum.headcount ?? 0 : null,
    vacancies,
    units: unitCount,
    version: version ? { id: version.id, name: version.name, effectiveFrom: version.effectiveFrom } : null,
    // an open draft: its readiness is NOT computed here (the activation check compares the whole live structure, its
    // codes and assignments — too heavy for every visit of the dashboard); the card links to that check
    draft: draft ? { id: draft.id, name: draft.name, effectiveFrom: draft.effectiveFrom } : null,
    seeVersions: versions,
    quality: issues ? { problems: issues.filter((i) => i.severity !== 'info').reduce((n, i) => n + i.count, 0), errors: issues.filter((i) => i.severity === 'error').reduce((n, i) => n + i.count, 0) } : null,
    grading: grading ? { period, frozenPeriods: frozenPeriods ?? 0 } : null,
    links: Object.fromEntries(QUICK_LINKS.map((r, i) => [r, links[i]])) as Record<(typeof QUICK_LINKS)[number], boolean>,
  };
}
