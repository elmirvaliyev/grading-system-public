// The fields of the employee form (create and edit). Reference values come from the central lookups:
// active values, plus the value the employee already has even if it was deactivated since.

import type { Employee } from '@prisma/client';
import { lookupChoices, lookupLabel, SYSTEM_LOOKUPS } from '@/core/lookups';
import type { Locale } from '@/i18n/core';

const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '');

export async function EmployeeFields({ companyId, e, t, locale }: { companyId: number; e: Employee | null; t: (k: string) => string; locale: Locale }) {
  const [genders, statuses, reasons] = await Promise.all([
    lookupChoices(companyId, SYSTEM_LOOKUPS.GENDER, [e?.genderId]),
    lookupChoices(companyId, SYSTEM_LOOKUPS.EMPLOYEE_STATUS, [e?.statusId]),
    lookupChoices(companyId, SYSTEM_LOOKUPS.TERMINATION_REASON, [e?.terminationReasonId]),
  ]);
  const select = (name: string, label: string, values: typeof genders, current: number | null | undefined) => (
    <label className="block"><span className="label">{label}</span>
      <select name={name} defaultValue={current ?? ''} className="input">
        <option value="">—</option>
        {values.map((v) => <option key={v.id} value={v.id}>{lookupLabel(v, locale)}{v.active ? '' : ` (${t('inactive')})`}</option>)}
      </select>
    </label>
  );
  const input = (name: string, label: string, value: string | null | undefined, type = 'text', required = false) => (
    <label className="block"><span className="label">{label}{required && <span className="text-red-600"> *</span>}</span>
      <input name={name} type={type} defaultValue={value ?? ''} required={required} className="input" />
    </label>
  );
  return (
    <div className="grid gap-3 md:grid-cols-3">
      {input('employeeNo', t('Employee number'), e?.employeeNo, 'text', true)}
      {input('lastName', t('Last name'), e?.lastName, 'text', true)}
      {input('firstName', t('First name'), e?.firstName, 'text', true)}
      {input('middleName', t('Middle name'), e?.middleName)}
      {input('birthDate', t('Birth date'), day(e?.birthDate), 'date')}
      {select('genderId', t('Gender'), genders, e?.genderId)}
      {input('email', t('E-mail'), e?.email, 'email')}
      {input('phone', t('Phone'), e?.phone)}
      {select('statusId', t('Employee status'), statuses, e?.statusId)}
      {input('hireDate', t('Hire date'), day(e?.hireDate), 'date')}
      {input('terminationDate', t('Termination date'), day(e?.terminationDate), 'date')}
      {select('terminationReasonId', t('Termination reason'), reasons, e?.terminationReasonId)}
    </div>
  );
}
