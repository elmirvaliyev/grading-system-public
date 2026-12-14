// Competency assessment, stage G2.2–G2.4 (docs/12): participants, raters, the snapshot, answers, submission, HR review
// and publication. The server finds everything an assessment rests on itself — the employee's assignment on the
// period's reference date, its position and the profile version in force that day — and never takes a position or
// profile id from the request. An assessment keeps that context as it was created (snapshot); later changes of the
// employee, assignment, position, PCODE, profile or scale do not change it. The database guards the same rules
// (migration 20261031100000): one live assessment per period/employee/assignment, a fixed context, answers only while
// open, a level of the assessment's own scale version, authors and histories that stay.

import { createHash } from 'node:crypto';
import { db, type Tx } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { inScope, type Scope } from '@/server/scope';
import type { Prisma } from '@prisma/client';
import { assessmentInScope, assessmentScopeWhere } from './competency-scope';
import { CoreError } from './lookups';
import { positionPath, profileOn } from './competencies';
import { finalScore } from './competency-score';

type Client = Tx | typeof db;
export interface Actor extends AuditUser { id: number }

const day = (d: Date) => d.toISOString().slice(0, 10);
const stampOf = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
export interface Level { id: number; score: string; nameAz: string; nameEn: string; descriptionAz: string | null; descriptionEn: string | null }
export const levelsOf = (a: { scaleLevels: string }): Level[] => JSON.parse(a.scaleLevels) as Level[];

/** Was the position in force on the day? An active one unless it ended before; an inactive one only up to its end date. */
export function positionInForce(p: { active: boolean; validFrom: Date | null; validTo: Date | null }, on: Date) {
  if (p.validFrom && p.validFrom > on) return false;
  if (p.active) return !p.validTo || p.validTo >= on;
  return !!p.validTo && p.validTo >= on;
}

// ── the rater proposal ─────────────────────────────────────────────────────────────────────────────────────

export type RaterBlock = 'NO_REPORTS_TO' | 'MANAGER_VACANT' | 'MANY_MANAGERS' | 'SELF' | 'MANAGER_NO_ACCOUNT' | 'MANAGER_ACCOUNT_INACTIVE';
export type RaterProposal = { ok: true; userId: number; userName: string; employeeId: number; managerName: string; managerPcode: string } | { ok: false; block: RaterBlock; detail?: string };

/**
 * The manager proposed for an employee: whoever holds, on the reference day, the primary assignment of the position
 * the employee's position reports to — and only through that person's own active account. No account is created;
 * the employee is never proposed as their own rater; several candidates are not decided by the order of the rows.
 */
export async function proposeRater(client: Client, companyId: number, positionId: number, employeeId: number, on: Date): Promise<RaterProposal> {
  const p = await client.position.findFirst({ where: { id: positionId, companyId }, include: { reportsTo: true } });
  if (!p?.reportsTo) return { ok: false, block: 'NO_REPORTS_TO' };
  const holders = await client.employeeAssignment.findMany({
    where: { companyId, positionId: p.reportsTo.id, isPrimary: true, startDate: { lte: on }, OR: [{ endDate: null }, { endDate: { gte: on } }] },
    include: { employee: { include: { user: true } } },
  });
  const people = [...new Map(holders.map((h) => [h.employeeId, h.employee])).values()];
  if (!people.length) return { ok: false, block: 'MANAGER_VACANT', detail: `${p.reportsTo.pcode} ${p.reportsTo.titleDetail || p.reportsTo.title}` };
  if (people.length > 1) return { ok: false, block: 'MANY_MANAGERS', detail: people.map((e) => `${e.employeeNo} ${e.fullName}`).join(', ') };
  const m = people[0];
  if (m.id === employeeId) return { ok: false, block: 'SELF' };
  if (!m.user || m.user.companyId !== companyId) return { ok: false, block: 'MANAGER_NO_ACCOUNT', detail: `${m.employeeNo} ${m.fullName}` };
  if (!m.user.active) return { ok: false, block: 'MANAGER_ACCOUNT_INACTIVE', detail: `${m.employeeNo} ${m.fullName}` };
  return { ok: true, userId: m.user.id, userName: m.user.name, employeeId: m.id, managerName: m.fullName, managerPcode: p.reportsTo.pcode };
}

// ── participants: plan → confirm ───────────────────────────────────────────────────────────────────────────

export type ParticipantBlock = 'NOT_FOUND' | 'NO_ASSIGNMENT' | 'MULTIPLE_PRIMARY' | 'ASSIGNMENT_NOT_IN_FORCE' | 'POSITION_NOT_IN_FORCE' | 'NO_PROFILE' | 'EMPTY_PROFILE'
  | 'MIXED_SCALES' | 'MISSING_WEIGHTS' | 'ALREADY_IN_PERIOD' | 'DUPLICATE_PICK';
export type ParticipantWarning = 'NEW_HIRE' | 'LEAVING' | 'EMPLOYEE_INACTIVE' | 'POSITION_INACTIVE_NOW' | 'ADDITIONAL_ASSIGNMENT';
export interface Pick { employeeId: number; assignmentId: number | null }
export interface ParticipantRow {
  employeeId: number; employeeNo: string; employeeName: string;
  assignmentId: number | null; isPrimary: boolean | null; positionId: number | null; pcode: string; positionTitle: string; path: string;
  profileId: number | null; profileNo: number | null; competencies: number; scaleVersionId: number | null;
  block: ParticipantBlock | null; blockDetail?: string; warnings: ParticipantWarning[]; rater: RaterProposal | null;
}
export interface ParticipantPlan { periodId: number; rows: ParticipantRow[]; stamp: string; ok: number }

async function activePeriod(client: Client, companyId: number, periodId: number) {
  const p = await client.competencyPeriod.findFirst({ where: { id: periodId, companyId }, include: { modelVersion: true } });
  if (!p) throw new CoreError('The period was not found.');
  if (p.status !== 'ACTIVE') throw new CoreError('Participants are added to an active period only.');
  return p;
}

const profileInclude = { items: { include: { competency: true, requiredLevel: true }, orderBy: [{ sortOrder: 'asc' as const }, { id: 'asc' as const }] } };

/** What confirming these employees as participants would create, per employee. Reads only. */
export async function planParticipants(client: Client, companyId: number, scope: Scope, periodId: number, picks: Pick[]): Promise<ParticipantPlan> {
  const period = await activePeriod(client, companyId, periodId);
  const on = period.referenceDate;
  if (!picks.length) throw new CoreError('Choose at least one employee.');
  const seen = new Set<number>();
  const rows: ParticipantRow[] = [];
  for (const pick of picks.slice(0, 200)) {
    const e = await client.employee.findFirst({ where: { id: pick.employeeId, companyId, deletedAt: null } });
    const base: ParticipantRow = { employeeId: pick.employeeId, employeeNo: e?.employeeNo ?? '', employeeName: e?.fullName ?? '', assignmentId: null, isPrimary: null, positionId: null, pcode: '', positionTitle: '', path: '', profileId: null, profileNo: null, competencies: 0, scaleVersionId: null, block: null, warnings: [], rater: null };
    if (!e) { rows.push({ ...base, block: 'NOT_FOUND' }); continue; }
    const inForce = { companyId, employeeId: e.id, startDate: { lte: on }, OR: [{ endDate: null }, { endDate: { gte: on } }] };
    let a;
    if (pick.assignmentId) {
      // an additional assignment is chosen explicitly; the server checks it is this employee's, in force that day
      a = await client.employeeAssignment.findFirst({ where: { id: pick.assignmentId, ...inForce } });
      if (!a) { rows.push({ ...base, block: 'ASSIGNMENT_NOT_IN_FORCE' }); continue; }
    } else {
      const primary = await client.employeeAssignment.findMany({ where: { ...inForce, isPrimary: true }, take: 2 });
      if (!primary.length) { rows.push({ ...base, block: 'NO_ASSIGNMENT' }); continue; }
      if (primary.length > 1) { rows.push({ ...base, block: 'MULTIPLE_PRIMARY' }); continue; }
      a = primary[0];
    }
    const pos = await client.position.findFirstOrThrow({ where: { id: a.positionId }, include: { unit1: true, unit2: true, unit3: true } });
    const row: ParticipantRow = { ...base, assignmentId: a.id, isPrimary: a.isPrimary, positionId: pos.id, pcode: pos.pcode, positionTitle: pos.titleDetail || pos.title, path: positionPath(pos) };
    // a position outside the user's structures does not exist for them
    if (!inScope(scope, pos)) { rows.push({ ...base, block: 'NOT_FOUND' }); continue; }
    if (!a.isPrimary) row.warnings.push('ADDITIONAL_ASSIGNMENT');
    if (e.hireDate && e.hireDate > period.startDate) row.warnings.push('NEW_HIRE');
    if (e.terminationDate && e.terminationDate <= period.endDate) row.warnings.push('LEAVING');
    if (!e.active) row.warnings.push('EMPLOYEE_INACTIVE');
    if (seen.has(a.id)) { rows.push({ ...row, block: 'DUPLICATE_PICK' }); continue; }
    seen.add(a.id);
    if (!positionInForce(pos, on)) { rows.push({ ...row, block: 'POSITION_NOT_IN_FORCE' }); continue; }
    if (!pos.active) row.warnings.push('POSITION_INACTIVE_NOW');
    if (await client.competencyAssessment.count({ where: { periodId, employeeId: e.id, assignmentId: a.id, status: { not: 'CANCELLED' } } })) { rows.push({ ...row, block: 'ALREADY_IN_PERIOD' }); continue; }
    const profile = await profileOn(client, companyId, pos.id, on);
    if (!profile) { rows.push({ ...row, block: 'NO_PROFILE' }); continue; }
    Object.assign(row, { profileId: profile.id, profileNo: profile.no, competencies: profile.items.length });
    const check = profileFits(profile.items, period.modelVersion.weighted);
    if (check.block) { rows.push({ ...row, block: check.block, blockDetail: check.detail }); continue; }
    row.scaleVersionId = check.scaleVersionId!;
    row.rater = await proposeRater(client, companyId, pos.id, e.id, on);
    rows.push(row);
  }
  const stamp = stampOf([periodId, rows.map((r) => [r.employeeId, r.assignmentId, r.profileId, r.block, r.rater?.ok ? r.rater.userId : r.rater?.block ?? null])]);
  return { periodId, rows, stamp, ok: rows.filter((r) => !r.block).length };
}

/** Whether a profile can be assessed under the model: lines, one scale version, weights when the model weights. */
function profileFits(items: { weight: string | null; scaleVersionId: number; competency: { code: string } }[], weighted: boolean): { block?: ParticipantBlock; detail?: string; scaleVersionId?: number } {
  if (!items.length) return { block: 'EMPTY_PROFILE' };
  const versions = [...new Set(items.map((i) => i.scaleVersionId))];
  // different scales (or scale versions) are never converted silently: no rule for it is approved
  if (versions.length > 1) return { block: 'MIXED_SCALES', detail: items.map((i) => `${i.competency.code}: #${i.scaleVersionId}`).join(', ') };
  if (weighted && items.some((i) => i.weight === null)) return { block: 'MISSING_WEIGHTS', detail: items.filter((i) => i.weight === null).map((i) => i.competency.code).join(', ') };
  return { scaleVersionId: versions[0] };
}

async function itemsData(client: Client, companyId: number, profileId: number, weighted: boolean) {
  const p = await client.positionCompetencyProfile.findUniqueOrThrow({ where: { id: profileId }, include: profileInclude });
  return p.items.map((i, k) => ({
    companyId, competencyId: i.competencyId, profileId, code: i.competency.code, nameAz: i.competency.nameAz, nameEn: i.competency.nameEn, descriptionAz: i.competency.descriptionAz, descriptionEn: i.competency.descriptionEn,
    requiredLevelId: i.requiredLevelId, requiredScore: i.requiredLevel.score, requiredNameAz: i.requiredLevel.nameAz, requiredNameEn: i.requiredLevel.nameEn,
    profileWeight: i.weight, weight: weighted ? i.weight! : '1', sortOrder: k + 1,
  }));
}
async function scaleLevelsJson(client: Client, scaleVersionId: number) {
  const levels = await client.competencyScaleLevel.findMany({ where: { scaleVersionId } });
  return JSON.stringify(levels.sort((a, b) => Number(a.score) - Number(b.score)).map(({ id, score, nameAz, nameEn, descriptionAz, descriptionEn }) => ({ id, score, nameAz, nameEn, descriptionAz, descriptionEn })));
}

/**
 * Confirms the participants HR saw (the plan's stamp must still match): each employee without a block gets an
 * assessment with its snapshot, its lines, and the proposed manager as rater (none when the proposal was blocked —
 * HR then chooses one with a reason). Returns the assessments created.
 */
export async function confirmParticipants(companyId: number, scope: Scope, periodId: number, picks: Pick[], stamp: string, user: Actor) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CompetencyPeriod" WHERE "id" = ${periodId} FOR UPDATE`;
    const plan = await planParticipants(tx, companyId, scope, periodId, picks);
    if (plan.stamp !== stamp) throw new CoreError('The participants changed since the check. Check them again before confirming.');
    const period = await activePeriod(tx, companyId, periodId);
    const created: number[] = [];
    for (const r of plan.rows) {
      if (r.block) continue;
      const pos = await tx.position.findUniqueOrThrow({ where: { id: r.positionId! } });
      const rater = r.rater?.ok ? r.rater : null;
      const a = await tx.competencyAssessment.create({ data: {
        companyId, periodId, employeeId: r.employeeId, assignmentId: r.assignmentId!, isPrimary: r.isPrimary!, positionId: pos.id,
        employeeNo: r.employeeNo, employeeName: r.employeeName, pcode: r.pcode, positionTitle: r.positionTitle, structurePath: r.path, referenceDate: period.referenceDate,
        modelVersionId: period.modelVersionId, weighted: period.modelVersion.weighted, profileId: r.profileId!, scaleVersionId: r.scaleVersionId!, scaleLevels: await scaleLevelsJson(tx, r.scaleVersionId!),
        warnings: JSON.stringify(r.warnings), raterUserId: rater?.userId ?? null, createdBy: user.name,
      } });
      await tx.competencyAssessmentItem.createMany({ data: (await itemsData(tx, companyId, r.profileId!, period.modelVersion.weighted)).map((i) => ({ ...i, assessmentId: a.id })) });
      if (rater) await tx.competencyRaterAssignment.create({ data: { companyId, assessmentId: a.id, userId: rater.userId, userName: rater.userName, raterEmployeeId: rater.employeeId, basis: 'REPORTS_TO', assignedBy: user.name } });
      await tx.competencyAssessmentEvent.create({ data: { companyId, assessmentId: a.id, toStatus: 'DRAFT', reason: 'Participant confirmed', byName: user.name } });
      await audit(user, { action: 'CREATE', entity: 'Competency assessment', entityLabel: `${period.name} · ${r.employeeNo} · ${r.pcode}`, entityId: String(a.id), employeeId: r.employeeId,
        newValueJson: { period: period.name, employee: r.employeeNo, assignmentId: r.assignmentId, primary: r.isPrimary, positionId: r.positionId, pcode: r.pcode, profile: `v${r.profileNo}`, referenceDate: day(period.referenceDate), rater: rater?.userName ?? null, raterBlock: r.rater && !r.rater.ok ? r.rater.block : null, warnings: r.warnings },
        moduleCode: 'competency' }, tx);
      created.push(a.id);
    }
    return created;
  });
}

// ── reading an assessment (HR: within scope; rater: assigned to them; employee: own published) ────────────────

export const assessmentInclude = {
  period: { include: { modelVersion: { include: { model: true } } } }, position: { select: { unit1Id: true, unit2Id: true, unit3Id: true, pcode: true, titleDetail: true, title: true, active: true } },
  rater: { select: { id: true, name: true, email: true, active: true } },
  items: { where: { supersededAt: null }, orderBy: { sortOrder: 'asc' as const }, include: { answers: { where: { current: true } } } },
  raters: { orderBy: { assignedAt: 'asc' as const } }, events: { orderBy: { at: 'asc' as const } },
} as const;

export async function hrAssessment(client: Client, companyId: number, scope: Scope, id: number) {
  const a = await client.competencyAssessment.findFirst({ where: { id, companyId }, include: assessmentInclude });
  // a closed or archived period is read by the units recorded with the assessment (competency-scope.ts)
  if (!a || !assessmentInScope(scope, a.period.status, a)) throw new CoreError('The assessment was not found.');
  return a;
}
/** For the rater: only an assessment assigned to them now. */
export async function raterAssessment(client: Client, companyId: number, userId: number, id: number) {
  const a = await client.competencyAssessment.findFirst({ where: { id, companyId, raterUserId: userId, status: { not: 'CANCELLED' } }, include: assessmentInclude });
  if (!a) throw new CoreError('This assessment is not assigned to you.');
  return a;
}

/**
 * The status of the assessment's period, read with a share lock: a write of an assessment and the close of its period
 * wait for each other (the database guards do the same). Writes happen only while the period is active; in a closed
 * period the only step left is publishing a completed result (docs/12 §7.1).
 */
export async function lockPeriodOf(tx: Tx, assessmentId: number, allow: 'ACTIVE' | 'PUBLISH' = 'ACTIVE') {
  const [r] = await tx.$queryRaw<{ status: string }[]>`SELECT p."status" FROM "CompetencyPeriod" p JOIN "CompetencyAssessment" a ON a."periodId" = p."id" WHERE a."id" = ${assessmentId} FOR SHARE OF p`;
  if (!r || r.status === 'ACTIVE' || (allow === 'PUBLISH' && r.status === 'CLOSED')) return;
  throw new CoreError(r.status === 'CLOSED' ? 'The period is closed: its assessments no longer change (a completed result can still be published).' : 'The period is archived: its assessments no longer change.');
}

// ── raters ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * HR assigns another rater (or one where the proposal was blocked), always with a reason. The new rater is an existing
 * active account of the company and not the employee being assessed. When answers exist, HR decides explicitly what
 * happens to them: KEEP (they stay, with their author) or CLEAR (they end, kept in the history). Open assessments only.
 */
export async function assignRater(companyId: number, scope: Scope, assessmentId: number, input: { userId: number; reason: string; answers: 'KEEP' | 'CLEAR' | null }, user: Actor) {
  const reason = input.reason.trim();
  if (!reason) throw new CoreError('Give the reason for choosing this rater.');
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CompetencyAssessment" WHERE "id" = ${assessmentId} FOR UPDATE`;
    const a = await hrAssessment(tx, companyId, scope, assessmentId);
    await lockPeriodOf(tx, assessmentId);
    if (!['DRAFT', 'RETURNED'].includes(a.status)) throw new CoreError('The rater changes only while the assessment is open (draft or returned for correction).');
    const target = await tx.user.findFirst({ where: { id: input.userId, companyId, platformOwner: false } });
    if (!target) throw new CoreError('The account was not found in this company.');
    if (!target.active) throw new CoreError('This account is inactive: an inactive account does not rate (no account is activated or created here).');
    if (target.employeeId === a.employeeId) throw new CoreError('An employee is not the rater of their own assessment.');
    if (target.id === a.raterUserId) throw new CoreError('This account is already the rater.');
    const answered = a.items.reduce((n, i) => n + i.answers.length, 0);
    if (answered && !input.answers) throw new CoreError('The assessment has answers: choose whether they are kept or cleared.');
    const decision = answered ? (input.answers === 'CLEAR' ? 'CLEARED' : 'KEPT') : null;
    const now = new Date();
    await tx.competencyRaterAssignment.updateMany({ where: { assessmentId, endedAt: null }, data: { endedAt: now, endedBy: user.name, answersDecision: decision } });
    if (decision === 'CLEARED') await tx.competencyAnswer.updateMany({ where: { assessmentId, current: true }, data: { current: false, endedAt: now, endReason: `Rater changed to ${target.name}: answers cleared` } });
    await tx.competencyRaterAssignment.create({ data: { companyId, assessmentId, userId: target.id, userName: target.name, raterEmployeeId: target.employeeId, basis: 'HR_CHOICE', reason, assignedBy: user.name } });
    await tx.competencyAssessment.update({ where: { id: assessmentId }, data: { raterUserId: target.id } });
    await audit(user, { action: 'UPDATE', entity: 'Competency assessment', entityLabel: `${a.employeeNo} · ${a.pcode}`, entityId: String(assessmentId), field: 'rater', oldValue: a.rater?.name ?? null, newValue: target.name,
      description: `${reason}${decision ? ` · answers ${decision.toLowerCase()}` : ''}`, employeeId: a.employeeId, moduleCode: 'competency' }, tx);
  });
}

// ── answers and submission (the rater) ─────────────────────────────────────────────────────────────────────

export interface AnswerInput { itemId: number; levelId: number | null; comment: string | null }

/**
 * Saves what the rater filled in, also partly. An empty answer is simply not there (never a 0). The rater's own current
 * answer is updated; an answer kept from an earlier rater is ended and a new one by this rater starts — authorship
 * stays. Open assessments only, and only by their current rater.
 */
export async function saveAnswers(companyId: number, assessmentId: number, entries: AnswerInput[], overallComment: string | null | undefined, user: Actor) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CompetencyAssessment" WHERE "id" = ${assessmentId} FOR UPDATE`;
    const a = await raterAssessment(tx, companyId, user.id, assessmentId);
    await lockPeriodOf(tx, assessmentId);
    if (!['DRAFT', 'RETURNED'].includes(a.status)) throw new CoreError('The assessment was submitted: it changes only after HR returns it for correction.');
    const levels = new Map(levelsOf(a).map((l) => [l.id, l]));
    const items = new Map(a.items.map((i) => [i.id, i]));
    const now = new Date();
    let changed = 0;
    for (const e of entries) {
      const it = items.get(e.itemId);
      if (!it) throw new CoreError('The line is not part of this assessment.');
      const cur = it.answers[0] ?? null;
      const comment = e.comment?.trim() || null;
      if (e.levelId === null) {
        if (cur) { await tx.competencyAnswer.update({ where: { id: cur.id }, data: { current: false, endedAt: now, endReason: `Cleared by ${user.name}` } }); changed++; }
        continue;
      }
      const l = levels.get(e.levelId);
      if (!l) throw new CoreError('The answer must be a level of the assessment’s scale.');
      if (cur && cur.authorUserId === user.id) {
        if (cur.levelId !== l.id || (cur.comment ?? null) !== comment) { await tx.competencyAnswer.update({ where: { id: cur.id }, data: { levelId: l.id, score: l.score, comment } }); changed++; }
        continue;
      }
      if (cur) await tx.competencyAnswer.update({ where: { id: cur.id }, data: { current: false, endedAt: now, endReason: `Answered again by ${user.name}` } });
      await tx.competencyAnswer.create({ data: { companyId, assessmentId, itemId: it.id, levelId: l.id, score: l.score, comment, authorUserId: user.id, authorName: user.name } });
      changed++;
    }
    const oc = overallComment === undefined ? a.overallComment : overallComment?.trim() || null;
    if (oc !== a.overallComment) { await tx.competencyAssessment.update({ where: { id: assessmentId }, data: { overallComment: oc } }); changed++; }
    if (changed) await audit(user, { action: 'UPDATE', entity: 'Competency assessment', entityLabel: `${a.employeeNo} · ${a.pcode}`, entityId: String(assessmentId), field: 'answers', newValue: `${changed} change(s) saved (draft)`, employeeId: a.employeeId, moduleCode: 'competency' }, tx);
    const answered = (await tx.competencyAnswer.count({ where: { assessmentId, current: true, item: { supersededAt: null } } }));
    return { answered, total: a.items.length };
  });
}

/** The score of the current lines and answers (null score = unanswered; never counted as 0). */
export function scoreOf(a: { items: { weight: string; answers: { score: string }[] }[] }) {
  return finalScore(a.items.map((i) => ({ score: i.answers[0]?.score ?? null, weight: i.weight })));
}

export async function submitAssessment(companyId: number, assessmentId: number, user: Actor) {
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CompetencyAssessment" WHERE "id" = ${assessmentId} FOR UPDATE`;
    const a = await raterAssessment(tx, companyId, user.id, assessmentId);
    await lockPeriodOf(tx, assessmentId);
    if (!['DRAFT', 'RETURNED'].includes(a.status)) throw new CoreError('The assessment was submitted already.');
    const s = scoreOf(a);
    const mv = a.period.modelVersion;
    if (!s.complete) {
      if (mv.requireAllAnswers) throw new CoreError(s.missing === 1 ? 'One competency has no answer: every competency is answered before submitting.' : `${s.missing} competencies have no answer: every competency is answered before submitting.`);
      throw new CoreError('Nothing to submit: no competency has an answer.');
    }
    if (mv.commentRequired && !a.overallComment?.trim()) throw new CoreError('The model requires an overall comment before submitting.');
    await tx.competencyAssessment.update({ where: { id: assessmentId }, data: { status: 'SUBMITTED', weightedSum: s.weightedSum, weightSum: s.weightSum, finalScore: s.finalScore, submittedAt: new Date(), submittedBy: user.name, returnReason: null } });
    await tx.competencyAssessmentEvent.create({ data: { companyId, assessmentId, fromStatus: a.status, toStatus: 'SUBMITTED', byName: user.name } });
    await audit(user, { action: 'UPDATE', entity: 'Competency assessment', entityLabel: `${a.employeeNo} · ${a.pcode}`, entityId: String(assessmentId), field: 'status', oldValue: a.status, newValue: 'SUBMITTED',
      newValueJson: { status: 'SUBMITTED', weightedSum: s.weightedSum, weightSum: s.weightSum, finalScore: s.finalScore }, employeeId: a.employeeId, moduleCode: 'competency' }, tx);
  });
}

// ── HR review, return, publication, cancellation ───────────────────────────────────────────────────────────

const MOVES: Record<string, { from: string[]; to: string; reason: boolean }> = {
  complete: { from: ['SUBMITTED'], to: 'COMPLETED', reason: false },
  return: { from: ['SUBMITTED', 'COMPLETED'], to: 'RETURNED', reason: true },
  publish: { from: ['COMPLETED'], to: 'PUBLISHED', reason: false },
  cancel: { from: ['DRAFT', 'RETURNED'], to: 'CANCELLED', reason: true },
};
export type HrMove = keyof typeof MOVES;

/** HR moves the work status; it never changes the rater's answers or score. A return or a cancellation needs a reason. */
export async function moveAssessment(companyId: number, scope: Scope, assessmentId: number, move: HrMove, reasonText: string | null, user: Actor) {
  const m = MOVES[move];
  if (!m) throw new CoreError('Unknown step.');
  const reason = reasonText?.trim() || null;
  if (m.reason && !reason) throw new CoreError('Give the reason.');
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CompetencyAssessment" WHERE "id" = ${assessmentId} FOR UPDATE`;
    const a = await hrAssessment(tx, companyId, scope, assessmentId);
    await lockPeriodOf(tx, assessmentId, move === 'publish' ? 'PUBLISH' : 'ACTIVE');
    if (!m.from.includes(a.status)) throw new CoreError('This step is not possible in the current status of the assessment.');
    const now = new Date();
    const data = m.to === 'COMPLETED' ? { completedAt: now, completedBy: user.name } : m.to === 'PUBLISHED' ? { publishedAt: now, publishedBy: user.name }
      : m.to === 'RETURNED' ? { returnReason: reason } : { cancelledAt: now, cancelledBy: user.name };
    await tx.competencyAssessment.update({ where: { id: assessmentId }, data: { status: m.to, ...data } });
    await tx.competencyAssessmentEvent.create({ data: { companyId, assessmentId, fromStatus: a.status, toStatus: m.to, reason, byName: user.name } });
    await audit(user, { action: 'UPDATE', entity: 'Competency assessment', entityLabel: `${a.employeeNo} · ${a.pcode}`, entityId: String(assessmentId), field: 'status', oldValue: a.status, newValue: m.to, description: reason, employeeId: a.employeeId, moduleCode: 'competency' }, tx);
  });
}

// ── profile update of an open assessment (HR, with the differences shown) ──────────────────────────────────

export interface ProfileUpdateRow { code: string; kind: 'ADDED' | 'REMOVED' | 'LEVEL' | 'WEIGHT' | 'LEVEL_WEIGHT' | 'SAME'; before: string | null; after: string | null; answer: 'CARRIED' | 'ENDED' | null }
export type ProfileUpdatePlan = { state: 'CURRENT' } | { state: 'NO_PROFILE' } | { state: 'BLOCKED'; block: ParticipantBlock; detail?: string; toNo: number }
  | { state: 'UPDATE'; toProfileId: number; toNo: number; fromNo: number; scaleChanged: boolean; rows: ProfileUpdateRow[]; stamp: string };

/**
 * The profile version in force on the assessment's reference date now, against the one the assessment was created with.
 * Answers move with a competency that stays on the same scale version; otherwise they end (kept in the history).
 */
export async function planProfileUpdate(client: Client, a: Awaited<ReturnType<typeof hrAssessment>>): Promise<ProfileUpdatePlan> {
  const target = await profileOn(client, a.companyId, a.positionId, a.referenceDate);
  if (!target) return { state: 'NO_PROFILE' };
  if (target.id === a.profileId) return { state: 'CURRENT' };
  const fits = profileFits(target.items, a.weighted);
  if (fits.block) return { state: 'BLOCKED', block: fits.block, detail: fits.detail, toNo: target.no };
  const fromNo = (await client.positionCompetencyProfile.findUniqueOrThrow({ where: { id: a.profileId } })).no;
  const scaleChanged = fits.scaleVersionId !== a.scaleVersionId;
  const was = new Map(a.items.map((i) => [i.competencyId, i]));
  const fmt = (score: string, w: string | null) => `${score}${w && a.weighted ? ` · ${w}` : ''}`;
  const rows: ProfileUpdateRow[] = target.items.map((n) => {
    const o = was.get(n.competencyId);
    const after = fmt(n.requiredLevel.score, n.weight);
    if (!o) return { code: n.competency.code, kind: 'ADDED', before: null, after, answer: null };
    const lv = o.requiredScore !== n.requiredLevel.score || o.requiredLevelId !== n.requiredLevelId, wt = (a.weighted ? o.weight !== (n.weight ?? '') : false);
    return { code: n.competency.code, kind: lv && wt ? 'LEVEL_WEIGHT' : lv ? 'LEVEL' : wt ? 'WEIGHT' : 'SAME', before: fmt(o.requiredScore, o.profileWeight), after, answer: o.answers.length ? (scaleChanged ? 'ENDED' : 'CARRIED') : null };
  });
  for (const o of a.items) if (!target.items.some((n) => n.competencyId === o.competencyId)) rows.push({ code: o.code, kind: 'REMOVED', before: fmt(o.requiredScore, o.profileWeight), after: null, answer: o.answers.length ? 'ENDED' : null });
  return { state: 'UPDATE', toProfileId: target.id, toNo: target.no, fromNo, scaleChanged, rows, stamp: stampOf([a.id, a.profileId, target.id, rows]) };
}

export async function applyProfileUpdate(companyId: number, scope: Scope, assessmentId: number, stamp: string, user: Actor) {
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "CompetencyAssessment" WHERE "id" = ${assessmentId} FOR UPDATE`;
    const a = await hrAssessment(tx, companyId, scope, assessmentId);
    await lockPeriodOf(tx, assessmentId);
    if (!['DRAFT', 'RETURNED'].includes(a.status)) throw new CoreError('A submitted assessment gets a new profile only after it is returned for correction.');
    const plan = await planProfileUpdate(tx, a);
    if (plan.state !== 'UPDATE') throw new CoreError('There is no profile update to apply.');
    if (plan.stamp !== stamp) throw new CoreError('The profile changed since the check. Check the differences again.');
    const now = new Date();
    const scaleVersionId = plan.scaleChanged ? (await profileOn(tx, companyId, a.positionId, a.referenceDate))!.items[0].scaleVersionId : a.scaleVersionId;
    await tx.competencyAssessment.update({ where: { id: a.id }, data: { profileId: plan.toProfileId, scaleVersionId, scaleLevels: await scaleLevelsJson(tx, scaleVersionId) } });
    await tx.competencyAssessmentItem.updateMany({ where: { assessmentId: a.id, supersededAt: null }, data: { supersededAt: now, supersededBy: user.name } });
    const fresh = await itemsData(tx, companyId, plan.toProfileId, a.weighted);
    for (const d of fresh) {
      const it = await tx.competencyAssessmentItem.create({ data: { ...d, assessmentId: a.id } });
      const old = a.items.find((o) => o.competencyId === d.competencyId)?.answers[0];
      // the answer moves with its competency on the same scale version, with its author
      if (old && !plan.scaleChanged) await tx.competencyAnswer.create({ data: { companyId, assessmentId: a.id, itemId: it.id, levelId: old.levelId, score: old.score, comment: old.comment, authorUserId: old.authorUserId, authorName: old.authorName } });
    }
    await tx.competencyAnswer.updateMany({ where: { assessmentId: a.id, current: true, item: { supersededAt: { not: null } } }, data: { current: false, endedAt: now, endReason: `Profile updated to v${plan.toNo}` } });
    await audit(user, { action: 'UPDATE', entity: 'Competency assessment', entityLabel: `${a.employeeNo} · ${a.pcode}`, entityId: String(a.id), field: 'profile', oldValue: `v${plan.fromNo}`, newValue: `v${plan.toNo}`,
      newValueJson: { rows: plan.rows, scaleChanged: plan.scaleChanged }, employeeId: a.employeeId, moduleCode: 'competency' }, tx);
  });
}

/** Where the list of a period's assessments looks (HR, within scope). */
export const periodAssessmentsWhere = (companyId: number, scope: Scope, periodId: number, periodStatus: string): Prisma.CompetencyAssessmentWhereInput => ({ companyId, periodId, ...assessmentScopeWhere(scope, periodStatus) });
