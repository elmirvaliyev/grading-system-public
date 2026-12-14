'use server';

// Core HR master data: employees, assignments, user ↔ employee links, lookups and unit types.
// Every action checks the permission level, the Core HR grants and the organisational scope on the
// server; nothing relies on a hidden button.

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { authorize, getScope, permit, type SessionUser } from '@/server/auth';
import { CORE_LOOKUPS, moduleRes, type Action } from '@/platform/permissions';
import { addAssignment, createEmployee, endAssignment, linkUserToEmployee, setEmployeeActive, updateEmployee, type EmployeeInput } from '@/core/employees';
import { createJobRef, createLookupType, saveJobRef, saveLookupValue, saveUnitType, updateLookupType } from '@/core/lookups';
import { deleteListItem, moveListItem, type ListKind } from '@/core/lookup-admin';
import { flag, InputError, required, run, text, type ActionResult } from './helpers';

async function core(action: Action): Promise<SessionUser> {
  const user = await authorize('ADMIN', 'HR', 'VIEWER', 'STRUCTURE');
  await permit(moduleRes('core'), action);
  return user;
}
const company = (u: SessionUser) => u.companyId ?? 1;

function date(fd: FormData, key: string, label: string): Date | null {
  const v = text(fd, key);
  if (!v) return null;
  const d = new Date(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime())) throw new InputError(`${label}: enter the date as YYYY-MM-DD.`);
  return d;
}
const idOrNull = (fd: FormData, key: string) => (text(fd, key) ? Number(text(fd, key)) : null);

function employeeInput(fd: FormData): EmployeeInput {
  return {
    employeeNo: required(fd, 'employeeNo', 'Employee number'), firstName: required(fd, 'firstName', 'First name'), lastName: required(fd, 'lastName', 'Last name'),
    middleName: text(fd, 'middleName') || null, birthDate: date(fd, 'birthDate', 'Birth date'), genderId: idOrNull(fd, 'genderId'),
    email: text(fd, 'email') || null, phone: text(fd, 'phone') || null, statusId: idOrNull(fd, 'statusId'),
    hireDate: date(fd, 'hireDate', 'Hire date'), terminationDate: date(fd, 'terminationDate', 'Termination date'), terminationReasonId: idOrNull(fd, 'terminationReasonId'),
  };
}

export async function saveEmployeeAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const id = idOrNull(fd, 'id');
    const user = await core(id ? 'EDIT' : 'CREATE');
    const input = employeeInput(fd);
    if (id) {
      const version = text(fd, 'version');
      await updateEmployee(company(user), await getScope(), id, input, version ? new Date(version) : null, user);
      revalidatePath(`/core/employees/${id}`);
      return 'Saved';
    }
    // a Structure Manager could not see an employee without an assignment in their units
    if ((await getScope()) !== null) throw new InputError('Only users with organisation-wide access can add employees.');
    const e = await createEmployee(company(user), input, user);
    revalidatePath('/core/employees');
    redirect(`/core/employees/${e.id}`);
  });
}

export async function setEmployeeActiveAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await core('EDIT');
    const active = flag(fd, 'active');
    await setEmployeeActive(company(user), await getScope(), Number(text(fd, 'id')), active, user);
    revalidatePath('/core/employees', 'layout');
    return active ? 'Activated' : 'Deactivated';
  });
}

export async function addAssignmentAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await core('EDIT');
    const employeeId = Number(text(fd, 'employeeId'));
    const positionId = Number(text(fd, 'positionId'));
    if (!positionId) throw new InputError('Choose the position.');
    const startDate = date(fd, 'startDate', 'Start date');
    if (!startDate) throw new InputError('Start date is required.');
    await addAssignment(company(user), await getScope(), employeeId, { positionId, startDate, employmentTypeId: idOrNull(fd, 'employmentTypeId'), isPrimary: flag(fd, 'isPrimary') }, user);
    revalidatePath(`/core/employees/${employeeId}`);
    return 'Assignment added';
  });
}

export async function endAssignmentAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await core('EDIT');
    const endDate = date(fd, 'endDate', 'End date');
    if (!endDate) throw new InputError('End date is required.');
    await endAssignment(company(user), await getScope(), Number(text(fd, 'id')), endDate, user);
    revalidatePath('/core/employees', 'layout');
    return 'Assignment ended';
  });
}

/** Links a login account to an employee: Company Administrator only (Users & Access). */
export async function linkUserEmployeeAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN');
    await linkUserToEmployee(company(user), Number(text(fd, 'userId')), idOrNull(fd, 'employeeId'), user);
    revalidatePath('/admin/users');
    return 'Saved';
  });
}

// ───────────────────────────── lookups (Admin Panel)
//
// The reference lists have their own resource (B4.1): core:lookups, parent module core. The page stays
// at the Administrator permission level; on top of that every action needs its core:lookups right.

async function lookups(action: Action): Promise<SessionUser> {
  const user = await authorize('ADMIN');
  await permit(CORE_LOOKUPS, action, 'core');
  return user;
}
const kindOf = (fd: FormData): ListKind => { const k = text(fd, 'kind'); if (k === 'family' || k === 'category' || k === 'unitType' || k === 'value') return k; throw new InputError('Unknown list.'); };
const desc = (fd: FormData) => ({ descriptionAz: text(fd, 'descriptionAz') || null, descriptionEn: text(fd, 'descriptionEn') || null });

export async function createLookupTypeAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await lookups('CREATE');
    const type = await createLookupType(company(user), { code: required(fd, 'code', 'Code'), nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn'), parentTypeId: idOrNull(fd, 'parentTypeId') }, user);
    redirect(`/admin/lookups?list=${type.id}`);
  });
}

export async function updateLookupTypeAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await lookups('EDIT');
    await updateLookupType(company(user), Number(text(fd, 'id')), { nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn'), parentTypeId: null, active: flag(fd, 'active') }, user);
    revalidatePath('/admin/lookups');
    return 'Saved';
  });
}

export async function saveLookupValueAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await lookups(idOrNull(fd, 'id') ? 'EDIT' : 'CREATE');
    await saveLookupValue(company(user), Number(text(fd, 'typeId')), idOrNull(fd, 'id'), {
      code: text(fd, 'code'), labelAz: text(fd, 'labelAz'), labelEn: text(fd, 'labelEn'), sortOrder: null,
      parentValueId: idOrNull(fd, 'parentValueId'), active: flag(fd, 'active'), metadataJson: text(fd, 'metadataJson') || null, ...desc(fd),
    }, user);
    revalidatePath('/admin/lookups');
    return 'Saved';
  });
}

export async function saveUnitTypeAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await lookups(idOrNull(fd, 'id') ? 'EDIT' : 'CREATE');
    await saveUnitType(company(user), idOrNull(fd, 'id'), { code: text(fd, 'code'), nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn'), sortOrder: null, active: flag(fd, 'active'), ...desc(fd) }, user);
    revalidatePath('/admin/lookups');
    return 'Saved';
  });
}

/** Adds a job family or category (B4.1): administrators only, on the Lookups page. */
export async function createJobRefAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await lookups('CREATE');
    await createJobRef(company(user), text(fd, 'kind') === 'category' ? 'category' : 'family', { nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn') || null, gradingKey: text(fd, 'gradingKey'), groupName: text(fd, 'groupName'), ...desc(fd) }, user);
    revalidatePath('/admin/lookups');
    return 'Saved';
  });
}

export async function saveJobRefAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await lookups('EDIT');
    await saveJobRef(company(user), text(fd, 'kind') === 'category' ? 'category' : 'family', Number(text(fd, 'id')), { nameAz: text(fd, 'nameAz'), nameEn: text(fd, 'nameEn') || null, active: flag(fd, 'active'), ...desc(fd) }, user);
    revalidatePath('/admin/lookups');
    return 'Saved';
  });
}

/** One place up or down in any of the four lists; audited (src/core/lookup-admin.ts). */
export async function moveListItemAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await lookups('EDIT');
    await moveListItem(company(user), kindOf(fd), Number(text(fd, 'id')), text(fd, 'dir') === 'up' ? -1 : 1, user);
    revalidatePath('/admin/lookups');
    return 'Saved';
  });
}

/** Deletes an entry nothing uses; otherwise the reasons are shown and deactivation is the way (src/core/lookup-admin.ts). */
export async function deleteListItemAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await lookups('DELETE');
    await deleteListItem(company(user), kindOf(fd), Number(text(fd, 'id')), user);
    revalidatePath('/admin/lookups');
    return 'Deleted';
  });
}
