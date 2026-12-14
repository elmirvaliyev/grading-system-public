import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { EditDialog, Field } from '@/components/action-form';
import { DeleteButton } from '@/components/manage';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { deleteStatusAction, deleteTransitionAction, saveStatusAction, saveTransitionAction, saveWorkflowAction } from '@/app/actions/platform';

export default async function WorkflowsPage() {
  await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const [workflows, roles] = await Promise.all([
    db.workflow.findMany({ include: { statuses: { orderBy: { sortOrder: 'asc' } }, transitions: true, entities: true }, orderBy: { id: 'asc' } }),
    db.role.findMany({ where: { active: true } }),
  ]);
  const nm = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);
  const names = (
    <div className="grid grid-cols-2 gap-3">
      <Field label={t('Name (AZ)')}><input name="nameAz" required className="input" /></Field>
      <Field label={t('Name (EN)')}><input name="nameEn" required className="input" /></Field>
    </div>
  );

  return (
    <>
      <PageHeader title={t('Workflows')} subtitle={t('Statuses a record moves through, who may move it, and when it becomes read-only')}>
        <EditDialog action={saveWorkflowAction} title={t('Add workflow')} label={t('Add')} className="btn btn-primary">
          <Field label={t('Code')}><input name="code" required className="input font-mono" /></Field>{names}
        </EditDialog>
      </PageHeader>
      <Notice tone="blue">{t('Attach a workflow to an entity in Entities & Forms. New records start in the initial status; a status change is allowed only along a configured transition, for the listed roles, and only with the stated permission. Every change is written to the audit log.')}</Notice>
      {workflows.length === 0 && <Card><p className="text-sm text-slate-500">{t('No workflows yet.')}</p></Card>}
      {workflows.map((w) => {
        const statusName = (c: string) => { const s = w.statuses.find((x) => x.code === c); return s ? nm(s) : c; };
        const statusFields = (s?: (typeof w.statuses)[number]) => (
          <>
            {!s && <Field label={t('Code')}><input name="code" required className="input font-mono" /></Field>}
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={s?.nameAz ?? ''} required className="input" /></Field>
              <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={s?.nameEn ?? ''} required className="input" /></Field>
            </div>
            <Field label={t('Order')}><input name="sortOrder" defaultValue={s?.sortOrder ?? w.statuses.length + 1} required className="input num" /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isInitial" defaultChecked={s?.isInitial ?? false} /> {t('Initial status of new records')}</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="readOnly" defaultChecked={s?.readOnly ?? false} /> {t('Records in this status are read-only')}</label>
          </>
        );
        const transitionFields = (tr?: (typeof w.transitions)[number]) => {
          const chosen = tr ? (JSON.parse(tr.roles) as string[]) : [];
          return (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('From status')}><select name="fromCode" defaultValue={tr?.fromCode ?? ''} className="input">{w.statuses.map((s) => <option key={s.code} value={s.code}>{nm(s)}</option>)}</select></Field>
                <Field label={t('To status')}><select name="toCode" defaultValue={tr?.toCode ?? ''} className="input">{w.statuses.map((s) => <option key={s.code} value={s.code}>{nm(s)}</option>)}</select></Field>
              </div>
              <Field label={t('Permission needed on the entity')}><select name="permission" defaultValue={tr?.permission ?? 'EDIT'} className="input"><option value="EDIT">{t('Edit')}</option><option value="APPROVE">{t('Approve')}</option></select></Field>
              <fieldset><legend className="label">{t('Roles that may do this (none ticked = any role with the permission)')}</legend>
                <div className="flex flex-wrap gap-3 text-sm">{roles.map((r) => <label key={r.code} className="flex items-center gap-1.5"><input type="checkbox" name="roles" value={r.code} defaultChecked={chosen.includes(r.code)} /> {nm(r)}</label>)}</div>
              </fieldset>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="commentRequired" defaultChecked={tr?.commentRequired ?? false} /> {t('A comment is required')}</label>
            </>
          );
        };
        return (
          <Card key={w.id} className="mt-4" title={<>{nm(w)} <span className="ml-2 font-mono text-xs font-normal text-slate-500">{w.code}</span></>}
            action={<span className="text-xs text-slate-500">{t('Used by')}: {w.entities.map((e) => nm(e)).join(', ') || '—'}</span>}>
            <div className="grid gap-4 xl:grid-cols-2">
              <div>
                <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold text-slate-800">{t('Statuses')}</h3>
                  <EditDialog action={saveStatusAction} hidden={{ workflowId: w.id }} title={t('Add status')} label={t('Add')} className="btn btn-sm">{statusFields()}</EditDialog></div>
                <table className="tbl">
                  <thead><tr><th className="num">{t('Order')}</th><th>{t('Status')}</th><th>{t('Code')}</th><th /><th className="text-right">{t('Actions')}</th></tr></thead>
                  <tbody>{w.statuses.map((s) => (
                    <tr key={s.id}><td className="num">{s.sortOrder}</td><td className="font-medium">{nm(s)}</td><td className="font-mono text-xs">{s.code}</td>
                      <td>{s.isInitial && <Badge tone="blue">{t('initial')}</Badge>} {s.readOnly && <Badge>{t('read-only')}</Badge>}</td>
                      <td className="whitespace-nowrap text-right"><span className="inline-flex gap-1">
                        <EditDialog action={saveStatusAction} hidden={{ workflowId: w.id, id: s.id }} title={t('Edit — {name}', { name: s.code })} label={t('Edit')}>{statusFields(s)}</EditDialog>
                        <DeleteButton action={deleteStatusAction} hidden={{ id: s.id }} what={nm(s)} />
                      </span></td></tr>
                  ))}</tbody>
                </table>
              </div>
              <div>
                <div className="mb-2 flex items-center justify-between"><h3 className="text-sm font-semibold text-slate-800">{t('Allowed status changes')}</h3>
                  {w.statuses.length > 1 && <EditDialog action={saveTransitionAction} hidden={{ workflowId: w.id }} title={t('Add status change')} label={t('Add')} className="btn btn-sm">{transitionFields()}</EditDialog>}</div>
                <table className="tbl">
                  <thead><tr><th>{t('From status')}</th><th>{t('To status')}</th><th>{t('Who')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
                  <tbody>{w.transitions.map((tr) => {
                    const rl = JSON.parse(tr.roles) as string[];
                    return (
                      <tr key={tr.id}><td>{statusName(tr.fromCode)}</td><td>→ {statusName(tr.toCode)}</td>
                        <td className="text-xs">{rl.length ? rl.join(', ') : t('any role')} · {t(tr.permission === 'APPROVE' ? 'Approve' : 'Edit')}{tr.commentRequired && ` · ${t('comment required')}`}</td>
                        <td className="whitespace-nowrap text-right"><span className="inline-flex gap-1">
                          <EditDialog action={saveTransitionAction} hidden={{ workflowId: w.id, id: tr.id }} title={`${statusName(tr.fromCode)} → ${statusName(tr.toCode)}`} label={t('Edit')}>{transitionFields(tr)}</EditDialog>
                          <DeleteButton action={deleteTransitionAction} hidden={{ id: tr.id }} what={`${statusName(tr.fromCode)} → ${statusName(tr.toCode)}`} />
                        </span></td></tr>
                    );
                  })}</tbody>
                </table>
              </div>
            </div>
          </Card>
        );
      })}
    </>
  );
}
