'use client';

import { useActionState, useState } from 'react';
import type { ActionResult } from '@/app/actions/helpers';
import { previewEvaluationAction, saveEvaluationAction, type PreviewData } from '@/app/actions/positions';
import { useI18n } from '@/i18n/client';
import { BreakdownTable, type LabelMaps } from './breakdown';
import { Message } from './action-form';
import { fmtMoney, fmtScore } from '@/lib/format';

export interface EvalGroup {
  name: string;
  indicators: { code: string; name: string; description: string | null; options: { value: string; label: string; description: string | null }[]; value: string | null }[];
}

function Delta({ before, after, money = false }: { before: number | null | undefined; after: number | null; money?: boolean }) {
  const { t } = useI18n();
  const f = money ? fmtMoney : fmtScore;
  if (before === null || before === undefined || after === null) return <span>{f(after)}</span>;
  const d = after - before;
  return <span>{f(after)}{d !== 0 && <span className="ml-1.5 text-xs text-slate-500">({t('{d} vs saved', { d: `${d > 0 ? '+' : ''}${f(d)}` })})</span>}</span>;
}

/**
 * Evaluation answers for one position. "Preview" evaluates them against the whole population on
 * the server and returns the result without saving (the position-level what-if). "Save" stores them.
 */
export function EvaluationForm({ positionId, groups, canSave, canPreview, note, labels }: { positionId: number; groups: EvalGroup[]; canSave: boolean; canPreview: boolean; note: string; labels: LabelMaps }) {
  const { t, tm } = useI18n();
  const [saved, saveAction] = useActionState<ActionResult, FormData>(saveEvaluationAction, {});
  const [preview, previewAction] = useActionState<ActionResult<PreviewData>, FormData>(previewEvaluationAction, {});
  // controlled, because React resets uncontrolled fields after a form action and a what-if must keep its answers
  const [answers, setAnswers] = useState<Record<string, string>>(() => Object.fromEntries(groups.flatMap((g) => g.indicators.map((i) => [i.code, i.value ?? '']))));
  const [noteText, setNoteText] = useState(note);
  const p = preview.data;
  return (
    <form>
      <input type="hidden" name="positionId" value={positionId} />
      <div className="grid gap-4 lg:grid-cols-2">
        {groups.map((g) => (
          <fieldset key={g.name} className="card p-4">
            <legend className="px-1 text-sm font-semibold text-slate-800">{g.name}</legend>
            <div className="space-y-3">
              {g.indicators.map((i) => {
                const known = i.value === null || i.options.some((o) => o.value === i.value);
                return (
                  <div key={i.code}>
                    <label className="label" htmlFor={i.code}>{i.name}</label>
                    <select id={i.code} name={`answer_${i.code}`} value={answers[i.code]} disabled={!canSave && !canPreview} onChange={(e) => setAnswers({ ...answers, [i.code]: e.target.value })} className="input">
                      <option value="">{t('— not set —')}</option>
                      {!known && <option value={i.value!}>{t('{value} (not in the option list — scores 0)', { value: i.value })}</option>}
                      {i.options.map((o) => <option key={o.value} value={o.value} title={o.description ?? undefined}>{o.label}{o.description ? ` — ${o.description.slice(0, 90)}` : ''}</option>)}
                    </select>
                  </div>
                );
              })}
            </div>
          </fieldset>
        ))}
      </div>
      <div className="mt-4 max-w-xl">
        <label className="label" htmlFor="note">{t('Note')}</label>
        <input id="note" name="note" value={noteText} onChange={(e) => setNoteText(e.target.value)} className="input" disabled={!canSave} />
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {canPreview && <button formAction={previewAction} className="btn">{t('Preview result (what-if, not saved)')}</button>}
        {canSave && <button formAction={saveAction} className="btn btn-primary">{t('Save evaluation')}</button>}
      </div>
      <div className="mt-3 space-y-2"><Message state={saved} />{preview.error && <Message state={preview} />}</div>

      {p && (
        <div className="mt-5 rounded-lg border-2 border-dashed border-brand-500 bg-white">
          <div className="border-b border-slate-200 px-4 py-3">
            <div className="text-sm font-semibold text-slate-900">{t('Preview — not saved')}</div>
            <div className="mt-2 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div><div className="text-xs text-slate-500">{t('Score')}</div><div className="text-lg font-semibold tabular-nums"><Delta before={p.before?.total} after={p.after.total} /></div></div>
              <div><div className="text-xs text-slate-500">{t('Grade')}</div><div className="text-lg font-semibold tabular-nums">{p.after.grade ?? '—'}{p.before && p.before.grade !== p.after.grade && <span className="ml-1.5 text-xs font-normal text-slate-500">({t('saved: {g}', { g: p.before.grade ?? '—' })})</span>}</div></div>
              <div><div className="text-xs text-slate-500">{t('Salary range (min · mid · max)')}</div><div className="font-medium tabular-nums">{fmtMoney(p.after.salaryMin)} · {fmtMoney(p.after.salaryMid)} · {fmtMoney(p.after.salaryMax)}</div></div>
              <div><div className="text-xs text-slate-500">{t('Total budget at midpoint')}</div><div className="font-medium tabular-nums"><Delta before={p.budgetMidBefore} after={p.budgetMidAfter} money /></div></div>
            </div>
            {(p.othersChanged > 0 || p.maxScoreAfter !== p.maxScoreBefore) && (
              <p className="mt-2 rounded bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
                {t('This change moves the highest score from {a} to {b}, which shifts the grade thresholds: {n} other position(s) would change grade.', { a: fmtScore(p.maxScoreBefore), b: fmtScore(p.maxScoreAfter), n: p.othersChanged })}
              </p>
            )}
            {p.after.warnings.length > 0 && <p className="mt-2 text-xs text-amber-800">{p.after.warnings.map((w) => tm(w)).join(' · ')}</p>}
          </div>
          <BreakdownTable breakdown={p.after.breakdown} labels={labels} />
        </div>
      )}
    </form>
  );
}
