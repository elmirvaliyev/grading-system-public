'use server';

// Evaluation periods (src/server/periods.ts). Administrator or HR level; preparing a period needs the grading
// EDIT right, a status change the APPROVE right on grading:periods (inherited from the grading module).

import { revalidatePath } from 'next/cache';
import { authorize, permit, type SessionUser } from '@/server/auth';
import { GRADING_PERIODS, moduleRes } from '@/platform/permissions';
import { activatePeriod, createPeriod, deletePeriod, prepareFromPeriod, updatePeriod, type PeriodInput } from '@/server/periods';
import { recalculate } from '@/server/evaluation';
import { archivePeriod, closePeriod, reopenPeriod } from '@/server/period-close';
import { parseDay } from '@/core/curation';
import { InputError, run, text, type ActionResult } from './helpers';

const company = (u: SessionUser) => u.companyId ?? 1;
const num = (fd: FormData, key: string) => { const v = text(fd, key); if (!/^\d+$/.test(v)) throw new InputError('Record not found.'); return Number(v); };
const date = (fd: FormData, key: string) => { const v = text(fd, key); if (!v) return null; const d = parseDay(v); if (!d) throw new InputError('Not a valid date (use YYYY-MM-DD or DD.MM.YYYY)'); return d; };
const input = (fd: FormData): PeriodInput => ({ name: text(fd, 'name'), startDate: date(fd, 'startDate'), endDate: date(fd, 'endDate'), note: text(fd, 'note') || null });
const done = (msg = 'Saved') => { revalidatePath('/', 'layout'); return msg; };

async function preparer() {
  const user = await authorize('ADMIN', 'HR');
  await permit(moduleRes('grading'), 'EDIT');
  return user;
}
async function approver() {
  const user = await authorize('ADMIN', 'HR');
  await permit(GRADING_PERIODS, 'APPROVE', 'grading');
  return user;
}

export async function savePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await preparer();
    const id = text(fd, 'id');
    if (id) await updatePeriod(company(user), num(fd, 'id'), input(fd), user);
    else await createPeriod(company(user), input(fd), user);
    return done();
  });
}

export async function deletePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await preparer(); await deletePeriod(company(user), num(fd, 'id'), user); return done('Deleted'); });
}

export async function activatePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await approver();
    await activatePeriod(company(user), num(fd, 'id'), num(fd, 'modelVersionId'), user, (p, tx) => recalculate(p, tx));
    return done('Period activated');
  });
}

/** ACTIVE → CLOSED: the last calculation and the snapshot, in one transaction. */
export async function closePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await approver(); const snap = await closePeriod(company(user), num(fd, 'id'), user); return done(`Period closed: snapshot ${snap.closeNo}`); });
}

export async function archivePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await approver(); await archivePeriod(company(user), num(fd, 'id'), user); return done('Period archived'); });
}

/** One step back (ARCHIVED → CLOSED, CLOSED → ACTIVE): the administrator only, with a reason. */
export async function reopenPeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN');
    await permit(GRADING_PERIODS, 'APPROVE', 'grading');
    await reopenPeriod(company(user), num(fd, 'id'), text(fd, 'reason'), user);
    return done('Period reopened');
  });
}

/** A draft period takes the participants of an earlier one; copying the answers is a separate choice. */
export async function preparePeriodAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await preparer();
    const r = await prepareFromPeriod(company(user), num(fd, 'id'), { sourcePeriodId: num(fd, 'sourcePeriodId'), versionId: num(fd, 'modelVersionId'), copyAnswers: text(fd, 'copyAnswers') === 'on' }, user);
    return done(`Prepared: ${r.added} position(s), answers copied for ${r.copied}`);
  });
}
