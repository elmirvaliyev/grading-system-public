import Link from 'next/link';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { curationOverview, day } from '@/core/curation';
import { ActionButton, ConfirmButton, EditDialog, Field } from '@/components/action-form';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { SearchSelect } from '@/components/search-select';
import { assignUnitAction, createHeadAction, deleteFutureAssignmentAction, endAssignmentAction, recodeAction, setHeadActiveAction } from '@/app/actions/curation';
import { pcodeAlignment } from '@/core/position-codes';
import { ActionForm, SubmitButton } from '@/components/action-form';

export const dynamic = 'force-dynamic';

/**
 * Curation heads (roadmap B4.4): persons with a fixed KK code, and the units given to them for a date
 * range — apart from the official tree. Administrators only.
 */
export default async function CurationPage() {
  const user = await requireUser('ADMIN');
  const { t } = await getI18n();
  const [o, align] = await Promise.all([curationOverview(user.companyId ?? 1), pcodeAlignment(user.companyId ?? 1)]);
  const activeHeads = o.heads.filter((h) => h.active);
  const headLabel = (h: { code: string; name: string }) => `KK ${h.code} · ${h.name}`;

  return (
    <>
      <PageHeader title={t('Curation')} subtitle={t('Curation heads are persons with their own KK code; units are given to them for a date range. The official structure (parent units) does not change.')}>
        <Link href="/structures/coding" className="btn">{t('Structure coding')}</Link>
        <Link href="/structures" className="btn">← {t('Organisational Structure')}</Link>
      </PageHeader>

      <Notice tone="blue">{t('A unit gives its curation head to its sub-units, unless a sub-unit has a head of its own for that date. Units without a head have KK = 00. A KK code belongs to its person for good: it is never given to anyone else, also after deactivation.')}</Notice>

      <Card title={t('PCODE re-coding')} className="mt-4" pad={false}>
        <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">{t('A change of the curation head never changes a PCODE by itself. Positions whose code no longer carries the KK of today’s head are listed here with the code they would get (a preview, not reserved); they get it only when you approve. A change dated in the future becomes due on its date — there is no scheduler, it appears here then.')}</p>
        {align.pending.length === 0 ? <p className="px-4 py-3 text-sm text-slate-600" data-recode-none>{t('All automatic PCODEs carry the KK of today’s curation head.')}</p> : (
          <>
            <table className="tbl" data-recode-pending>
              <thead><tr><th>{t('Position')}</th><th>{t('Unit')}</th><th>{t('Current code')}</th><th>KK</th><th>{t('New code (preview)')}</th><th>{t('In effect since')}</th></tr></thead>
              <tbody>{align.pending.map((x) => (
                <tr key={x.positionId} data-recode={x.positionId}>
                  <td className="text-xs">{x.title}</td><td className="text-xs">{x.unitCode} {x.unitName}</td><td className="font-mono text-xs">{x.pcode}</td>
                  <td className="font-mono text-xs">{x.oldKk} → {x.newKk}</td>
                  <td className="font-mono text-xs">{x.previewCode ?? '—'}{x.problem && <span className="block font-sans text-red-700">{t(x.problem)}</span>}</td>
                  <td className="text-xs">{x.since ?? '—'}</td>
                </tr>
              ))}</tbody>
            </table>
            <ActionForm action={recodeAction} hidden={{ positionIds: align.pending.map((x) => x.positionId).join(',') }} className="flex flex-wrap items-end gap-2 px-4 py-3">
              <Field label={t('Reason')}><input name="reason" required className="input" /></Field>
              <SubmitButton className="btn btn-primary">{t('Approve the re-coding')}</SubmitButton>
              <span className="text-xs text-slate-500">{t('The old codes stay in the history; ids, evaluations and assignments stay linked; closed periods keep the codes they had.')}</span>
            </ActionForm>
          </>
        )}
        {align.planned.length > 0 && (
          <div className="border-t border-slate-100 px-4 py-2 text-xs" data-recode-planned>
            <b>{t('Dated in the future')}:</b>
            <ul className="ml-5 list-disc">{align.planned.map((p) => <li key={p.assignmentId}>{t('{unit} → KK {kk} from {from}: {n} position(s) with an automatic PCODE become due then', { unit: p.unit, kk: p.kk, from: p.from, n: p.positions })}</li>)}</ul>
          </div>
        )}
      </Card>

      <Card title={t('Curation heads')} className="mt-4" pad={false} action={
        <EditDialog action={createHeadAction} title={t('New curation head')} label={t('Add')} className="btn btn-sm btn-primary" keepValues>
          <Field label={t('Employee')} hint={t('A person from the employee list; the next free KK code is given automatically.')}><SearchSelect name="employeeId" source="employees" required /></Field>
          <Field label={t('Note')}><input name="note" className="input" /></Field>
        </EditDialog>}>
        {o.heads.length === 0 ? <p className="px-4 py-3 text-sm text-slate-600">{t('No curation head yet. Add one from the employee list.')}</p> : (
          <table className="tbl" data-curation-heads>
            <thead><tr><th>KK</th><th>{t('Person')}</th><th>{t('Position (information)')}</th><th>{t('Status')}</th><th className="num">{t('Units today (direct / with inherited)')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {o.heads.map((h) => (
                <tr key={h.id} data-head={h.code}>
                  <td className="font-mono">{h.code}</td>
                  <td><Link href={`/core/employees/${h.employeeId}`} className="underline">{h.name}</Link> <span className="text-xs text-slate-500">{h.employeeNo}</span></td>
                  <td className="text-xs">{h.position ? `${h.position.pcode} · ${h.position.titleDetail || h.position.title}` : <span className="text-slate-400">{t('no current position')}</span>}</td>
                  <td>{h.active ? <Badge tone="green">{t('active')}</Badge> : <Badge tone="slate">{t('inactive')}</Badge>}</td>
                  <td className="num">{h.directUnits} / {h.allUnits}</td>
                  <td className="text-right">
                    <ActionButton action={setHeadActiveAction} hidden={{ id: h.id, active: String(!h.active) }}>{h.active ? t('Deactivate') : t('Activate')}</ActionButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title={t('Units and their curation heads')} className="mt-4" pad={false}>
        <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">{t('Today: {date}. "direct" = given to this unit; "inherited" = from the unit above. A change for units whose positions have automatic PCODEs is followed by the re-coding above (preview, approval).', { date: o.today })}</p>
        <table className="tbl" data-curation-units>
          <thead><tr><th>{t('Unit')}</th><th>{t('Curation head today')}</th><th>{t('Assignments')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {o.units.map((u) => {
              const e = u.effective;
              const head = e ? o.heads.find((h) => h.id === e.headId) : undefined;
              const from = e && !e.direct ? o.units.find((x) => x.id === e.fromUnitId) : undefined;
              return (
                <tr key={u.id} data-unit={u.id}>
                  <td style={{ paddingLeft: `${0.75 + (u.depth - 1) * 1.25}rem` }}><span className="font-mono text-xs text-slate-500">{u.code}</span> {u.name} <span className="text-xs text-slate-400">{u.type}</span></td>
                  <td className="text-xs" data-effective={e ? `${e.code}:${e.direct ? 'direct' : 'inherited'}` : '00'}>
                    {e && head ? <>{headLabel(head)} {e.direct ? <Badge tone="green">{t('direct')}</Badge> : <Badge tone="slate">{t('inherited from {unit}', { unit: from?.code ?? from?.name ?? '' })}</Badge>}</> : <span className="text-slate-400">KK 00 — {t('no curation head')}</span>}
                  </td>
                  <td className="text-xs">
                    {u.assignments.map((a) => (
                      <div key={a.id} className="flex flex-wrap items-center gap-1">
                        <span className="font-mono">KK {a.head.code}</span> {a.head.employee.fullName} · {day(a.validFrom)} – {a.validTo ? day(a.validTo) : t('open')} <span className="text-slate-400">({a.reason})</span>
                        {(!a.validTo || day(a.validTo) >= o.today) && (
                          <EditDialog action={endAssignmentAction} hidden={{ id: a.id }} title={t('End the assignment')} label={t('End')} className="btn btn-sm" keepValues>
                            <Field label={t('Last day')}><input name="validTo" type="date" defaultValue={o.today} required className="input" /></Field>
                            <Field label={t('Reason')}><input name="reason" required className="input" /></Field>
                          </EditDialog>
                        )}
                        {day(a.validFrom) > o.today && <ConfirmButton action={deleteFutureAssignmentAction} hidden={{ id: a.id }} className="btn btn-sm" message={t('Remove this assignment? It has not started yet.')} confirmLabel={t('Delete')}>{t('Delete')}</ConfirmButton>}
                      </div>
                    ))}
                  </td>
                  <td className="text-right">
                    {activeHeads.length > 0 && (
                      <EditDialog action={assignUnitAction} hidden={{ orgUnitId: u.id }} title={t('Give the unit to a curation head')} label={t('Assign')} className="btn btn-sm" keepValues>
                        <Field label={t('Curation head')}><select name="headId" required className="input">{activeHeads.map((h) => <option key={h.id} value={h.id}>{headLabel(h)}</option>)}</select></Field>
                        <Field label={t('From')}><input name="validFrom" type="date" defaultValue={o.today} required className="input" /></Field>
                        <Field label={t('To (empty = open)')}><input name="validTo" type="date" className="input" /></Field>
                        <Field label={t('Reason')}><input name="reason" required className="input" /></Field>
                      </EditDialog>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>
    </>
  );
}
