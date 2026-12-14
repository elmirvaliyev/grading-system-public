'use server';

// Platform Administration: companies, licences and the provisioning of licensed accounts.
// Every action starts with authorizePlatform(): a Company Administrator who posts one of these
// forms directly is refused here, whatever the screen shows.

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { authorizePlatform } from '@/server/auth';
import { createCompany, provisionUser, setCompanyStatus, setUserActive, updateCompany, type CompanyInput } from '@/server/licensing';
import { flag, InputError, raw, required, run, text, type ActionResult } from './helpers';

function date(fd: FormData, key: string): Date | null {
  const v = text(fd, key);
  if (!v) return null;
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) throw new InputError('Enter the date as YYYY-MM-DD.');
  return d;
}
function companyInput(fd: FormData): CompanyInput {
  const seats = text(fd, 'licensedUsers');
  return { name: required(fd, 'name', 'Company name'), plan: text(fd, 'plan'), licensedUsers: seats === '' ? 0 : Number(seats), startDate: date(fd, 'startDate'), expiryDate: date(fd, 'expiryDate'), notes: text(fd, 'notes') || null };
}

export async function createCompanyAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorizePlatform();
    const company = await createCompany(companyInput(fd), user);
    revalidatePath('/platform', 'layout');
    redirect(`/platform/companies/${company.id}`);
  });
}

export async function updateCompanyAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorizePlatform();
    await updateCompany(Number(text(fd, 'id')), companyInput(fd), user);
    revalidatePath('/platform', 'layout');
    return 'License saved';
  });
}

export async function setCompanyStatusAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorizePlatform();
    const suspend = flag(fd, 'suspend');
    await setCompanyStatus(Number(text(fd, 'id')), suspend ? 'SUSPENDED' : 'ACTIVE', user);
    revalidatePath('/platform', 'layout');
    return suspend ? 'Company suspended' : 'Company reactivated';
  });
}

/** The only way a licensed account comes into existence. */
export async function provisionUserAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorizePlatform();
    await provisionUser({ companyId: Number(text(fd, 'companyId')), email: required(fd, 'email', 'E-mail'), name: required(fd, 'name', 'Name'), role: text(fd, 'role'), password: raw(fd, 'password') }, user);
    revalidatePath('/platform', 'layout');
    return 'User provisioned';
  });
}

export async function platformToggleUserAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorizePlatform();
    const active = flag(fd, 'active');
    await setUserActive(Number(text(fd, 'id')), active, { ...user, platform: true });
    revalidatePath('/platform', 'layout');
    return active ? 'Activated' : 'Deactivated';
  });
}
