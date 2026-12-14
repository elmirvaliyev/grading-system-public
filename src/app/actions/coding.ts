'use server';

// Structure coding: the company's scheme and the administrator's DRAFT map (roadmap B4.4).
// Administrator level and the EDIT right on core:structure, checked here on the server. These actions
// only prepare the draft; applying a ready branch is the approval (applyBranchAction) and needs the
// APPROVE right on core:structure as well. No action creates a curation in the active structure.

import { revalidatePath } from 'next/cache';
import { authorize, permit, type SessionUser } from '@/server/auth';
import { CORE_STRUCTURE } from '@/platform/permissions';
import { applyBranch, deleteDraftCuration, discardDraft, evaluateDraft, prepareScheme, rebaseDraft, renameSegment, saveDraftCuration, setUnitDecision, startDraft } from '@/core/coding-draft';
import { CoreError } from '@/core/lookups';
import { enableAutoPcode } from '@/core/position-codes';
import { run, text, type ActionResult } from './helpers';

async function coding(): Promise<SessionUser> {
  const user = await authorize('ADMIN');
  await permit(CORE_STRUCTURE, 'EDIT', 'core');
  return user;
}
const company = (u: SessionUser) => u.companyId ?? 1;
const num = (fd: FormData, key: string) => { const v = text(fd, key); if (!/^\d+$/.test(v)) throw new CoreError('Record not found.'); return Number(v); };
const numOrNull = (fd: FormData, key: string) => (text(fd, key) ? num(fd, key) : null);
const done = (msg = 'Saved') => { revalidatePath('/structures/coding'); return msg; };

export async function prepareSchemeAction(_: ActionResult): Promise<ActionResult> {
  return run(async () => { const user = await coding(); await prepareScheme(company(user), user); return done(); });
}

export async function renameSegmentAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await coding(); await renameSegment(company(user), num(fd, 'id'), { nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn') }, user); return done(); });
}

/** Switches automatic PCODE on (B4.5): needs the scheme and units with a coding level. */
export async function enableAutoPcodeAction(_: ActionResult): Promise<ActionResult> {
  return run(async () => { const user = await coding(); await enableAutoPcode(company(user), user); revalidatePath('/positions'); return done('Automatic PCODE switched on'); });
}

export async function startDraftAction(_: ActionResult): Promise<ActionResult> {
  return run(async () => { const user = await coding(); await startDraft(company(user), user); return done('Draft started'); });
}

export async function discardDraftAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await coding(); await discardDraft(company(user), num(fd, 'draftId'), user); return done('Draft discarded'); });
}

export async function rebaseDraftAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await coding(); await rebaseDraft(company(user), num(fd, 'draftId'), user); return done('Draft based on the current structure'); });
}

/** decision: '' (no decision), 'EXCLUDED' (not coded) or the id of a coding level; curationId optional. */
export async function setDecisionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await coding();
    const raw = text(fd, 'decision');
    const input = raw === '' ? { decision: 'UNDECIDED' as const } : raw === 'EXCLUDED' ? { decision: 'EXCLUDED' as const } : { decision: 'LEVEL' as const, segmentId: num(fd, 'decision'), curationId: numOrNull(fd, 'curationId') };
    await setUnitDecision(company(user), num(fd, 'draftId'), num(fd, 'unitId'), input, user);
    return done();
  });
}

/**
 * Approves and applies one ready branch of the draft (src/core/coding-draft.ts, applyBranch): its units get
 * their coding level and code. version = when the draft was last changed, as the page showed it.
 */
export async function applyBranchAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await coding();
    await permit(CORE_STRUCTURE, 'APPROVE', 'core');
    const applied = await applyBranch(company(user), num(fd, 'draftId'), num(fd, 'unitId'), text(fd, 'version') || null, user);
    revalidatePath('/positions');
    return done(`Applied: ${applied.length} unit(s) coded`);
  });
}

/** Takes over the suggestion for one unit, as computed on the server now (never as posted). */
export async function acceptProposalAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await coding();
    const unitId = num(fd, 'unitId');
    const ev = await evaluateDraft(company(user));
    const row = ev.rows.find((r) => r.unit.id === unitId);
    const segment = ev.scheme?.segments.find((s) => s.code === row?.proposal.level);
    if (!ev.draft || !row || !segment) throw new CoreError('There is no suggestion to take over for this unit.');
    await setUnitDecision(company(user), ev.draft.id, unitId, { decision: 'LEVEL', segmentId: segment.id, curationId: null }, user);
    return done();
  });
}

export async function saveDraftCurationAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await coding();
    await saveDraftCuration(company(user), num(fd, 'draftId'), numOrNull(fd, 'id'), { nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn') || null, headPositionId: numOrNull(fd, 'headPositionId') }, user);
    return done();
  });
}

export async function deleteDraftCurationAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await coding(); await deleteDraftCuration(company(user), num(fd, 'draftId'), num(fd, 'id'), user); return done('Deleted'); });
}
