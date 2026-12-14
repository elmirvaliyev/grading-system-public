'use server';

import { redirect } from 'next/navigation';
import bcrypt from 'bcryptjs';
import { db } from '@/server/db';
import { authorize, hashPassword, signInResult, signOut } from '@/server/auth';
import { audit } from '@/server/audit';
import { InputError, run, text, raw, type ActionResult } from './helpers';

export async function loginAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  const email = text(fd, 'email').toLowerCase();
  const res = await signInResult(email, raw(fd, 'password'));
  if ('error' in res) {
    // the attempt is recorded (never the password); a known account is linked, an unknown e-mail is kept as text
    const known = email ? await db.user.findUnique({ where: { email }, select: { id: true, name: true, companyId: true } }) : null;
    await audit({ id: known?.id ?? null, name: known?.name ?? (email.slice(0, 120) || '(empty)'), companyId: known?.companyId ?? null },
      { action: 'FAILED_LOGIN', entity: 'User', entityLabel: email.slice(0, 120), entityId: known ? String(known.id) : null, description: res.error === 'suspended' ? 'company suspended' : 'wrong e-mail or password', companyId: known?.companyId ?? null });
    return { error: res.error === 'suspended' ? 'Access for your company is suspended. Contact the system provider.' : 'Wrong e-mail or password.' };
  }
  const user = res.user;
  await audit(user, { action: 'LOGIN', entity: 'User', entityLabel: user.email, entityId: String(user.id), companyId: user.companyId ?? null });
  redirect(user.role === 'PLATFORM' ? '/platform' : '/');
}

export async function logoutAction() {
  await signOut();
  redirect('/login');
}

export async function changePasswordAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize();
    const row = await db.user.findUniqueOrThrow({ where: { id: user.id } });
    if (!(await bcrypt.compare(raw(fd, 'current'), row.passwordHash))) throw new InputError('Current password is wrong.');
    const next = raw(fd, 'next');
    if (next.length < 8) throw new InputError('The new password must have at least 8 characters.');
    await db.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(next) } });
    await audit(user, { action: 'UPDATE', entity: 'User', entityLabel: user.email, field: 'password', oldValue: '•••', newValue: '•••' });
    return 'Password changed';
  });
}
