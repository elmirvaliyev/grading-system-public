'use client';

// Competency assessment (G2) on the client: adding participants (employees from the server page by page → the plan the
// server makes on the reference date → confirmation of exactly that plan) and the rater's form (save partly, submit).

import { startTransition, useActionState, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/i18n/client';
import type { ActionResult } from '@/app/actions/helpers';
import type { ParticipantPlan, ParticipantRow } from '@/core/competency-assessments';
import { confirmParticipantsAction, planParticipantsAction, saveAnswersAction, submitAnswersAction } from '@/app/actions/competency-assessment';
import { Message } from './action-form';
import { BLOCK_TEXT, RATER_BLOCK_TEXT, WARNING_TEXT } from '@/lib/competency-texts';

interface EmployeeItem { id: number; employeeNo: string; name: string; active: boolean; assignments: { id: number; primary: boolean; pcode: string; title: string; inPeriod: boolean }[] }

function useList<T>(url: string) {
  const [items, setItems] = useState<T[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => { setPage(1); }, [url]);
  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`${url}&page=${page}`, { signal: ctrl.signal });
        if (res.ok) { const d = (await res.json()) as { items: T[]; more: boolean; total: number }; setItems((p) => (page === 1 ? d.items : [...p, ...d.items])); setMore(d.more); setTotal(d.total); }
      } catch { /* aborted */ } finally { setLoading(false); }
    }, 200);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [url, page]);
  return { items, more, total, loading, next: () => setPage((p) => p + 1) };
}

function PlanRow({ r }: { r: ParticipantRow }) {
  const { t } = useI18n();
  return (
    <tr data-participant-row={r.block ?? 'OK'}>
      <td className="whitespace-nowrap text-xs">{r.employeeNo}<div className="text-slate-700">{r.employeeName}</div></td>
      <td className="text-xs">{r.pcode ? <><span className="font-mono">{r.pcode}</span> · {r.positionTitle}<div className="text-slate-500">{r.path}</div>{r.isPrimary === false && <div className="text-amber-800">{t('additional assignment')}</div>}</> : '—'}</td>
      <td className="text-xs">{r.profileNo ? t('v{n} · {c} competencies', { n: r.profileNo, c: r.competencies }) : '—'}</td>
      <td className="text-xs">
        {r.block ? <span className="text-red-700" data-participant-block={r.block}>{t(BLOCK_TEXT[r.block])}{r.blockDetail ? ` (${r.blockDetail})` : ''}</span>
          : r.rater?.ok ? <span data-rater-proposal="ok">{t('Rater: {name} (manager of {pcode})', { name: r.rater.userName, pcode: r.rater.managerPcode })}</span>
          : r.rater ? <span className="text-amber-800" data-rater-proposal={r.rater.block}>{t(RATER_BLOCK_TEXT[r.rater.block], { detail: r.rater.detail ?? '' })}</span> : null}
        {r.warnings.map((w) => <div key={w} className="text-amber-800" data-participant-warning={w}>⚠ {t(WARNING_TEXT[w])}</div>)}
      </td>
    </tr>
  );
}

/** HR: choose employees and the assignment (primary by default, an additional one explicitly), check, confirm. */
export function AddParticipants({ periodId, referenceDate }: { periodId: number; referenceDate: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<Map<string, string>>(new Map());
  const [plan, planAction, checking] = useActionState<ActionResult<ParticipantPlan>, FormData>(planParticipantsAction, {});
  const [done, confirmAction, confirming] = useActionState<ActionResult, FormData>(confirmParticipantsAction, {});
  const [shown, setShown] = useState<ParticipantPlan | null>(null);
  const list = useList<EmployeeItem>(`/api/competency/employees?periodId=${periodId}&q=${encodeURIComponent(q)}`);
  const last = useRef(done);
  useEffect(() => { setShown(plan.data ?? null); }, [plan]);
  useEffect(() => { if (done !== last.current && done.ok) { setChosen(new Map()); setShown(null); router.refresh(); } last.current = done; }, [done, router]);
  const toggle = (key: string, label: string) => { setShown(null); setChosen((m) => { const n = new Map(m); if (n.has(key)) n.delete(key); else n.set(key, label); return n; }); };
  const form = () => { const fd = new FormData(); fd.set('periodId', String(periodId)); for (const k of chosen.keys()) fd.append('pick', k); return fd; };

  return (
    <div className="space-y-3" data-add-participants>
      <p className="text-xs text-slate-500">{t('Assignments in force on the reference date {date}. The primary assignment is the default; an additional assignment is assessed separately when chosen.', { date: referenceDate })}</p>
      <input className="input" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Employee number or name')} data-participant-search />
      <div className="max-h-80 overflow-y-auto rounded-md border border-slate-200">
        <table className="tbl">
          <thead><tr><th>{t('Employee')}</th><th>{t('Assignment on the reference date')}</th></tr></thead>
          <tbody>
            {list.items.map((e) => (
              <tr key={e.id} data-participant-option={e.employeeNo}>
                <td className="whitespace-nowrap text-sm">{e.employeeNo} · {e.name}{!e.active && <span className="ml-1 text-xs text-slate-500">({t('inactive')})</span>}</td>
                <td className="text-xs">
                  {e.assignments.length === 0 && (
                    <label className="flex items-center gap-2 text-slate-500"><input type="checkbox" checked={chosen.has(`${e.id}:0`)} onChange={() => toggle(`${e.id}:0`, e.employeeNo)} /> {t('no assignment on the reference date')}</label>
                  )}
                  {e.assignments.map((a) => {
                    // the primary assignment is sent as "the primary one": the server finds it itself
                    const key = `${e.id}:${a.primary ? 0 : a.id}`;
                    return (
                      <label key={a.id} className="flex items-center gap-2">
                        <input type="checkbox" checked={chosen.has(key)} disabled={a.inPeriod} onChange={() => toggle(key, e.employeeNo)} data-pick={key} />
                        <span className="font-mono">{a.pcode}</span> {a.title} <span className={a.primary ? 'text-slate-500' : 'text-amber-800'}>({a.primary ? t('primary') : t('additional')})</span>
                        {a.inPeriod && <span className="text-slate-500">— {t('already in the period')}</span>}
                      </label>
                    );
                  })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!list.loading && list.items.length === 0 && <p className="px-3 py-2 text-sm text-slate-500">{t('Nothing found.')}</p>}
        {list.loading && <p className="px-3 py-2 text-sm text-slate-500">{t('Working…')}</p>}
        {list.more && !list.loading && <button type="button" className="block w-full px-3 py-1.5 text-left text-xs text-brand-700 hover:bg-slate-50" onClick={list.next}>{t('Show more')} ({list.items.length} / {list.total})</button>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-slate-600" data-participants-chosen={chosen.size}>{t('{n} chosen', { n: chosen.size })}</span>
        <button type="button" className="btn" disabled={!chosen.size || checking} onClick={() => startTransition(() => planAction(form()))} data-participants-check>{checking ? t('Working…') : t('Check')}</button>
      </div>
      {plan.error && <Message state={plan} />}
      {shown && (
        <div className="rounded-md border border-amber-200 bg-amber-50/40 p-3" data-participants-plan={shown.stamp}>
          <p className="mb-2 text-sm text-slate-700">{t('Each employee without a block becomes a participant with the context shown here, fixed as of now. A blocked rater can be chosen by HR afterwards, with a reason.')}</p>
          <div className="overflow-x-auto"><table className="tbl">
            <thead><tr><th>{t('Employee')}</th><th>{t('Position on the reference date')}</th><th>{t('Profile')}</th><th>{t('Rater / issues')}</th></tr></thead>
            <tbody>{shown.rows.map((r, i) => <PlanRow key={i} r={r} />)}</tbody>
          </table></div>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary" disabled={!shown.ok || confirming} data-participants-confirm
              onClick={() => { const fd = form(); fd.set('stamp', shown.stamp); startTransition(() => confirmAction(fd)); }}>
              {confirming ? t('Working…') : t('Confirm {n} participant(s)', { n: shown.ok })}
            </button>
            <button type="button" className="btn" onClick={() => setShown(null)}>{t('Cancel')}</button>
          </div>
        </div>
      )}
      {(done.ok || done.error) && <Message state={done} />}
    </div>
  );
}

export interface FormItem { id: number; code: string; name: string; description: string | null; required: string; requiredName: string; weight: string; answer: { levelId: number; comment: string | null; author: string; mine: boolean } | null }
export interface FormLevel { id: number; score: string; name: string; description: string | null }

/** The rater's form: one level per competency (or none yet), optional comments; save partly or submit. */
export function AnswerForm({ assessmentId, items, levels, overallComment, weighted, commentRequired }: { assessmentId: number; items: FormItem[]; levels: FormLevel[]; overallComment: string | null; weighted: boolean; commentRequired: boolean }) {
  const { t } = useI18n();
  const router = useRouter();
  const [saved, saveAction, saving] = useActionState<ActionResult, FormData>(saveAnswersAction, {});
  const [sent, submitAction, submitting] = useActionState<ActionResult, FormData>(submitAnswersAction, {});
  const [values, setValues] = useState<Record<number, string>>(Object.fromEntries(items.map((i) => [i.id, i.answer ? String(i.answer.levelId) : ''])));
  const last = useRef([saved, sent]);
  useEffect(() => { if ((saved !== last.current[0] && saved.ok) || (sent !== last.current[1] && (sent.ok || sent.error))) router.refresh(); last.current = [saved, sent]; }, [saved, sent, router]);
  const answered = Object.values(values).filter(Boolean).length;
  const send = (e: React.MouseEvent<HTMLButtonElement>, act: (fd: FormData) => void) => { e.preventDefault(); const fd = new FormData(e.currentTarget.form!); startTransition(() => act(fd)); };

  return (
    <form className="space-y-4" data-answer-form>
      <input type="hidden" name="assessmentId" value={assessmentId} />
      {items.map((i) => (
        <fieldset key={i.id} className="rounded-md border border-slate-200 p-3" data-answer-item={i.code}>
          <input type="hidden" name="item" value={i.id} />
          <legend className="px-1 text-sm font-semibold text-slate-900">{i.code} · {i.name}</legend>
          {i.description && <p className="mb-2 text-xs text-slate-600">{i.description}</p>}
          <p className="mb-2 text-xs text-slate-500">{t('Required level: {score} — {name}', { score: i.required, name: i.requiredName })}{weighted ? ` · ${t('weight')} ${i.weight}` : ''}</p>
          <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
            {levels.map((l) => (
              <label key={l.id} className={`flex cursor-pointer items-start gap-2 rounded border px-2 py-1.5 text-sm ${values[i.id] === String(l.id) ? 'border-brand-600 bg-brand-50' : 'border-slate-200'}`} title={l.description ?? ''}>
                <input type="radio" name={`level_${i.id}`} value={l.id} checked={values[i.id] === String(l.id)} onChange={() => setValues((v) => ({ ...v, [i.id]: String(l.id) }))} className="mt-1" />
                <span><span className="font-semibold tabular-nums">{l.score}</span> {l.name}{l.description && <span className="block text-xs text-slate-500">{l.description}</span>}</span>
              </label>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {values[i.id] && <button type="button" className="text-xs text-slate-500 underline" onClick={() => setValues((v) => ({ ...v, [i.id]: '' }))}>{t('Clear the answer')}</button>}
            {values[i.id] === '' && <input type="hidden" name={`level_${i.id}`} value="" />}
            {i.answer && !i.answer.mine && <span className="text-xs text-amber-800">{t('Answer kept from {name}; saving another level records you as its author.', { name: i.answer.author })}</span>}
          </div>
          <textarea name={`comment_${i.id}`} defaultValue={i.answer?.comment ?? ''} rows={1} className="input mt-2" placeholder={t('Comment (optional)')} />
        </fieldset>
      ))}
      <label className="block"><span className="label">{commentRequired ? t('Overall comment (required by the model)') : t('Overall comment (optional)')}</span>
        <textarea name="overallComment" defaultValue={overallComment ?? ''} rows={3} className="input" /></label>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-slate-600" data-answered={answered}>{t('{a} of {n} answered', { a: answered, n: items.length })}</span>
        <button className="btn" disabled={saving || submitting} onClick={(e) => send(e, saveAction)} data-answers-save>{saving ? t('Working…') : t('Save as draft')}</button>
        <button className="btn btn-primary" disabled={saving || submitting} onClick={(e) => send(e, submitAction)} data-answers-submit>{submitting ? t('Working…') : t('Submit to HR')}</button>
      </div>
      {(saved.ok || saved.error) && <Message state={saved} />}
      {(sent.ok || sent.error) && <Message state={sent} />}
    </form>
  );
}
