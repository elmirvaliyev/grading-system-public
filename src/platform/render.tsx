// Server-side rendering of configurable pages and generated entity screens.
// Everything here is built from the application's own components and classes, so pages created in
// the Page Builder automatically follow the branding and the selected language. Each data
// component checks the viewer's permission on its entity and applies the organisational scope.

import Link from 'next/link';
import { allowed, getScope, getSession } from '@/server/auth';
import { getLocale } from '@/i18n/server';
import { getI18n } from '@/i18n/server';
import { fmtCoef, fmtDateTime } from '@/lib/format';
import { ConfirmButton, EditDialog, Field } from '@/components/action-form';
import { BarChart } from '@/components/charts';
import { RecordDialog, RecordForm, TabsView, type FormField } from '@/components/record-form';
import { Badge } from '@/components/ui';
import { deleteRecordAction, transitionRecordAction } from '@/app/actions/platform';
import { aggregate, allOptions, availableTransitions, listRecords, loadEntity, type FieldOption, type FullEntity, type RecordView } from './entities';
import { entityRes } from './permissions';
import type { PageColumn, PageComponent, PageConfig } from './pages';

type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? '';
const WIDTH: Record<string, string> = { full: 'md:col-span-12', '1/2': 'md:col-span-6', '1/3': 'md:col-span-4', '2/3': 'md:col-span-8', '1/4': 'md:col-span-3' };

async function access(entity: FullEntity) {
  const m = entity.module?.code;
  const [view, create, edit, del, exp, approve] = await Promise.all((['VIEW', 'CREATE', 'EDIT', 'DELETE', 'EXPORT', 'APPROVE'] as const).map((a) => allowed(entityRes(entity.code), a, m)));
  return { view, create, edit, del, exp, approve };
}

export function toFormFields(entity: FullEntity, options: Record<string, FieldOption[]>, locale: string): FormField[] {
  return entity.fields.filter((f) => f.visible).map((f) => ({
    code: f.code, label: (locale === 'az' ? f.labelAz : f.labelEn) || f.code, type: f.type, required: f.required, multiple: f.multiple, editable: f.editable,
    visibleIf: f.visibleIf, defaultValue: f.defaultValue, min: f.min, max: f.max, maxLength: f.maxLength, formula: f.formula, options: options[f.code] ?? [],
  }));
}

/** Text shown for a stored value: lookup and option labels instead of ids, Yes/No, formatted numbers. */
export function display(field: { code: string; type: string }, value: unknown, options: Record<string, FieldOption[]>, yes: string, no: string): string {
  if (value === null || value === undefined || value === '') return '—';
  const label = (v: unknown) => options[field.code]?.find((o) => o.value === String(v))?.label ?? String(v);
  if (Array.isArray(value)) return value.length ? value.map(label).join(', ') : '—';
  if (field.type === 'boolean') return value === true ? yes : no;
  if (field.type === 'select' || field.type === 'lookup' || field.type === 'multiselect') return label(value);
  if (typeof value === 'number') return fmtCoef(value);
  return String(value);
}

async function Denied() {
  const { t } = await getI18n();
  return <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-500">{t('You do not have access to this data.')}</p>;
}

/** List of an entity's records with search, filters and the actions the viewer is allowed to use. */
export async function EntityGrid({ code, columns, search = true, filters = [], readOnly = false, title, searchParams, basePath }: {
  code: string; columns?: string[]; search?: boolean; filters?: string[]; readOnly?: boolean; title?: string; searchParams: SP; basePath: string;
}) {
  const [{ t }, locale, scope, user] = await Promise.all([getI18n(), getLocale(), getScope(), getSession()]);
  const entity = await loadEntity(code);
  if (!entity || !entity.active || !user) return <p className="text-sm text-slate-500">{t('Entity "{code}" is not available.', { code })}</p>;
  const can = await access(entity);
  if (!can.view) return <Denied />;
  const [all, options] = await Promise.all([listRecords(entity, scope), allOptions(entity, scope, locale)]);
  const fields = entity.fields.filter((f) => f.visible);
  const statusName = (c: string | null) => { const s = entity.workflow?.statuses.find((x) => x.code === c); return s ? (locale === 'az' ? s.nameAz : s.nameEn) : c ?? ''; };
  const shown = (columns?.length ? columns.map((c) => fields.find((f) => f.code === c)).filter((f): f is NonNullable<typeof f> => !!f)
    : fields.filter((f) => f.type !== 'textarea' && f.type !== 'attachment')).slice(0, 9);
  const yes = t('Yes'), no = t('No');

  const q = one(searchParams[`q_${code}`]).trim().toLowerCase();
  const active = filters.map((f) => [f, one(searchParams[`f_${code}_${f}`])] as const).filter(([, v]) => v);
  const rows = all.filter((r) => {
    for (const [f, v] of active) {
      const actual = f === '@status' ? r.status : r.data[f];
      if (Array.isArray(actual) ? !actual.includes(v) : String(actual ?? '') !== v) return false;
    }
    return !q || fields.some((f) => display(f, r.data[f.code], options, yes, no).toLowerCase().includes(q));
  });
  const formFields = toFormFields(entity, options, locale);
  const name = locale === 'az' ? entity.nameAz : entity.nameEn;
  const keep = Object.entries(searchParams).filter(([k]) => !k.startsWith(`q_${code}`) && !k.startsWith(`f_${code}_`));

  return (
    <div data-entity-grid={code}>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        {title && <h3 className="mr-auto text-sm font-semibold text-slate-800">{title}</h3>}
        {(search || filters.length > 0) && (
          <form className={`flex flex-wrap items-end gap-2 ${title ? '' : 'mr-auto'}`} action={basePath}>
            {keep.map(([k, v]) => <input key={k} type="hidden" name={k} value={one(v)} />)}
            {search && <input name={`q_${code}`} defaultValue={one(searchParams[`q_${code}`])} placeholder={t('Search')} className="input w-48" aria-label={t('Search')} />}
            {filters.map((f) => {
              const field = fields.find((x) => x.code === f);
              const opts = f === '@status' ? (entity.workflow?.statuses ?? []).map((s) => ({ value: s.code, label: statusName(s.code) })) : options[f] ?? [...new Set(all.map((r) => String(r.data[f] ?? '')).filter(Boolean))].map((v) => ({ value: v, label: v }));
              return (
                <select key={f} name={`f_${code}_${f}`} defaultValue={one(searchParams[`f_${code}_${f}`])} className="input w-44" aria-label={f === '@status' ? t('Status') : field ? (locale === 'az' ? field.labelAz : field.labelEn) : f}>
                  <option value="">{f === '@status' ? t('Status') : field ? (locale === 'az' ? field.labelAz : field.labelEn) : f}: {t('All')}</option>
                  {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              );
            })}
            <button className="btn">{t('Filter')}</button>
          </form>
        )}
        {can.exp && <a className="btn" href={`/api/records/export?entity=${code}`}>{t('Export to Excel')}</a>}
        {!readOnly && can.create && <RecordDialog entity={code} fields={formFields} label={t('Add')} title={t('Add — {name}', { name })} className="btn btn-primary" />}
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="tbl">
          <thead><tr>{shown.map((f) => <th key={f.code} className={f.type === 'number' || f.type === 'formula' ? 'num' : ''}>{locale === 'az' ? f.labelAz : f.labelEn}</th>)}{entity.workflow && <th>{t('Status')}</th>}{!readOnly && <th className="text-right">{t('Actions')}</th>}</tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={shown.length + 2} className="py-8 text-center text-sm text-slate-500">{t('No records.')}</td></tr>}
            {rows.map((r) => <Row key={r.id} r={r} />)}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-xs text-slate-500">{t('{n} of {m} records', { n: rows.length, m: all.length })}</p>
    </div>
  );

  function Row({ r }: { r: RecordView }) {
    const locked = !!entity!.workflow?.statuses.find((s) => s.code === r.status)?.readOnly;
    const moves = availableTransitions(entity!, r.status, user!.roleCode, user!.role === 'ADMIN', (p) => (p === 'APPROVE' ? can.approve : can.edit));
    return (
      <tr>
        {shown.map((f) => <td key={f.code} className={f.type === 'number' || (f.type === 'formula' && typeof r.data[f.code] === 'number') ? 'num' : ''}>{display(f, r.data[f.code], options, yes, no)}</td>)}
        {entity!.workflow && <td><Badge tone={locked ? 'green' : 'blue'}>{statusName(r.status)}</Badge></td>}
        {!readOnly && (
          <td className="whitespace-nowrap text-right">
            <span className="inline-flex flex-wrap justify-end gap-1">
              <RecordDialog entity={code} fields={formFields} record={r} readOnly label={t('View')} title={`${name} #${r.id}`} />
              {can.edit && !locked && <RecordDialog entity={code} fields={formFields} record={r} label={t('Edit')} title={t('Edit — {name}', { name: `${name} #${r.id}` })} />}
              {moves.map((m) => (
                <EditDialog key={m.id} action={transitionRecordAction} hidden={{ entity: code, id: r.id, to: m.toCode }} label={`→ ${statusName(m.toCode)}`} submitLabel={t('Confirm')}
                  title={t('Change status: {from} → {to}', { from: statusName(r.status), to: statusName(m.toCode) })}>
                  <Field label={m.commentRequired ? t('Comment (required)') : t('Comment')}><textarea name="comment" rows={3} className="input" required={m.commentRequired} /></Field>
                </EditDialog>
              ))}
              {can.del && !locked && (
                <ConfirmButton action={deleteRecordAction} hidden={{ entity: code, id: r.id }} className="btn btn-sm btn-danger" confirmLabel={t('Delete')} message={t('Delete "{what}"? This cannot be undone.', { what: `${name} #${r.id}` })}>{t('Delete')}</ConfirmButton>
              )}
            </span>
            <div className="text-[11px] text-slate-400">{fmtDateTime(r.updatedAt)}</div>
          </td>
        )}
      </tr>
    );
  }
}

async function records(code: string) {
  const entity = await loadEntity(code);
  if (!entity || !entity.active || !(await allowed(entityRes(entity.code), 'VIEW', entity.module?.code))) return null;
  return { entity, rows: await listRecords(entity, await getScope()) };
}

async function Component({ c, searchParams, basePath }: { c: PageComponent; searchParams: SP; basePath: string }) {
  const [{ t }, locale] = await Promise.all([getI18n(), getLocale()]);
  const tx = (base: string) => String((locale === 'az' ? c[`${base}Az`] : c[`${base}En`]) || c[`${base}En`] || c[`${base}Az`] || '');
  switch (c.type) {
    case 'heading': {
      const cls = c.level === '1' ? 'text-xl' : c.level === '3' ? 'text-sm' : 'text-base';
      return <h2 className={`${cls} font-semibold text-slate-900`}>{tx('text')}</h2>;
    }
    case 'text': return <p className="whitespace-pre-wrap text-sm text-slate-700">{tx('text')}</p>;
    case 'info': {
      const tone = c.tone === 'amber' ? 'border-amber-200 bg-amber-50 text-amber-900' : c.tone === 'green' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-brand-100 bg-brand-50 text-slate-800';
      return <div className={`rounded-md border px-4 py-3 text-sm ${tone}`}>{tx('title') && <div className="mb-0.5 font-semibold">{tx('title')}</div>}<div className="whitespace-pre-wrap">{tx('text')}</div></div>;
    }
    case 'button': return c.href ? <Link href={String(c.href)} className={`btn ${c.primary ? 'btn-primary' : ''}`}>{tx('label')}</Link> : null;
    case 'kpi': case 'progress': {
      const data = await records(String(c.entity));
      if (!data) return <Denied />;
      const value = aggregate(data.rows, String(c.agg), String(c.field || ''));
      const max = Number(c.max) || 100, pct = Math.max(0, Math.min(100, (value / max) * 100));
      return (
        <div className="card px-4 py-3">
          <div className="text-xs font-medium text-slate-500">{tx('label')}</div>
          <div className="mt-1 text-2xl font-semibold tabular-nums text-slate-900">{fmtCoef(Math.round(value * 100) / 100)}</div>
          {c.type === 'progress' && (
            <div className="mt-2">
              <div className="h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}><div className="h-full rounded-full bg-brand-600" style={{ width: `${pct}%` }} /></div>
              <div className="mt-1 text-xs text-slate-500">{t('{pct}% of {max}', { pct: Math.round(pct), max: fmtCoef(max) })}</div>
            </div>
          )}
        </div>
      );
    }
    case 'chart': {
      const data = await records(String(c.entity));
      if (!data) return <Denied />;
      const g = String(c.groupBy || '@status');
      const options = await allOptions(data.entity, await getScope(), locale);
      const field = data.entity.fields.find((f) => f.code === g);
      const groupLabel = (r: RecordView) => g === '@status'
        ? (() => { const s = data.entity.workflow?.statuses.find((x) => x.code === r.status); return s ? (locale === 'az' ? s.nameAz : s.nameEn) : r.status ?? '—'; })()
        : field ? display(field, r.data[g], options, t('Yes'), t('No')) : '—';
      const groups = new Map<string, RecordView[]>();
      for (const r of data.rows) { const k = groupLabel(r); groups.set(k, [...(groups.get(k) ?? []), r]); }
      const series = [...groups].map(([label, rows]) => ({ label, values: [Math.round(aggregate(rows, String(c.agg), String(c.field || '')) * 100) / 100] }));
      return (
        <div>
          {tx('title') && <h3 className="mb-2 text-sm font-semibold text-slate-800">{tx('title')}</h3>}
          {series.length ? <BarChart series={[tx('title') || t('Value')]} data={series} height={200} /> : <p className="py-6 text-center text-sm text-slate-500">{t('No records.')}</p>}
        </div>
      );
    }
    case 'datagrid':
      return <EntityGrid code={String(c.entity)} columns={c.columns as string[]} search={c.search === true} filters={(c.filters as string[]) ?? []} readOnly={c.readOnly === true} title={tx('title')} searchParams={searchParams} basePath={basePath} />;
    case 'form': {
      const entity = await loadEntity(String(c.entity));
      if (!entity || !entity.active) return null;
      if (!(await allowed(entityRes(entity.code), 'CREATE', entity.module?.code))) return <Denied />;
      const options = await allOptions(entity, await getScope(), locale);
      return <div>{tx('title') && <h3 className="mb-2 text-sm font-semibold text-slate-800">{tx('title')}</h3>}<RecordForm entity={entity.code} fields={toFormFields(entity, options, locale)} /></div>;
    }
    case 'tabs':
      return (
        <TabsView titles={(c.items ?? []).map((i) => (locale === 'az' ? i.titleAz : i.titleEn) || i.titleEn || i.titleAz)}>
          {(c.items ?? []).map((i, k) => <div key={k} className="space-y-4">{i.components.map((x, n) => <Component key={n} c={x} searchParams={searchParams} basePath={basePath} />)}</div>)}
        </TabsView>
      );
    case 'accordion':
      return (
        <div className="space-y-2">
          {(c.items ?? []).map((i, k) => (
            <details key={k} className="card">
              <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium text-slate-800">{(locale === 'az' ? i.titleAz : i.titleEn) || i.titleEn || i.titleAz}</summary>
              <div className="space-y-4 border-t border-slate-100 p-4">{i.components.map((x, n) => <Component key={n} c={x} searchParams={searchParams} basePath={basePath} />)}</div>
            </details>
          ))}
        </div>
      );
    default: return null;
  }
}

/** Renders a page configuration: rows of columns on a 12-part grid, each column optionally a card. */
export async function PageView({ config, searchParams, basePath }: { config: PageConfig; searchParams: SP; basePath: string }) {
  const locale = await getLocale();
  const column = (col: PageColumn, i: number) => {
    const title = (locale === 'az' ? col.titleAz : col.titleEn) || col.titleEn || col.titleAz;
    const body = <div className="space-y-4">{col.components.map((c, n) => <Component key={n} c={c} searchParams={searchParams} basePath={basePath} />)}</div>;
    return (
      <div key={i} className={`col-span-12 ${WIDTH[col.width] ?? WIDTH.full}`}>
        {col.card ? <section className="card">{title && <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-800">{title}</div>}<div className="p-4">{body}</div></section>
          : <>{title && <h3 className="mb-2 text-sm font-semibold text-slate-800">{title}</h3>}{body}</>}
      </div>
    );
  };
  return <div className="space-y-4" data-dynamic-page>{config.rows.map((row, r) => <div key={r} className="grid grid-cols-12 gap-4">{row.columns.map(column)}</div>)}</div>;
}
