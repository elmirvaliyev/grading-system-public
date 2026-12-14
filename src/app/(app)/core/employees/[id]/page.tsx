import Link from 'next/link';
import { getActivePeriod } from '@/server/periods';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { allowed, requireAccess } from '@/server/auth';
import { moduleRes } from '@/platform/permissions';
import { getActiveVersion } from '@/server/model-repo';
import { getResultViews } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { getEmployee } from '@/core/employees';
import { lookupChoices, lookupLabel, SYSTEM_LOOKUPS } from '@/core/lookups';
import { ActionForm, EditDialog, Field, SubmitButton } from '@/components/action-form';
import { ActiveBadge, ToggleActive } from '@/components/manage';
import { SearchSelect } from '@/components/search-select';
import { Badge, Card, Empty, GradeBadge, PageHeader } from '@/components/ui';
import { fmtDate, fmtDateTime, fmtMoney, fmtScore } from '@/lib/format';
import { addAssignmentAction, endAssignmentAction, saveEmployeeAction, setEmployeeActiveAction } from '@/app/actions/core';
import { EmployeeFields } from '../fields';

export const dynamic = 'force-dynamic';

/** Employee 360°: personal data, current position and unit, employment history, grade, login account, changes. */
export default async function EmployeePage({ params }: { params: Promise<{ id: string }> }) {
  const { user, scope } = await requireAccess();
  const { t, locale } = await getI18n();
  const companyId = user.companyId ?? 1;
  const e = await getEmployee(companyId, scope, Number((await params).id));
  if (!e) notFound();
  const [canEdit, seeGrading, seeAudit] = await Promise.all([allowed(moduleRes('core'), 'EDIT'), allowed(moduleRes('grading'), 'VIEW'), Promise.resolve(user.role === 'ADMIN')]);
  const current = e.assignments.filter((a) => a.status === 'ACTIVE');
  const primary = current.find((a) => a.isPrimary) ?? current[0];
  const period = seeGrading && primary ? await getActivePeriod() : null;
  const result = period && primary ? (await getResultViews(period, scope)).find((r) => r.positionId === primary.positionId) : undefined;
  const path = primary ? await unitPath(primary.orgUnitId) : [];
  const employmentTypes = canEdit ? await lookupChoices(companyId, SYSTEM_LOOKUPS.EMPLOYMENT_TYPE) : [];
  const history = seeAudit ? await db.auditLog.findMany({ where: { companyId, entity: { in: ['Employee', 'Assignment'] }, OR: [{ entity: 'Employee', entityId: String(e.id) }, { entity: 'Assignment', entityId: { in: e.assignments.map((a) => String(a.id)) } }] }, orderBy: { id: 'desc' }, take: 30 }) : [];
  const accountRole = e.user ? await db.role.findUnique({ where: { code: e.user.role } }) : null;
  // the same assignment in replaced structure versions (step F): its unit, code and position name on those days, when
  // they differ from today's — an activation lets the assignment of an employee who stays follow a moved position
  const frozen = await db.assignmentVersion.findMany({ where: { companyId, assignmentId: { in: e.assignments.map((a) => a.id) }, version: { status: 'ARCHIVED' } }, orderBy: { versionId: 'asc' },
    select: { assignmentId: true, orgUnitId: true, unitRow: { select: { name: true } }, positionRow: { select: { pcode: true, title: true, titleDetail: true } }, version: { select: { id: true, name: true, effectiveFrom: true, effectiveTo: true } } } });
  const earlier = (a: (typeof e.assignments)[number]) => frozen.filter((f) => f.assignmentId === a.id && (f.orgUnitId !== a.orgUnitId || f.unitRow?.name !== a.orgUnit.name || (f.positionRow && f.positionRow.pcode !== a.position.pcode)));
  const row = (label: string, value: React.ReactNode) => <div className="flex justify-between gap-3 border-b border-slate-100 py-1.5 text-sm last:border-0"><span className="text-slate-500">{label}</span><span className="text-right font-medium">{value || '—'}</span></div>;

  return (
    <>
      <PageHeader title={e.fullName} subtitle={<>{e.employeeNo} · <ActiveBadge active={e.active} /></>}>
        <Link href="/core/employees" className="btn">← {t('Employees')}</Link>
        {canEdit && (
          <EditDialog action={saveEmployeeAction} hidden={{ id: e.id, version: e.updatedAt.toISOString() }} title={t('Edit employee')} label={t('Edit')} className="btn" wide>
            <EmployeeFields companyId={companyId} e={e} t={t} locale={locale} />
          </EditDialog>
        )}
        {canEdit && <ToggleActive action={setEmployeeActiveAction} hidden={{ id: e.id }} active={e.active} what={e.fullName} effect={t('The employee and the employment history are kept; an inactive employee is not offered in new records.')} />}
      </PageHeader>

      <div className="grid gap-4 lg:grid-cols-3" data-employee-360>
        <Card title={t('Personal data')}>
          {row(t('Employee number'), e.employeeNo)}
          {row(t('Birth date'), e.birthDate ? fmtDate(e.birthDate) : '')}
          {row(t('Gender'), lookupLabel(e.gender, locale))}
          {row(t('E-mail'), e.email)}
          {row(t('Phone'), e.phone)}
          {row(t('Employee status'), <>{lookupLabel(e.status, locale)}{e.status && !e.status.active && <Badge>{t('inactive value')}</Badge>}</>)}
          {row(t('Hire date'), e.hireDate ? fmtDate(e.hireDate) : '')}
          {e.terminationDate && row(t('Termination date'), fmtDate(e.terminationDate))}
          {e.terminationReason && row(t('Termination reason'), lookupLabel(e.terminationReason, locale))}
        </Card>
        <Card title={t('Position and structure')}>
          {primary ? (
            <>
              {row(t('Position'), <Link className="text-blue-700 hover:underline" href={`/positions/${primary.positionId}`}>{primary.position.pcode} · {primary.position.titleDetail || primary.position.title}</Link>)}
              {row(t('Organisational unit'), path.join(' › '))}
              {row(t('Since'), fmtDate(primary.startDate))}
              {row(t('Employment type'), lookupLabel(primary.employmentType, locale))}
              {current.length > 1 && row(t('Other current assignments'), current.length - 1)}
            </>
          ) : <Empty>{t('No current assignment')}</Empty>}
        </Card>
        <Card title={t('Grade and salary range')}>
          {!seeGrading ? <Empty>{t('You do not have access to grading data.')}</Empty> : !result ? <Empty>{t('The position is not evaluated in the active model.')}</Empty> : (
            <>
              {row(t('Evaluation period'), period?.name)}
              {row(t('Score'), fmtScore(result.total))}
              {row(t('Grade'), <GradeBadge grade={result.grade} />)}
              {row(t('Salary range'), result.salaryMin !== null ? `${fmtMoney(result.salaryMin)} – ${fmtMoney(result.salaryMax)}` : '')}
              <p className="mt-2 text-xs text-slate-500">{t('Grades belong to the position, not to the person; they are calculated by the grading model.')}</p>
            </>
          )}
        </Card>
      </div>

      <Card title={t('Assignments')} className="mt-4" pad={false}>
        {e.assignments.length === 0 ? <Empty>{t('No assignments yet.')}</Empty> : (
          <table className="tbl" data-assignments>
            <thead><tr><th>{t('Position')}</th><th>{t('Organisational unit')}</th><th>{t('Start date')}</th><th>{t('End date')}</th><th>{t('Employment type')}</th><th>{t('Primary')}</th><th>{t('Status')}</th>{canEdit && <th className="text-right">{t('Actions')}</th>}</tr></thead>
            <tbody>
              {e.assignments.map((a) => (
                <tr key={a.id}>
                  <td>{a.position.pcode} · {a.position.titleDetail || a.position.title}</td>
                  <td className="text-xs">{a.orgUnit.name}
                    {earlier(a).map((f) => (
                      <Link key={f.version.id} href={`/structures/archive/${f.version.id}`} className="block text-slate-500 hover:underline" data-assignment-earlier={f.version.id}>
                        {t('until {date}: {unit} ({code}) — {version}', { date: fmtDate(f.version.effectiveTo), unit: f.unitRow?.name ?? '—', code: f.positionRow?.pcode ?? '—', version: f.version.name })}
                      </Link>
                    ))}
                  </td>
                  <td className="text-xs">{fmtDate(a.startDate)}</td>
                  <td className="text-xs">{a.endDate ? fmtDate(a.endDate) : '—'}</td>
                  <td className="text-xs">{lookupLabel(a.employmentType, locale) || '—'}</td>
                  <td>{a.isPrimary ? t('Yes') : t('No')}</td>
                  <td>{a.status === 'ACTIVE' ? <Badge tone="green">{t('Current')}</Badge> : <Badge>{t('Ended')}</Badge>}</td>
                  {canEdit && (
                    <td className="text-right">
                      {a.status === 'ACTIVE' && (
                        <EditDialog action={endAssignmentAction} hidden={{ id: a.id }} title={t('End assignment')} label={t('End')} submitLabel={t('End assignment')}>
                          <Field label={t('End date')}><input type="date" name="endDate" required className="input" /></Field>
                        </EditDialog>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {canEdit && e.active && (
          <div className="border-t border-slate-100 p-4">
            <h3 className="mb-2 text-sm font-semibold">{t('New assignment')}</h3>
            <ActionForm action={addAssignmentAction} hidden={{ employeeId: e.id }} className="grid items-end gap-3 md:grid-cols-[minmax(0,2fr)_10rem_12rem_auto_auto]">
              <Field label={t('Position')}><SearchSelect name="positionId" source="positions" required /></Field>
              <Field label={t('Start date')}><input type="date" name="startDate" required className="input" /></Field>
              <Field label={t('Employment type')}>
                <select name="employmentTypeId" className="input"><option value="">—</option>{employmentTypes.map((v) => <option key={v.id} value={v.id}>{lookupLabel(v, locale)}</option>)}</select>
              </Field>
              <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="isPrimary" defaultChecked /> {t('Primary')}</label>
              <SubmitButton>{t('Add')}</SubmitButton>
            </ActionForm>
            <p className="mt-2 text-xs text-slate-500">{t('A new primary assignment ends the current primary one on the day before it starts. Only existing, active positions can be chosen.')}</p>
          </div>
        )}
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title={t('Login account')}>
          {e.user ? (
            <>{row(t('E-mail'), e.user.email)}{row(t('Role'), accountRole ? (locale === 'az' ? accountRole.nameAz : accountRole.nameEn) : e.user.role)}{row(t('Status'), <ActiveBadge active={e.user.active} />)}</>
          ) : <Empty>{t('No login account is linked to this employee.')}</Empty>}
          <p className="mt-2 text-xs text-slate-500">{t('Accounts are provisioned by the system provider and linked to employees in Users & Roles.')}</p>
        </Card>
        {seeAudit && (
          <Card title={t('Change history')} pad={false}>
            {history.length === 0 ? <Empty>{t('No changes recorded.')}</Empty> : (
              <table className="tbl text-xs">
                <thead><tr><th>{t('When')}</th><th>{t('User')}</th><th>{t('Action')}</th><th>{t('Field')}</th><th>{t('Old value')}</th><th>{t('New value')}</th></tr></thead>
                <tbody>{history.map((h) => <tr key={h.id}><td>{fmtDateTime(h.createdAt)}</td><td>{h.userName}</td><td>{t(h.action)} · {t(h.entity)}</td><td>{h.field ?? ''}</td><td>{h.oldValue ?? ''}</td><td>{h.newValue ?? ''}</td></tr>)}</tbody>
              </table>
            )}
          </Card>
        )}
      </div>
    </>
  );
}

async function unitPath(id: number): Promise<string[]> {
  const out: string[] = [];
  let cur = await db.orgUnit.findUnique({ where: { id } });
  while (cur && out.length < 6) { if (cur.name) out.unshift(cur.name); cur = cur.parentId ? await db.orgUnit.findUnique({ where: { id: cur.parentId } }) : null; }
  return out;
}
