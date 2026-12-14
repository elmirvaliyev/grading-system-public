'use server';

// Competency assessment, stage G2: models, periods, participants and raters, the rater's answers and submission, HR
// review and publication (src/core/competency-periods.ts, src/core/competency-assessments.ts). Every action checks on
// the server the permission level, the grant on its own resource (parent module "competency") and the structure scope;
// the rater's actions check that the assessment is assigned to the signed-in user. Nothing relies on a hidden button.

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { authorize, getScope, permit, type SessionUser } from '@/server/auth';
import { COMPETENCY_ASSESS, COMPETENCY_MODELS, COMPETENCY_PARTICIPANTS, COMPETENCY_PERIODS, COMPETENCY_PUBLISH, COMPETENCY_REVIEW, type Action } from '@/platform/permissions';
import * as P from '@/core/competency-periods';
import * as A from '@/core/competency-assessments';
import * as C from '@/core/competency-close';
import { db } from '@/server/db';
import { flag, InputError, required, run, text, type ActionResult } from './helpers';

async function gate(resource: string, action: Action): Promise<SessionUser> {
  const user = await authorize('ADMIN', 'HR');
  await permit(resource, action, 'competency');
  return user;
}
const company = (u: SessionUser) => u.companyId ?? 1;
const actor = (u: SessionUser): A.Actor => ({ id: u.id, name: u.name, companyId: u.companyId });
const id = (fd: FormData, key: string) => { const n = Number(text(fd, key)); if (!Number.isInteger(n) || n <= 0) throw new InputError('The request is incomplete.'); return n; };
const optText = (fd: FormData, key: string) => text(fd, key) || null;
const periodInput = (fd: FormData): P.PeriodInput => ({ name: text(fd, 'name'), startDate: text(fd, 'startDate'), endDate: text(fd, 'endDate'), referenceDate: optText(fd, 'referenceDate'), modelVersionId: id(fd, 'modelVersionId') });

// ── models ─────────────────────────────────────────────────────────────────────────────────────────────────

export async function createModelAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_MODELS, 'CREATE');
    const m = await P.createModel(company(user), { code: required(fd, 'code', 'Code'), nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn'), descriptionAz: optText(fd, 'descriptionAz'), descriptionEn: optText(fd, 'descriptionEn') }, user);
    revalidatePath('/competencies/models');
    redirect(`/competencies/models/${m.id}`);
  });
}
export async function updateModelAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_MODELS, 'EDIT');
    await P.updateModel(company(user), id(fd, 'id'), { nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn'), descriptionAz: optText(fd, 'descriptionAz'), descriptionEn: optText(fd, 'descriptionEn'), active: flag(fd, 'active') }, user);
    revalidatePath(`/competencies/models/${text(fd, 'id')}`);
    return 'Saved';
  });
}
export async function saveModelRulesAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_MODELS, 'EDIT');
    await P.saveModelRules(company(user), id(fd, 'versionId'), { weighted: flag(fd, 'weighted'), commentRequired: flag(fd, 'commentRequired') }, user);
    revalidatePath(`/competencies/models/${text(fd, 'modelId')}`);
    return 'Saved';
  });
}
export async function newModelVersionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_MODELS, 'CREATE');
    await P.newModelVersion(company(user), id(fd, 'modelId'), user);
    revalidatePath(`/competencies/models/${text(fd, 'modelId')}`);
    return 'A new draft version was created.';
  });
}
export async function activateModelVersionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_MODELS, 'APPROVE');
    await P.activateModelVersion(company(user), id(fd, 'versionId'), user);
    revalidatePath(`/competencies/models/${text(fd, 'modelId')}`);
    return 'The version is active.';
  });
}

// ── periods ────────────────────────────────────────────────────────────────────────────────────────────────

export async function createPeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PERIODS, 'CREATE');
    const p = await P.createPeriod(company(user), periodInput(fd), user);
    revalidatePath('/competencies/periods');
    redirect(`/competencies/periods/${p.id}`);
  });
}
export async function updatePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PERIODS, 'EDIT');
    await P.updatePeriod(company(user), id(fd, 'id'), periodInput(fd), user);
    revalidatePath(`/competencies/periods/${text(fd, 'id')}`);
    return 'Saved';
  });
}
export async function activatePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PERIODS, 'APPROVE');
    await P.activatePeriod(company(user), id(fd, 'id'), user);
    revalidatePath(`/competencies/periods/${text(fd, 'id')}`);
    return 'The period is active.';
  });
}
export async function deletePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PERIODS, 'EDIT');
    await P.deleteDraftPeriod(company(user), id(fd, 'id'), user);
    revalidatePath('/competencies/periods');
    redirect('/competencies/periods');
  });
}

/** G3: closing (no open assessment; publishes nothing) and archiving (freezes publication too). */
export async function closePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PERIODS, 'APPROVE');
    await C.closePeriod(company(user), id(fd, 'id'), required(fd, 'stamp', 'Check'), user);
    revalidatePath(`/competencies/periods/${text(fd, 'id')}`);
    return 'The period is closed.';
  });
}
export async function archivePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PERIODS, 'APPROVE');
    await C.archivePeriod(company(user), id(fd, 'id'), required(fd, 'stamp', 'Check'), user);
    revalidatePath(`/competencies/periods/${text(fd, 'id')}`);
    return 'The period is archived.';
  });
}

// ── participants and raters ────────────────────────────────────────────────────────────────────────────────

const picks = (fd: FormData): A.Pick[] => fd.getAll('pick').map(String).map((v) => { const [e, a] = v.split(':').map(Number); return { employeeId: e, assignmentId: a || null }; }).filter((p) => Number.isInteger(p.employeeId) && p.employeeId > 0);

/** Step 1: what confirming the chosen employees would create (reads only). */
export async function planParticipantsAction(_: ActionResult<A.ParticipantPlan>, fd: FormData): Promise<ActionResult<A.ParticipantPlan>> {
  return run(async () => {
    const user = await gate(COMPETENCY_PARTICIPANTS, 'CREATE');
    return { ok: 'Checked', data: await A.planParticipants(db, company(user), await getScope(), id(fd, 'periodId'), picks(fd)) };
  });
}
/** Step 2: confirms the participant list HR saw (its stamp). */
export async function confirmParticipantsAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PARTICIPANTS, 'CREATE');
    const n = await A.confirmParticipants(company(user), await getScope(), id(fd, 'periodId'), picks(fd), required(fd, 'stamp', 'Check'), actor(user));
    revalidatePath(`/competencies/periods/${text(fd, 'periodId')}`);
    return n.length === 1 ? '1 assessment was created.' : `${n.length} assessments were created.`;
  });
}
export async function assignRaterAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PARTICIPANTS, 'EDIT');
    const answers = text(fd, 'answers');
    await A.assignRater(company(user), await getScope(), id(fd, 'assessmentId'), { userId: id(fd, 'raterUserId'), reason: text(fd, 'reason'), answers: answers === 'KEEP' || answers === 'CLEAR' ? answers : null }, actor(user));
    revalidatePath(`/competencies/assessments/${text(fd, 'assessmentId')}`);
    return 'The rater was assigned.';
  });
}
export async function applyProfileUpdateAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PARTICIPANTS, 'EDIT');
    await A.applyProfileUpdate(company(user), await getScope(), id(fd, 'assessmentId'), required(fd, 'stamp', 'Check'), actor(user));
    revalidatePath(`/competencies/assessments/${text(fd, 'assessmentId')}`);
    return 'The assessment uses the new profile version.';
  });
}

// ── HR review and publication ──────────────────────────────────────────────────────────────────────────────

const MOVE_RIGHT: Record<A.HrMove, [string, Action]> = { complete: [COMPETENCY_REVIEW, 'APPROVE'], return: [COMPETENCY_REVIEW, 'APPROVE'], publish: [COMPETENCY_PUBLISH, 'APPROVE'], cancel: [COMPETENCY_PARTICIPANTS, 'EDIT'] };
export async function moveAssessmentAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const move = text(fd, 'move') as A.HrMove;
    if (!MOVE_RIGHT[move]) throw new InputError('Unknown step.');
    const user = await gate(...MOVE_RIGHT[move]);
    await A.moveAssessment(company(user), await getScope(), id(fd, 'assessmentId'), move, optText(fd, 'reason'), actor(user));
    revalidatePath(`/competencies/assessments/${text(fd, 'assessmentId')}`);
    return { complete: 'The review is complete.', return: 'Returned to the rater for correction.', publish: 'Published: the employee can see the result.', cancel: 'The assessment was cancelled.' }[move];
  });
}

// ── the rater ──────────────────────────────────────────────────────────────────────────────────────────────

/** Any signed-in user of the company with the rater screen; whether the assessment is theirs is checked in the core. */
async function rater(): Promise<SessionUser> {
  const user = await authorize('ADMIN', 'HR', 'VIEWER', 'STRUCTURE');
  await permit(COMPETENCY_ASSESS, 'EDIT', 'competency');
  return user;
}
const answersOf = (fd: FormData): A.AnswerInput[] => fd.getAll('item').map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0)
  .map((itemId) => ({ itemId, levelId: Number(text(fd, `level_${itemId}`)) || null, comment: optText(fd, `comment_${itemId}`) }));

export async function saveAnswersAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await rater();
    const r = await A.saveAnswers(company(user), id(fd, 'assessmentId'), answersOf(fd), text(fd, 'overallComment'), actor(user));
    revalidatePath(`/my/assessments/${text(fd, 'assessmentId')}`);
    return `Saved as a draft: ${r.answered} of ${r.total} answered.`;
  });
}
/** Saves what is on the form, then submits; an incomplete assessment is refused and stays a draft with what was saved. */
export async function submitAnswersAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await rater();
    const assessmentId = id(fd, 'assessmentId');
    await A.saveAnswers(company(user), assessmentId, answersOf(fd), text(fd, 'overallComment'), actor(user));
    revalidatePath(`/my/assessments/${assessmentId}`);
    await A.submitAssessment(company(user), assessmentId, actor(user));
    revalidatePath('/my/assessments');
    return 'Submitted to HR.';
  });
}
