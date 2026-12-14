'use server';

// Competencies, stage G1: scales, the competency library and position profiles (src/core/competencies.ts).
// Every action checks on the server the permission level (Administrator or HR), the grant on its own resource
// (competency:scales | competency:library | competency:profiles, parent module "competency") and the structure scope;
// nothing relies on a hidden button. Records of another company are not found (companyId in every query).

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { authorize, getScope, permit, type SessionUser } from '@/server/auth';
import { COMPETENCY_LIBRARY, COMPETENCY_PROFILES, COMPETENCY_SCALES, type Action } from '@/platform/permissions';
import * as C from '@/core/competencies';
import { db } from '@/server/db';
import { flag, InputError, required, run, text, type ActionResult } from './helpers';

async function gate(resource: string, action: Action): Promise<SessionUser> {
  const user = await authorize('ADMIN', 'HR');
  await permit(resource, action, 'competency');
  return user;
}
const company = (u: SessionUser) => u.companyId ?? 1;
const id = (fd: FormData, key: string) => { const n = Number(text(fd, key)); if (!Number.isInteger(n) || n <= 0) throw new InputError('The request is incomplete.'); return n; };
const optId = (fd: FormData, key: string) => (text(fd, key) ? id(fd, key) : null);
const optText = (fd: FormData, key: string) => text(fd, key) || null;
const ids = (fd: FormData, key: string) => fd.getAll(key).map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0);
const refresh = (...paths: string[]) => { for (const p of ['/competencies', ...paths]) revalidatePath(p); };

// ── scales ─────────────────────────────────────────────────────────────────────────────────────────────────

export async function createScaleAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_SCALES, 'CREATE');
    const s = await C.createScale(company(user), { code: required(fd, 'code', 'Code'), nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn'), descriptionAz: optText(fd, 'descriptionAz'), descriptionEn: optText(fd, 'descriptionEn'), standardLevels: flag(fd, 'standardLevels') }, user);
    refresh('/competencies/scales');
    redirect(`/competencies/scales/${s.id}`);
  });
}

export async function updateScaleAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_SCALES, 'EDIT');
    const scaleId = id(fd, 'id');
    await C.updateScale(company(user), scaleId, { nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn'), descriptionAz: optText(fd, 'descriptionAz'), descriptionEn: optText(fd, 'descriptionEn'), active: flag(fd, 'active') }, user);
    refresh('/competencies/scales', `/competencies/scales/${scaleId}`);
    return 'Saved';
  });
}

export async function saveLevelAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_SCALES, 'EDIT');
    await C.saveLevel(company(user), id(fd, 'versionId'), { id: optId(fd, 'id'), score: required(fd, 'score', 'Score'), nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn'), descriptionAz: optText(fd, 'descriptionAz'), descriptionEn: optText(fd, 'descriptionEn') }, user);
    refresh('/competencies/scales', `/competencies/scales/${text(fd, 'scaleId')}`);
    return 'Saved';
  });
}

export async function deleteLevelAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_SCALES, 'EDIT');
    await C.deleteLevel(company(user), id(fd, 'id'), user);
    refresh('/competencies/scales', `/competencies/scales/${text(fd, 'scaleId')}`);
    return 'Deleted';
  });
}

export async function newScaleVersionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_SCALES, 'CREATE');
    const scaleId = id(fd, 'scaleId');
    await C.newScaleVersion(company(user), scaleId, user);
    refresh('/competencies/scales', `/competencies/scales/${scaleId}`);
    return 'A new draft version was created.';
  });
}

export async function activateScaleVersionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_SCALES, 'APPROVE');
    await C.activateScaleVersion(company(user), id(fd, 'versionId'), user);
    refresh('/competencies/scales', `/competencies/scales/${text(fd, 'scaleId')}`);
    return 'The version is active.';
  });
}

export async function discardScaleVersionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_SCALES, 'EDIT');
    await C.discardScaleVersion(company(user), id(fd, 'versionId'), user);
    refresh('/competencies/scales', `/competencies/scales/${text(fd, 'scaleId')}`);
    return 'The draft version was discarded.';
  });
}

// ── competencies ───────────────────────────────────────────────────────────────────────────────────────────

export async function saveCompetencyAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const existing = optId(fd, 'id');
    const user = await gate(COMPETENCY_LIBRARY, existing ? 'EDIT' : 'CREATE');
    // positions chosen in the form are not linked here: they are checked (right, company, scope, live structure) before
    // anything is saved, then handed to the competency page, where planLinks → applyLinks does it after a confirmation
    const positionIds = [...new Set(ids(fd, 'positionId'))];
    if (positionIds.length) {
      await permit(COMPETENCY_PROFILES, 'EDIT', 'competency');
      if (positionIds.length > 200) throw new InputError('Choose at most 200 positions at a time.');
      if (existing && !flag(fd, 'active')) throw new InputError('An inactive competency is not linked to new positions: clear the chosen positions or keep the competency active.');
      const found = await db.position.count({ where: C.linkablePositions(company(user), await getScope(), { id: { in: positionIds } }) });
      if (found !== positionIds.length) throw new InputError('Some chosen positions are no longer active or are outside your access: remove them from the choice and save again.');
    }
    const c = await C.saveCompetency(company(user), existing, {
      // the code is issued by the server (SR000001 …) and fixed; a code sent with the form is ignored
      nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn'), descriptionAz: optText(fd, 'descriptionAz'), descriptionEn: optText(fd, 'descriptionEn'),
      categoryId: optId(fd, 'categoryId'), scaleId: id(fd, 'scaleId'), active: existing ? flag(fd, 'active') : true,
    }, user);
    refresh(`/competencies/${c.id}`);
    if (positionIds.length) redirect(`/competencies/${c.id}?link=${positionIds.join('.')}#link`);
    if (!existing) redirect(`/competencies/${c.id}`);
    return 'Saved';
  });
}

// ── links and profiles ─────────────────────────────────────────────────────────────────────────────────────

/** Step 1 of linking a competency to positions: the plan, per position (reads only). */
export async function planLinksAction(_: ActionResult<C.LinkPlan>, fd: FormData): Promise<ActionResult<C.LinkPlan>> {
  return run(async () => {
    const user = await gate(COMPETENCY_PROFILES, 'EDIT');
    await permit(COMPETENCY_LIBRARY, 'VIEW', 'competency');
    const plan = await C.planLinks(db, company(user), await getScope(), id(fd, 'competencyId'), ids(fd, 'positionId'), id(fd, 'levelId'), optText(fd, 'weight'));
    return { ok: 'Checked', data: plan };
  });
}

/** Step 2: applies the plan the user saw (its stamp); a changed plan is refused and has to be checked again. */
export async function applyLinksAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PROFILES, 'EDIT');
    await permit(COMPETENCY_LIBRARY, 'VIEW', 'competency');
    // starting a draft is part of the plan the user approved; it needs the right to create profile versions
    const positionIds = ids(fd, 'positionId');
    const plan = await C.planLinks(db, company(user), await getScope(), id(fd, 'competencyId'), positionIds, id(fd, 'levelId'), optText(fd, 'weight'));
    if (plan.rows.some((r) => r.state === 'NEW_DRAFT_FROM_ACTIVE' || r.state === 'NEW_PROFILE')) await permit(COMPETENCY_PROFILES, 'CREATE', 'competency');
    const n = await C.applyLinks(company(user), await getScope(), plan.competencyId, positionIds, plan.levelId, plan.weight, required(fd, 'stamp', 'Check'), user);
    refresh(`/competencies/${plan.competencyId}`, '/competencies/profiles');
    return n === 1 ? 'Added to 1 draft profile.' : `Added to ${n} draft profiles.`;
  });
}

/** From a position's profile: adds a competency to its existing draft (the same mechanism; never starts a draft). */
export async function addToDraftAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PROFILES, 'EDIT');
    const scope = await getScope();
    const positionId = id(fd, 'positionId'), competencyId = id(fd, 'competencyId'), levelId = id(fd, 'levelId');
    const plan = await C.planLinks(db, company(user), scope, competencyId, [positionId], levelId, optText(fd, 'weight'));
    if (plan.rows[0].state === 'ALREADY_IN_DRAFT') throw new InputError('This competency is already in the draft.');
    await C.applyLinks(company(user), scope, competencyId, [positionId], levelId, plan.weight, plan.stamp, user, { onlyDraft: true });
    refresh(`/competencies/profiles/${positionId}`, `/competencies/${competencyId}`);
    return 'Added';
  });
}

export async function createDraftAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PROFILES, 'CREATE');
    const positionId = id(fd, 'positionId');
    await C.createProfileDraft(company(user), await getScope(), positionId, user);
    refresh(`/competencies/profiles/${positionId}`, '/competencies/profiles');
    return 'A draft version was created.';
  });
}

export async function updateItemAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PROFILES, 'EDIT');
    await C.updateItem(company(user), await getScope(), id(fd, 'itemId'), id(fd, 'levelId'), optText(fd, 'weight'), user);
    refresh(`/competencies/profiles/${text(fd, 'positionId')}`);
    return 'Saved';
  });
}

export async function removeItemAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PROFILES, 'EDIT');
    await C.removeItem(company(user), await getScope(), id(fd, 'itemId'), user);
    refresh(`/competencies/profiles/${text(fd, 'positionId')}`);
    return 'Removed';
  });
}

export async function moveItemAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PROFILES, 'EDIT');
    await C.moveItem(company(user), await getScope(), id(fd, 'itemId'), text(fd, 'dir') === 'up' ? 'up' : 'down', user);
    refresh(`/competencies/profiles/${text(fd, 'positionId')}`);
    return 'Saved';
  });
}

export async function setDraftDateAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PROFILES, 'EDIT');
    await C.setDraftDate(company(user), await getScope(), id(fd, 'profileId'), optText(fd, 'effectiveFrom'), user);
    refresh(`/competencies/profiles/${text(fd, 'positionId')}`);
    return 'Saved';
  });
}

export async function activateProfileAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PROFILES, 'APPROVE');
    await C.activateProfile(company(user), await getScope(), id(fd, 'profileId'), user);
    refresh(`/competencies/profiles/${text(fd, 'positionId')}`, '/competencies/profiles');
    return 'The profile version is active.';
  });
}

export async function discardDraftAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await gate(COMPETENCY_PROFILES, 'EDIT');
    await C.discardDraft(company(user), await getScope(), id(fd, 'profileId'), user);
    refresh(`/competencies/profiles/${text(fd, 'positionId')}`, '/competencies/profiles');
    return 'The draft was discarded.';
  });
}
