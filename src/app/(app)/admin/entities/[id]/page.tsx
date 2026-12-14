import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { FIELD_TYPES, FORMULA_FUNCTION_NAMES, LOOKUP_SOURCES } from '@/platform/entities';
import { EditDialog, Field } from '@/components/action-form';
import { ActiveBadge, DeleteButton } from '@/components/manage';
import { Badge, Card, Notice, PageHeader } from '@/components/ui';
import { deleteEntityAction, deleteFieldAction, saveEntityAction, saveFieldAction } from '@/app/actions/platform';

const TYPE_LABEL: Record<string, string> = {
  text: 'Text input', textarea: 'Long text', number: 'Number input', date: 'Date input', select: 'Dropdown', multiselect: 'Multi-select',
  boolean: 'Yes/No field', lookup: 'Lookup (connected data)', formula: 'Formula (calculated)', attachment: 'Attachment field',
};
const SOURCE_LABEL: Record<string, string> = { positions: 'Positions', orgUnits: 'Organisational units', users: 'Users (e.g. manager)', roles: 'Roles', grades: 'Grades' };

/** Entity editor = form builder: every field of the generated form is configured here. */
export default async function EntityEditor({ params }: { params: Promise<{ id: string }> }) {
  await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const entity = await db.entity.findUnique({ where: { id: Number((await params).id) || 0 }, include: { fields: { orderBy: { sortOrder: 'asc' } }, module: true, workflow: true, _count: { select: { records: true } } } });
  if (!entity) notFound();
  const [modules, workflows, others] = await Promise.all([db.module.findMany({ orderBy: { sortOrder: 'asc' } }), db.workflow.findMany(), db.entity.findMany({ where: { active: true }, orderBy: { code: 'asc' } })]);
  const hidden = { entityId: entity.id };
  const sourceName = (s: string | null) => (!s ? '' : s.startsWith('entity:') ? `${t('Entity')}: ${(() => { const e = others.find((o) => o.code === s.slice(7)); return e ? (locale === 'az' ? e.nameAz : e.nameEn) : s.slice(7); })()}` : t(SOURCE_LABEL[s] ?? s));
  const lookups = entity.fields.filter((f) => f.type === 'lookup' && !f.multiple);

  const fields = (f?: (typeof entity.fields)[number]) => (
    <>
      <div className="grid grid-cols-3 gap-3">
        {!f && <Field label={t('Code')}><input name="code" required className="input font-mono" placeholder="goal_weight" /></Field>}
        <Field label={t('Label (AZ)')}><input name="labelAz" defaultValue={f?.labelAz ?? ''} required className="input" /></Field>
        <Field label={t('Label (EN)')}><input name="labelEn" defaultValue={f?.labelEn ?? ''} required className="input" /></Field>
        <Field label={t('Field type')}><select name="type" defaultValue={f?.type ?? 'text'} className="input">{FIELD_TYPES.map((x) => <option key={x} value={x}>{t(TYPE_LABEL[x])}</option>)}</select></Field>
        <Field label={t('Display order')}><input name="sortOrder" defaultValue={f?.sortOrder ?? entity.fields.length + 1} required className="input num" /></Field>
        <Field label={t('Default value')}><input name="defaultValue" defaultValue={f?.defaultValue ?? ''} className="input" /></Field>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <label className="flex items-center gap-1.5"><input type="checkbox" name="required" defaultChecked={f?.required ?? false} /> {t('Required')}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" name="visible" defaultChecked={f?.visible ?? true} /> {t('Visible')}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" name="editable" defaultChecked={f?.editable ?? true} /> {t('Editable')}</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" name="active" defaultChecked={f?.active ?? true} /> {t('Active')}</label>
      </div>
      <fieldset className="rounded-md border border-slate-200 p-3">
        <legend className="px-1 text-xs font-semibold text-slate-600">{t('Data source (dropdowns and lookups)')}</legend>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('Lookup takes its values from')}>
            <select name="source" defaultValue={f?.source ?? ''} className="input">
              <option value="">{t('(none)')}</option>
              {LOOKUP_SOURCES.map((s) => <option key={s} value={s}>{t(SOURCE_LABEL[s])}</option>)}
              {others.map((e) => <option key={e.code} value={`entity:${e.code}`}>{t('Entity')}: {locale === 'az' ? e.nameAz : e.nameEn}</option>)}
            </select>
          </Field>
          <label className="flex items-center gap-1.5 self-end pb-2 text-sm"><input type="checkbox" name="multiple" defaultChecked={f?.multiple ?? false} /> {t('Allow several values (many-to-many)')}</label>
        </div>
        <Field label={t('Dropdown options')} hint={t('One per line: value | label AZ | label EN')}>
          <textarea name="options" rows={3} className="input font-mono text-xs" defaultValue={f ? (JSON.parse(f.options) as { value: string; labelAz: string; labelEn: string }[]).map((o) => `${o.value} | ${o.labelAz} | ${o.labelEn}`).join('\n') : ''} />
        </Field>
      </fieldset>
      <fieldset className="rounded-md border border-slate-200 p-3">
        <legend className="px-1 text-xs font-semibold text-slate-600">{t('Validation and rules')}</legend>
        <div className="grid grid-cols-3 gap-3">
          <Field label={t('Minimum')}><input name="min" defaultValue={f?.min ?? ''} className="input num" /></Field>
          <Field label={t('Maximum')}><input name="max" defaultValue={f?.max ?? ''} className="input num" /></Field>
          <Field label={t('Maximum length')}><input name="maxLength" defaultValue={f?.maxLength ?? ''} className="input num" /></Field>
        </div>
        <Field label={t('Formula (for calculated fields)')} hint={t('Uses the codes of the other fields, e.g. goal_score * 60% + competency_score * 40%. Functions: IF, AND, OR, NOT, MIN, MAX, SUM, ABS, ROUND, {extra}.', { extra: FORMULA_FUNCTION_NAMES.join(', ') })}>
          <textarea name="formula" rows={2} className="input font-mono text-xs" defaultValue={f?.formula ?? ''} spellCheck={false} />
        </Field>
        <Field label={t('Visible only if')} hint={t('A condition on other fields, e.g. needs_plan or score < 50. Empty = always visible.')}>
          <input name="visibleIf" defaultValue={f?.visibleIf ?? ''} className="input font-mono text-xs" spellCheck={false} />
        </Field>
      </fieldset>
    </>
  );

  return (
    <>
      <PageHeader title={locale === 'az' ? entity.nameAz : entity.nameEn} subtitle={<span className="flex items-center gap-2"><span className="font-mono">{entity.code}</span><ActiveBadge active={entity.active} />· {t('{n} records', { n: entity._count.records })}</span>}>
        <Link href="/admin/entities" className="btn">← {t('Entities & Forms')}</Link>
        <Link href={`/e/${entity.code}`} className="btn">{t('Open the generated screen')}</Link>
        <Link href={`/admin/access?resource=entity:${entity.code}`} className="btn">{t('Permissions')}</Link>
        <EditDialog action={saveEntityAction} hidden={{ id: entity.id }} title={t('Entity settings')} label={t('Edit')} className="btn">
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={entity.nameAz} required className="input" /></Field>
            <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={entity.nameEn} required className="input" /></Field>
            <Field label={t('Module')}><select name="moduleId" defaultValue={entity.moduleId ?? ''} className="input"><option value="">{t('(none)')}</option>{modules.map((m) => <option key={m.id} value={m.id}>{locale === 'az' ? m.nameAz : m.nameEn}</option>)}</select></Field>
            <Field label={t('Workflow')}><select name="workflowId" defaultValue={entity.workflowId ?? ''} className="input"><option value="">{t('(none)')}</option>{workflows.map((w) => <option key={w.id} value={w.id}>{locale === 'az' ? w.nameAz : w.nameEn}</option>)}</select></Field>
            <Field label={t('Scope field')} hint={t('The lookup that ties a record to an organisational unit; restricted users then see only records of their structure.')}>
              <select name="scopeField" defaultValue={entity.scopeField ?? ''} className="input"><option value="">{t('(none — shared catalogue)')}</option>{lookups.map((f) => <option key={f.code} value={f.code}>{locale === 'az' ? f.labelAz : f.labelEn}</option>)}</select>
            </Field>
            <Field label={t('Title field')} hint={t('Shown when another entity refers to a record.')}>
              <select name="titleField" defaultValue={entity.titleField ?? ''} className="input"><option value="">{t('(automatic)')}</option>{entity.fields.map((f) => <option key={f.code} value={f.code}>{locale === 'az' ? f.labelAz : f.labelEn}</option>)}</select>
            </Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={entity.active} /> {t('Active')}</label>
        </EditDialog>
        <DeleteButton action={deleteEntityAction} hidden={{ id: entity.id }} what={entity.code} note={entity._count.records ? t('It has records, so the system will refuse; deactivate it instead.') : undefined} />
      </PageHeader>
      <Notice tone="blue">{t('These fields are the form. Their order, labels, types, defaults, validation, data sources and visibility are used everywhere the entity appears: the generated screen, data grids and forms on pages, and the Excel export.')}</Notice>
      <Card pad={false} title={t('Fields')} action={<EditDialog action={saveFieldAction} hidden={hidden} title={t('Add field')} label={t('Add')} className="btn btn-primary btn-sm" wide>{fields()}</EditDialog>}>
        <table className="tbl">
          <thead><tr><th className="num">{t('Order')}</th><th>{t('Label')}</th><th>{t('Code')}</th><th>{t('Field type')}</th><th>{t('Data source / rule')}</th><th>{t('Options')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {entity.fields.map((f) => (
              <tr key={f.id}>
                <td className="num">{f.sortOrder}</td>
                <td className="font-medium">{locale === 'az' ? f.labelAz : f.labelEn}<div className="text-xs font-normal text-slate-400">{locale === 'az' ? f.labelEn : f.labelAz}</div></td>
                <td className="font-mono text-xs">{f.code}</td>
                <td className="text-xs">{t(TYPE_LABEL[f.type] ?? f.type)}{f.multiple && ` · ${t('several')}`}</td>
                <td className="max-w-sm text-xs">{f.type === 'lookup' ? sourceName(f.source) : f.type === 'formula' ? <code>{f.formula}</code> : f.visibleIf ? <>{t('Visible only if')}: <code>{f.visibleIf}</code></> : ''}{entity.scopeField === f.code && <span className="ml-2"><Badge tone="blue">{t('scope')}</Badge></span>}</td>
                <td className="text-xs">{[f.required && t('Required'), !f.visible && t('hidden'), !f.editable && t('read-only'), f.defaultValue && `${t('default')}: ${f.defaultValue}`, f.min && `≥ ${f.min}`, f.max && `≤ ${f.max}`].filter(Boolean).join(' · ')}</td>
                <td><ActiveBadge active={f.active} /></td>
                <td className="whitespace-nowrap text-right">
                  <span className="inline-flex gap-1">
                    <EditDialog action={saveFieldAction} hidden={{ ...hidden, id: f.id }} title={t('Edit — {name}', { name: f.code })} label={t('Edit')} wide>{fields(f)}</EditDialog>
                    <DeleteButton action={deleteFieldAction} hidden={{ id: f.id }} what={f.code} note={entity._count.records ? t('Records already hold values, so the system will refuse; untick Active instead.') : undefined} />
                  </span>
                </td>
              </tr>
            ))}
            {entity.fields.length === 0 && <tr><td colSpan={8} className="py-8 text-center text-sm text-slate-500">{t('No fields yet. Add the first field.')}</td></tr>}
          </tbody>
        </table>
      </Card>
    </>
  );
}
