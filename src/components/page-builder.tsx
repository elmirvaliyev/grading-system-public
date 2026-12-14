'use client';

// Layout builder for configurable pages: rows → columns → components from a fixed library.
// The result is plain configuration (JSON); the server validates it again when it is saved.

import { Fragment, useActionState, useState } from 'react';
import { savePageDraftAction } from '@/app/actions/platform';
import { useI18n } from '@/i18n/client';
import { COMPONENTS, WIDTHS, type PageColumn, type PageComponent, type PageConfig, type PropDef, type Width } from '@/platform/pages';
import { Message, SubmitButton } from './action-form';

export interface BuilderEntity { code: string; name: string; fields: { code: string; label: string }[]; hasWorkflow: boolean }
const LAYOUTS: [string, Width[]][] = [['1 column', ['full']], ['2 columns', ['1/2', '1/2']], ['3 columns', ['1/3', '1/3', '1/3']], ['2/3 + 1/3', ['2/3', '1/3']], ['4 columns', ['1/4', '1/4', '1/4', '1/4']]];
const move = <T,>(list: T[], i: number, d: number): T[] => { const j = i + d; if (j < 0 || j >= list.length) return list; const out = [...list]; [out[i], out[j]] = [out[j], out[i]]; return out; };
const blank = (type: string): PageComponent => ({ type, ...(COMPONENTS[type].container ? { items: [{ titleAz: '', titleEn: '', components: [] }] } : {}) });

export function PageBuilder({ pageId, initial, entities }: { pageId: number; initial: PageConfig; entities: BuilderEntity[] }) {
  const { t } = useI18n();
  const [state, formAction] = useActionState(savePageDraftAction, {});
  const [config, setConfig] = useState<PageConfig>(initial);
  const setRows = (rows: PageConfig['rows']) => setConfig({ rows });
  const setColumn = (r: number, c: number, patch: Partial<PageColumn>) => setRows(config.rows.map((row, i) => (i !== r ? row : { columns: row.columns.map((col, k) => (k !== c ? col : { ...col, ...patch })) })));

  // plain functions, not components: defining components here would remount the inputs on every keystroke
  function renderProp(p: PropDef, comp: PageComponent, onChange: (v: unknown) => void) {
    const v = comp[p.key];
    const entity = entities.find((e) => e.code === comp.entity);
    const fieldChoices = [...(entity?.hasWorkflow ? [{ code: '@status', label: t('Status') }] : []), ...(entity?.fields ?? [])];
    const label = <span className="label">{t(p.label)}</span>;
    if (p.kind === 'bool') return <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v === true} onChange={(e) => onChange(e.target.checked)} /> {t(p.label)}</label>;
    if (p.kind === 'textarea') return <label className="block md:col-span-2">{label}<textarea value={String(v ?? '')} onChange={(e) => onChange(e.target.value)} rows={2} className="input" /></label>;
    if (p.kind === 'select') return <label className="block">{label}<select value={String(v ?? p.options![0])} onChange={(e) => onChange(e.target.value)} className="input">{p.options!.map((o) => <option key={o}>{o}</option>)}</select></label>;
    if (p.kind === 'entity') return <label className="block">{label}<select value={String(v ?? '')} onChange={(e) => onChange(e.target.value)} className="input"><option value="">{t('choose…')}</option>{entities.map((e) => <option key={e.code} value={e.code}>{e.name}</option>)}</select></label>;
    if (p.kind === 'field') return <label className="block">{label}<select value={String(v ?? '')} onChange={(e) => onChange(e.target.value)} className="input"><option value="">{t('(none)')}</option>{fieldChoices.map((f) => <option key={f.code} value={f.code}>{f.label}</option>)}</select></label>;
    if (p.kind === 'fields') {
      const chosen = Array.isArray(v) ? (v as string[]) : [];
      return (
        <div className="md:col-span-2">{label}
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
            {fieldChoices.map((f) => <label key={f.code} className="flex items-center gap-1.5"><input type="checkbox" checked={chosen.includes(f.code)} onChange={(e) => onChange(e.target.checked ? [...chosen, f.code] : chosen.filter((x) => x !== f.code))} /> {f.label}</label>)}
            {!fieldChoices.length && <span className="text-xs text-slate-400">{t('Choose an entity first.')}</span>}
          </div>
        </div>
      );
    }
    return <label className="block">{label}<input value={String(v ?? '')} onChange={(e) => onChange(p.kind === 'number' ? e.target.value.replace(',', '.') : e.target.value)} className={`input ${p.kind === 'href' ? 'font-mono' : ''}`} inputMode={p.kind === 'number' ? 'decimal' : undefined} /></label>;
  }

  function renderList(list: PageComponent[], onChange: (l: PageComponent[]) => void, depth: number): React.ReactNode {
    const types = Object.entries(COMPONENTS).filter(([, d]) => depth < 2 || !d.container);
    return (
      <div className="space-y-2">
        {list.map((comp, i) => {
          const def = COMPONENTS[comp.type];
          const patch = (p: Partial<PageComponent>) => onChange(list.map((x, k) => (k === i ? { ...x, ...p } : x)));
          return (
            <div key={i} className="rounded-md border border-slate-200 bg-white p-2.5">
              <div className="mb-2 flex items-center gap-1">
                <span className="mr-auto text-xs font-semibold uppercase tracking-wide text-brand-700">{t(def.label)}</span>
                <button type="button" className="btn btn-sm" onClick={() => onChange(move(list, i, -1))} aria-label={t('Move up')}>↑</button>
                <button type="button" className="btn btn-sm" onClick={() => onChange(move(list, i, 1))} aria-label={t('Move down')}>↓</button>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => onChange(list.filter((_, k) => k !== i))}>{t('Remove')}</button>
              </div>
              <div className="grid gap-2 md:grid-cols-2">{def.props.map((p) => <Fragment key={p.key}>{renderProp(p, comp, (v) => patch({ [p.key]: v }))}</Fragment>)}</div>
              {def.container && (
                <div className="mt-2 space-y-2">
                  {(comp.items ?? []).map((item, n) => {
                    const setItem = (ip: Partial<typeof item>) => patch({ items: (comp.items ?? []).map((x, k) => (k === n ? { ...x, ...ip } : x)) });
                    return (
                      <div key={n} className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-2">
                        <div className="mb-2 flex flex-wrap items-end gap-2">
                          <label className="block w-44"><span className="label">{t('Title (AZ)')}</span><input value={item.titleAz} onChange={(e) => setItem({ titleAz: e.target.value })} className="input" /></label>
                          <label className="block w-44"><span className="label">{t('Title (EN)')}</span><input value={item.titleEn} onChange={(e) => setItem({ titleEn: e.target.value })} className="input" /></label>
                          <button type="button" className="btn btn-sm btn-danger" onClick={() => patch({ items: (comp.items ?? []).filter((_, k) => k !== n) })}>{t('Remove')}</button>
                        </div>
                        {renderList(item.components, (l) => setItem({ components: l }), depth + 1)}
                      </div>
                    );
                  })}
                  <button type="button" className="btn btn-sm" onClick={() => patch({ items: [...(comp.items ?? []), { titleAz: '', titleEn: '', components: [] }] })}>{comp.type === 'tabs' ? t('Add tab') : t('Add panel')}</button>
                </div>
              )}
            </div>
          );
        })}
        <select className="input w-56" value="" onChange={(e) => { if (e.target.value) onChange([...list, blank(e.target.value)]); }} aria-label={t('Add component')}>
          <option value="">+ {t('Add component')}</option>
          {types.map(([type, d]) => <option key={type} value={type}>{t(d.label)}</option>)}
        </select>
      </div>
    );
  }

  return (
    <form action={formAction}>
      <input type="hidden" name="id" value={pageId} />
      <input type="hidden" name="config" value={JSON.stringify(config)} />
      <div className="space-y-3">
        {config.rows.map((row, r) => (
          <section key={r} className="card p-3">
            <div className="mb-2 flex items-center gap-1">
              <span className="mr-auto text-sm font-semibold text-slate-800">{t('Row {n}', { n: r + 1 })}</span>
              <button type="button" className="btn btn-sm" onClick={() => setRows(move(config.rows, r, -1))} aria-label={t('Move up')}>↑</button>
              <button type="button" className="btn btn-sm" onClick={() => setRows(move(config.rows, r, 1))} aria-label={t('Move down')}>↓</button>
              <button type="button" className="btn btn-sm btn-danger" onClick={() => setRows(config.rows.filter((_, k) => k !== r))}>{t('Remove')}</button>
            </div>
            <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${row.columns.length}, minmax(0, 1fr))` }}>
              {row.columns.map((col, c) => (
                <div key={c} className="rounded-md bg-slate-50 p-2">
                  <div className="mb-2 flex flex-wrap items-end gap-2">
                    <label className="block w-24"><span className="label">{t('Width')}</span><select value={col.width} onChange={(e) => setColumn(r, c, { width: e.target.value as Width })} className="input">{WIDTHS.map((w) => <option key={w}>{w}</option>)}</select></label>
                    <label className="flex items-center gap-1.5 pb-2 text-sm"><input type="checkbox" checked={col.card} onChange={(e) => setColumn(r, c, { card: e.target.checked })} /> {t('Card')}</label>
                    <label className="block min-w-[7rem] flex-1"><span className="label">{t('Section title (AZ)')}</span><input value={col.titleAz} onChange={(e) => setColumn(r, c, { titleAz: e.target.value })} className="input" /></label>
                    <label className="block min-w-[7rem] flex-1"><span className="label">{t('Section title (EN)')}</span><input value={col.titleEn} onChange={(e) => setColumn(r, c, { titleEn: e.target.value })} className="input" /></label>
                  </div>
                  {renderList(col.components, (l) => setColumn(r, c, { components: l }), 0)}
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className="text-sm text-slate-600">{t('Add row:')}</span>
        {LAYOUTS.map(([label, widths]) => (
          <button key={label} type="button" className="btn btn-sm" onClick={() => setRows([...config.rows, { columns: widths.map((width) => ({ width, card: false, titleAz: '', titleEn: '', components: [] })) }])}>{t(label)}</button>
        ))}
      </div>
      <div className="mt-4 flex items-center gap-2">
        <SubmitButton>{t('Save draft')}</SubmitButton>
        <button type="button" className="btn" onClick={() => setConfig(initial)}>{t('Cancel')}</button>
      </div>
      <div className="mt-3"><Message state={state} /></div>
    </form>
  );
}
