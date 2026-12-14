'use server';

// Curation heads and their dated unit assignments (src/core/curation.ts). Administrator level and the
// EDIT right on core:structure, checked here on the server.

import { revalidatePath } from 'next/cache';
import { authorize, permit, type SessionUser } from '@/server/auth';
import { CORE_POSITIONS, CORE_STRUCTURE } from '@/platform/permissions';
import { recodePositions } from '@/core/position-codes';
import { assignUnit, createHead, deleteFutureAssignment, endAssignment, parseDay, setHeadActive } from '@/core/curation';
import { CoreError } from '@/core/lookups';
import { run, text, type ActionResult } from './helpers';

async function curator(): Promise<SessionUser> {
  const user = await authorize('ADMIN');
  await permit(CORE_STRUCTURE, 'EDIT', 'core');
  return user;
}
const company = (u: SessionUser) => u.companyId ?? 1;
const num = (fd: FormData, key: string) => { const v = text(fd, key); if (!/^\d+$/.test(v)) throw new CoreError('Record not found.'); return Number(v); };
const date = (fd: FormData, key: string, required: boolean) => {
  const v = text(fd, key);
  if (!v) { if (required) throw new CoreError('Give the date.'); return null; }
  const d = parseDay(v);
  if (!d) throw new CoreError('Not a valid date (use YYYY-MM-DD or DD.MM.YYYY)');
  return d;
};
const done = (msg = 'Saved') => { revalidatePath('/structures/curation'); revalidatePath('/structures/coding'); return msg; };

export async function createHeadAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await curator(); const h = await createHead(company(user), num(fd, 'employeeId'), text(fd, 'note') || null, user); return done(`Curation head added: KK ${h.code}`); });
}

export async function setHeadActiveAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await curator(); const active = text(fd, 'active') === 'true'; await setHeadActive(company(user), num(fd, 'id'), active, user); return done(active ? 'Activated' : 'Deactivated'); });
}

export async function assignUnitAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await curator();
    await assignUnit(company(user), { orgUnitId: num(fd, 'orgUnitId'), headId: num(fd, 'headId'), validFrom: date(fd, 'validFrom', true)!, validTo: date(fd, 'validTo', false), reason: text(fd, 'reason') }, user);
    return done();
  });
}

export async function endAssignmentAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await curator(); await endAssignment(company(user), num(fd, 'id'), date(fd, 'validTo', true)!, text(fd, 'reason'), user); return done(); });
}

export async function deleteFutureAssignmentAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await curator(); await deleteFutureAssignment(company(user), num(fd, 'id'), user); return done('Deleted'); });
}

/** Approves the re-coding shown in the preview (the positions listed there; nothing else). */
export async function recodeAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await curator();
    await permit(CORE_POSITIONS, 'EDIT', 'core');
    const ids = text(fd, 'positionIds').split(',').filter((x) => /^\d+$/.test(x)).map(Number);
    if (!ids.length) throw new CoreError('There is nothing to re-code.');
    const changed = await recodePositions(company(user), text(fd, 'reason'), user, ids);
    revalidatePath('/positions');
    return done(`Re-coded: ${changed.length} position(s)`);
  });
}
