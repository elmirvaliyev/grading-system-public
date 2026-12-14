// Competency periods, stage G3.3 (docs/12 §7.5): the comparison of closed and archived periods, read only, from the
// snapshots. Rows are matched by stable ids only — the employee, the assessed position and the kind of assignment
// (primary/additional are never mixed) — not the assignment record: a new EmployeeAssignment row for the same employee
// on the same position and kind continues the same row. When one period holds several results of the same employee,
// position and kind (e.g. two additional assignments on one position), nothing is matched at random: that period's
// cell stays empty with the reason. Competencies are matched by their id. An employee whose position changed gets a row per
// position, marked; a new position is never taken as the continuation of the old one. A difference of final scores is
// shown only when both sides rest on the same scale version, weighting mode, competency set and weights — the same
// model version alone is not enough — and a level difference only on the same scale version; otherwise the reasons
// are given and no difference is computed. No percentage conversion, result group or "growth/decline" label is made.

import type { Prisma } from '@prisma/client';
import { db, type Tx } from '@/server/db';
import type { Scope } from '@/server/scope';
import { recordedScopeWhere } from './competency-scope';
import { CoreError } from './lookups';
import { ARCHIVE_STATUSES } from './competency-archive';
import { closeSummaryOf } from './competency-close';
import { difference, divideRounded } from './competency-score';

type Client = Tx | typeof db;
export const COMPARE_PAGE = 25;
/** results that have a final score after HR review */
const RESULT_STATUSES = ['COMPLETED', 'PUBLISHED'];

export type NotComparable = 'SCALE_VERSION' | 'WEIGHTING' | 'COMPETENCIES' | 'WEIGHTS';
export type Change = 'POSITION_RECORD' | 'PROFILE' | 'MODEL' | 'SCALE' | 'WEIGHTS' | 'RATER';

export interface ComparePeriod { id: number; name: string; startDate: Date; endDate: Date; status: string; modelCode: string; modelVersionNo: number }
export interface CompareItem { competencyId: number; code: string; nameAz: string; nameEn: string; required: string; weight: string; score: string | null }
export interface CompareCell {
  periodId: number; assessmentId: number; status: string; finalScore: string | null; pcode: string; positionTitle: string;
  profileNo: number; modelVersionId: number; scaleVersionId: number; scaleLabel: string; weighted: boolean; rater: string | null; items: CompareItem[];
}
export interface CompareStep {
  fromPeriodId: number; toPeriodId: number;
  scoreDelta: string | null; notComparable: NotComparable[]; changes: Change[];
  added: string[]; removed: string[];
  competencies: { competencyId: number; code: string; requiredFrom: string; requiredTo: string; scoreFrom: string | null; scoreTo: string | null; levelDelta: string | null; reason: 'SCALE_VERSION' | 'NO_ANSWER' | null }[];
}
export interface CompareRow {
  employeeId: number; employeeNo: string; employeeName: string; positionId: number; isPrimary: boolean;
  /** the position as recorded (first result of the row) */
  pcode: string; positionTitle: string;
  /** this employee has rows for another position of the same assignment kind in the selected periods */
  positionChanged: { pcode: string; positionTitle: string }[];
  /** periods with several results for this employee, position and kind: not matched, left empty */
  ambiguous: { periodId: number; count: number }[];
  cells: (CompareCell | null)[]; steps: CompareStep[];
}

export interface CompareInput { periodIds: number[]; q?: string }

/** The selected periods: two or more closed or archived periods of the company, in time order. */
export async function comparePeriods(client: Client, companyId: number, ids: number[]): Promise<ComparePeriod[]> {
  const unique = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
  if (unique.length < 2) throw new CoreError('Choose at least two closed or archived periods.');
  if (unique.length > 6) throw new CoreError('Compare at most six periods at a time.');
  const rows = await client.competencyPeriod.findMany({ where: { id: { in: unique }, companyId, status: { in: ARCHIVE_STATUSES } }, orderBy: [{ endDate: 'asc' }, { id: 'asc' }] });
  if (rows.length !== unique.length) throw new CoreError('Only closed or archived periods are compared.');
  return rows.map((p) => { const s = closeSummaryOf(p)!; return { id: p.id, name: p.name, startDate: p.startDate, endDate: p.endDate, status: p.status, modelCode: s.model.code, modelVersionNo: s.model.versionNo }; });
}

const resultsWhere = (companyId: number, scope: Scope, periodIds: number[], q?: string): Prisma.CompetencyAssessmentWhereInput => {
  const like = { contains: q?.trim() ?? '', mode: 'insensitive' as const };
  return { AND: [{ companyId, periodId: { in: periodIds }, status: { in: RESULT_STATUSES }, period: { status: { in: ARCHIVE_STATUSES } } }, recordedScopeWhere(scope),
    q?.trim() ? { OR: [{ employeeNo: like }, { employeeName: like }, { pcode: like }, { positionTitle: like }] } : {}] };
};

/** Compares one step (an earlier and a later result of the same employee, position and assignment kind). */
export function compareStep(a: CompareCell, b: CompareCell): CompareStep {
  const notComparable: NotComparable[] = [];
  if (a.scaleVersionId !== b.scaleVersionId) notComparable.push('SCALE_VERSION');
  if (a.weighted !== b.weighted) notComparable.push('WEIGHTING');
  const ia = new Map(a.items.map((i) => [i.competencyId, i])), ib = new Map(b.items.map((i) => [i.competencyId, i]));
  const added = b.items.filter((i) => !ia.has(i.competencyId)).map((i) => i.code);
  const removed = a.items.filter((i) => !ib.has(i.competencyId)).map((i) => i.code);
  if (added.length || removed.length) notComparable.push('COMPETENCIES');
  const weightsDiffer = a.items.some((i) => ib.has(i.competencyId) && ib.get(i.competencyId)!.weight !== i.weight);
  if (weightsDiffer) notComparable.push('WEIGHTS');
  const changes: Change[] = [];
  if (a.pcode !== b.pcode || a.positionTitle !== b.positionTitle) changes.push('POSITION_RECORD');
  if (a.profileNo !== b.profileNo) changes.push('PROFILE');
  if (a.modelVersionId !== b.modelVersionId) changes.push('MODEL');
  if (a.scaleVersionId !== b.scaleVersionId) changes.push('SCALE');
  if (weightsDiffer || a.weighted !== b.weighted) changes.push('WEIGHTS');
  if ((a.rater ?? '') !== (b.rater ?? '')) changes.push('RATER');
  const sameScale = a.scaleVersionId === b.scaleVersionId;
  const competencies = a.items.filter((i) => ib.has(i.competencyId)).map((i) => {
    const j = ib.get(i.competencyId)!;
    const reason = !sameScale ? 'SCALE_VERSION' as const : i.score === null || j.score === null ? 'NO_ANSWER' as const : null;
    return { competencyId: i.competencyId, code: j.code, requiredFrom: i.required, requiredTo: j.required, scoreFrom: i.score, scoreTo: j.score, levelDelta: reason ? null : difference(j.score!, i.score!), reason };
  });
  // final scores are shown with 2 decimals; so is their difference (exact: both are 2-decimal texts)
  const raw = !notComparable.length && a.finalScore && b.finalScore ? difference(b.finalScore, a.finalScore) : null;
  const scoreDelta = raw === null ? null : `${raw.startsWith('+') ? '+' : ''}${divideRounded(raw.replace('+', ''), '1', 2)}`;
  return { fromPeriodId: a.periodId, toPeriodId: b.periodId, scoreDelta, notComparable, changes, added, removed, competencies };
}

/**
 * The comparison of the selected periods for the employees the user may see (paged by employee in the database):
 * one row per employee, assessed position and assignment kind, one cell per period.
 */
export async function comparison(client: Client, companyId: number, scope: Scope, input: CompareInput, page = 1, size = COMPARE_PAGE) {
  const periods = await comparePeriods(client, companyId, input.periodIds);
  const ids = periods.map((p) => p.id);
  const where = resultsWhere(companyId, scope, ids, input.q);
  const employees = await client.competencyAssessment.groupBy({ by: ['employeeId', 'employeeName'], where, orderBy: [{ employeeName: 'asc' }, { employeeId: 'asc' }] });
  // one name per employee (the snapshot may hold a renamed one in an older period): keep the first id
  const order = [...new Map(employees.map((e) => [e.employeeId, e])).values()];
  const pages = Math.max(1, Math.ceil(order.length / size));
  const current = Math.min(Math.max(1, page || 1), pages);
  const pick = order.slice((current - 1) * size, current * size).map((e) => e.employeeId);
  const results = pick.length ? await client.competencyAssessment.findMany({
    where: { AND: [where, { employeeId: { in: pick } }] }, orderBy: [{ id: 'asc' }],
    include: { profile: { select: { no: true } }, raters: { where: { endedAt: null }, select: { userName: true } }, items: { where: { supersededAt: null }, orderBy: { sortOrder: 'asc' }, include: { answers: { where: { current: true }, select: { score: true } } } } },
  }) : [];
  // scale names as at closing of each period
  const scales = new Map<number, string>();
  const summaries = await client.competencyPeriod.findMany({ where: { id: { in: ids } }, select: { id: true, closeSummary: true } });
  for (const s of summaries) for (const v of closeSummaryOf(s)?.scales ?? []) scales.set(v.versionId, `${v.code} v${v.versionNo}`);
  const cellOf = (a: (typeof results)[number]): CompareCell => ({
    periodId: a.periodId, assessmentId: a.id, status: a.status, finalScore: a.finalScore, pcode: a.pcode, positionTitle: a.positionTitle, profileNo: a.profile.no,
    modelVersionId: a.modelVersionId, scaleVersionId: a.scaleVersionId, scaleLabel: scales.get(a.scaleVersionId) ?? `#${a.scaleVersionId}`, weighted: a.weighted, rater: a.raters[0]?.userName ?? null,
    items: a.items.map((i) => ({ competencyId: i.competencyId, code: i.code, nameAz: i.nameAz, nameEn: i.nameEn, required: i.requiredScore, weight: i.weight, score: i.answers[0]?.score ?? null })),
  });
  const rows: CompareRow[] = [];
  for (const employeeId of pick) {
    const mine = results.filter((r) => r.employeeId === employeeId);
    const keys = [...new Map(mine.map((r) => [`${r.positionId}:${r.isPrimary}`, r])).values()];
    for (const k of keys) {
      const track = mine.filter((r) => r.positionId === k.positionId && r.isPrimary === k.isPrimary);
      const ambiguous: CompareRow['ambiguous'] = [];
      const cells = periods.map((p) => {
        const found = track.filter((x) => x.periodId === p.id);
        if (found.length > 1) { ambiguous.push({ periodId: p.id, count: found.length }); return null; }
        return found[0] ? cellOf(found[0]) : null;
      });
      const present = cells.filter((c): c is CompareCell => !!c);
      const steps = present.slice(1).map((c, i) => compareStep(present[i], c));
      const others = keys.filter((o) => o !== k && o.isPrimary === k.isPrimary).map((o) => ({ pcode: o.pcode, positionTitle: o.positionTitle }));
      rows.push({ employeeId, employeeNo: k.employeeNo, employeeName: k.employeeName, positionId: k.positionId, isPrimary: k.isPrimary, pcode: k.pcode, positionTitle: k.positionTitle, positionChanged: others, ambiguous, cells, steps });
    }
  }
  return { periods, rows, employees: order.length, pages, current };
}
