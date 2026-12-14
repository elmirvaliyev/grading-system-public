'use client';

// The generated form of a configurable entity. It is the same component in every module, so it
// always uses the system theme (inputs, buttons, cards) and the selected language.

import { useActionState, useEffect, useRef, useState } from 'react';
import { saveRecordAction } from '@/app/actions/platform';
import { useI18n } from '@/i18n/client';
import { isVisible } from '@/platform/visible';
import { Message, Modal, SubmitButton } from './action-form';

export interface FormField {
  code: string; label: string; type: string; required: boolean; multiple: boolean; editable: boolean; visibleIf: string | null;
  defaultValue: string | null; min: string | null; max: string | null; maxLength: number | null; formula: string | null;
  options: { value: string; label: string }[];
}
type Data = Record<string, string | number | boolean | string[] | null>;

function initial(fields: FormField[], data: Data | null): Data {
  const out: Data = {};
  for (const f of fields) {
    const v = data ? data[f.code] : f.defaultValue;
    if (f.type === 'boolean') out[f.code] = v === true || v === 'true';
    else if (f.type === 'multiselect' || (f.type === 'lookup' && f.multiple)) out[f.code] = Array.isArray(v) ? v : [];
    else out[f.code] = v === null || v === undefined ? '' : String(v);
  }
  return out;
}

export function RecordForm({ entity, fields, record, readOnly = false, onDone, onCancel }: {
  entity: string; fields: FormField[]; record?: { id: number; data: Data; attachments: { id: number; fieldCode: string; name: string }[] } | null; readOnly?: boolean; onDone?: () => void; onCancel?: () => void;
}) {
  const { t, tm } = useI18n();
  const [state, formAction] = useActionState(saveRecordAction, {});
  const [values, setValues] = useState<Data>(() => initial(fields, record?.data ?? null));
  const last = useRef(state);
  useEffect(() => {
    if (state !== last.current && state.ok) { if (!record) setValues(initial(fields, null)); onDone?.(); }
    last.current = state;
  }, [state, onDone, record, fields]);
  const set = (code: string, v: Data[string]) => setValues((old) => ({ ...old, [code]: v }));

  return (
    <form action={formAction}>
      <input type="hidden" name="entity" value={entity} />
      {record && <input type="hidden" name="id" value={record.id} />}
      <div className="grid gap-3 md:grid-cols-2">
        {fields.filter((f) => isVisible(f, values)).map((f) => {
          const name = `f_${f.code}`, v = values[f.code];
          const locked = readOnly || !f.editable;
          const label = <span className="label">{f.label}{f.required && <span className="text-red-600"> *</span>}</span>;
          const wide = f.type === 'textarea' || f.type === 'multiselect' || (f.type === 'lookup' && f.multiple);
          let control: React.ReactNode;
          if (f.type === 'formula') {
            control = <input value={record && record.data[f.code] !== null && record.data[f.code] !== undefined ? String(record.data[f.code]) : t('calculated on save')} readOnly disabled className="input" title={f.formula ?? ''} />;
          } else if (f.type === 'attachment') {
            const file = record?.attachments.find((a) => a.fieldCode === f.code);
            control = (
              <span className="block text-sm">
                {file && <a className="mr-3 text-brand-700 underline" href={`/api/attachment/${file.id}`}>{file.name}</a>}
                {!locked && <input type="file" name={name} className="text-sm" />}
                {!file && locked && <span className="text-slate-400">—</span>}
              </span>
            );
          } else if (f.type === 'boolean') {
            control = (
              <span className="flex h-9 items-center gap-2 text-sm">
                <input type="checkbox" name={name} checked={v === true} disabled={locked} onChange={(e) => set(f.code, e.target.checked)} /> {v === true ? t('Yes') : t('No')}
              </span>
            );
          } else if (f.type === 'textarea') {
            control = <textarea name={name} value={String(v ?? '')} onChange={(e) => set(f.code, e.target.value)} rows={3} maxLength={f.maxLength ?? undefined} disabled={locked} className="input" />;
          } else if (f.type === 'select' || (f.type === 'lookup' && !f.multiple)) {
            control = (
              <select name={name} value={String(v ?? '')} onChange={(e) => set(f.code, e.target.value)} disabled={locked} className="input">
                <option value="">{t('— not set —')}</option>
                {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            );
          } else if (f.type === 'multiselect' || f.type === 'lookup') {
            const chosen = Array.isArray(v) ? v : [];
            control = (
              <span className="flex max-h-36 flex-wrap gap-x-4 gap-y-1 overflow-y-auto rounded-md border border-slate-300 bg-white p-2 text-sm">
                {f.options.map((o) => (
                  <label key={o.value} className="flex items-center gap-1.5">
                    <input type="checkbox" name={name} value={o.value} checked={chosen.includes(o.value)} disabled={locked}
                      onChange={(e) => set(f.code, e.target.checked ? [...chosen, o.value] : chosen.filter((x) => x !== o.value))} /> {o.label}
                  </label>
                ))}
                {f.options.length === 0 && <span className="text-slate-400">—</span>}
              </span>
            );
          } else {
            control = <input name={name} type={f.type === 'date' ? 'date' : 'text'} inputMode={f.type === 'number' ? 'decimal' : undefined} value={String(v ?? '')} onChange={(e) => set(f.code, e.target.value)}
              maxLength={f.maxLength ?? undefined} disabled={locked} className={`input ${f.type === 'number' ? 'num' : ''}`} />;
          }
          return <label key={f.code} className={`block ${wide ? 'md:col-span-2' : ''}`}>{label}{control}</label>;
        })}
      </div>
      {state.error && <p role="alert" className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{tm(state.error)}</p>}
      {state.ok && !onDone && <div className="mt-3"><Message state={state} /></div>}
      <div className="mt-4 flex justify-end gap-2">
        {onCancel && <button type="button" className="btn" onClick={onCancel}>{readOnly ? t('Close') : t('Cancel')}</button>}
        {!readOnly && <SubmitButton>{t('Save')}</SubmitButton>}
      </div>
    </form>
  );
}

/** A button that opens the record form in a dialog (Add / Edit / View). */
export function RecordDialog({ entity, fields, record, readOnly, label, title, className = 'btn btn-sm' }: {
  entity: string; fields: FormField[]; record?: { id: number; data: Data; attachments: { id: number; fieldCode: string; name: string }[] } | null; readOnly?: boolean; label: string; title: string; className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>{label}</button>
      <Modal open={open} onClose={() => setOpen(false)} title={title} wide>
        <RecordForm entity={entity} fields={fields} record={record} readOnly={readOnly} onDone={() => setOpen(false)} onCancel={() => setOpen(false)} />
      </Modal>
    </>
  );
}

/** Tabs for configurable pages: every panel is rendered on the server; this only switches between them. */
export function TabsView({ titles, children }: { titles: string[]; children: React.ReactNode[] }) {
  const [active, setActive] = useState(0);
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-1 border-b border-slate-200" role="tablist">
        {titles.map((title, i) => (
          <button key={i} type="button" role="tab" aria-selected={i === active} onClick={() => setActive(i)}
            className={`-mb-px border-b-2 px-3 py-2 text-sm ${i === active ? 'border-brand-600 font-medium text-brand-700' : 'border-transparent text-slate-600 hover:text-slate-900'}`}>{title}</button>
        ))}
      </div>
      {children.map((c, i) => <div key={i} role="tabpanel" hidden={i !== active}>{c}</div>)}
    </div>
  );
}
