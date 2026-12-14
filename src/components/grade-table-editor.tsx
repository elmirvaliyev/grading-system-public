'use client';

import { useActionState, useState } from 'react';
import type { ActionResult } from '@/app/actions/helpers';
import { saveGradeLabelsAction } from '@/app/actions/manage';
import { useI18n } from '@/i18n/client';
import { Message, SubmitButton } from './action-form';

interface Row { grade: string; values: string[] }

/** Editable per-grade table (fixed grade boundaries, manual salary ranges): Add, Remove, Save, Cancel. */
export function GradeTableEditor({ action, versionId, fields, rows: initial, editable }: {
  action: (prev: ActionResult, fd: FormData) => Promise<ActionResult>;
  versionId: number;
  fields: { key: string; label: string }[];
  rows: { grade: number; values: number[] }[];
  editable: boolean;
}) {
  const { t } = useI18n();
  const [state, formAction] = useActionState(action, {});
  const start = () => initial.map((r) => ({ grade: String(r.grade), values: r.values.map(String) }));
  const [rows, setRows] = useState<Row[]>(start);
  const update = (i: number, patch: Partial<Row>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  const nextGrade = () => String(rows.reduce((m, r) => Math.max(m, Number(r.grade) || 0), -1) + 1);
  const cols = { gridTemplateColumns: `5rem repeat(${fields.length}, 1fr) 5rem` };

  return (
    <form action={formAction}>
      <input type="hidden" name="versionId" value={versionId} />
      {rows.length === 0 && <p className="mb-3 text-sm text-slate-500">{t('The table is empty.')}</p>}
      <div className="max-w-2xl space-y-1">
        {rows.length > 0 && (
          <div className="grid items-center gap-2 text-xs font-medium text-slate-500" style={cols}>
            <span>{t('Grade')}</span>{fields.map((f) => <span key={f.key}>{t(f.label)}</span>)}<span>{editable ? t('Actions') : ''}</span>
          </div>
        )}
        {rows.map((r, i) => (
          <div key={i} className="grid items-center gap-2" style={cols}>
            <input name="grade" value={r.grade} onChange={(e) => update(i, { grade: e.target.value })} className="input num" disabled={!editable} inputMode="numeric" aria-label={t('Grade')} />
            {fields.map((f, k) => (
              <input key={f.key} name={`${f.key}_${r.grade}`} value={r.values[k] ?? ''} disabled={!editable} inputMode="decimal" aria-label={`${t(f.label)} ${r.grade}`}
                onChange={(e) => update(i, { values: r.values.map((v, j) => (j === k ? e.target.value : v)) })} className="input num" />
            ))}
            {editable && <button type="button" className="btn btn-sm btn-danger" onClick={() => setRows(rows.filter((_, k) => k !== i))}>{t('Remove')}</button>}
          </div>
        ))}
      </div>
      {editable && (
        <div className="mt-3 flex gap-2">
          <button type="button" className="btn" onClick={() => setRows([...rows, { grade: nextGrade(), values: fields.map(() => '') }])}>{t('Add grade')}</button>
          <button type="button" className="btn" onClick={() => setRows(start())}>{t('Cancel')}</button>
          <SubmitButton>{t('Save table')}</SubmitButton>
        </div>
      )}
      <div className="mt-3"><Message state={state} /></div>
    </form>
  );
}

/** Display names of grades in both languages. */
export function GradeNamesEditor({ versionId, rows }: { versionId: number; rows: { grade: number; nameAz: string; nameEn: string }[] }) {
  const { t } = useI18n();
  const [state, formAction] = useActionState(saveGradeLabelsAction, {});
  const [key, setKey] = useState(0);
  return (
    <form action={formAction} key={key}>
      <input type="hidden" name="versionId" value={versionId} />
      <div className="max-h-96 space-y-1 overflow-y-auto pr-1">
        <div className="grid grid-cols-[4rem_1fr_1fr] gap-2 text-xs font-medium text-slate-500"><span>{t('Grade')}</span><span>{t('Name (AZ)')}</span><span>{t('Name (EN)')}</span></div>
        {rows.map((r) => (
          <div key={r.grade} className="grid grid-cols-[4rem_1fr_1fr] items-center gap-2">
            <span className="text-sm tabular-nums">{r.grade}<input type="hidden" name="grade" value={r.grade} /></span>
            <input name={`nameAz_${r.grade}`} defaultValue={r.nameAz} className="input py-1" />
            <input name={`nameEn_${r.grade}`} defaultValue={r.nameEn} className="input py-1" />
          </div>
        ))}
      </div>
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn" onClick={() => setKey(key + 1)}>{t('Cancel')}</button>
        <SubmitButton>{t('Save')}</SubmitButton>
      </div>
      <div className="mt-3"><Message state={state} /></div>
    </form>
  );
}
