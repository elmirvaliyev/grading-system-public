'use client';

// Linking competencies and positions (stage G1). Both screens use the one server mechanism (planLinks → applyLinks,
// src/core/competencies.ts): the competency screen picks positions, checks the plan — per position the draft the
// line will go to — and applies exactly that plan after a confirmation; the profile screen adds to its own draft.
// The competency form picks positions too (CompetencyPositionsField) and hands them to that same plan → confirm step
// after saving; it never writes a profile itself. Lists come from the server page by page (/api/competency/*), never as a whole.

import { startTransition, useActionState, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/i18n/client';
import type { ActionResult } from '@/app/actions/helpers';
import type { LinkPlan, LinkRow, PositionChoice } from '@/core/competencies';
import { addToDraftAction, applyLinksAction, planLinksAction } from '@/app/actions/competencies';
import { Message } from './action-form';

interface Level { id: number; score: string; nameAz: string; nameEn: string }

function usePaged<T>(url: string | null) {
  const [items, setItems] = useState<T[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  useEffect(() => { setPage(1); }, [url]);
  useEffect(() => {
    if (!url) { setItems([]); setMore(false); return; }
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(`${url}&page=${page}`, { signal: ctrl.signal });
        if (res.ok) {
          const data = (await res.json()) as { items: T[]; more: boolean; total: number };
          setItems((prev) => (page === 1 ? data.items : [...prev, ...data.items]));
          setMore(data.more); setTotal(data.total);
        }
      } catch { /* aborted */ } finally { setLoading(false); }
    }, 200);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [url, page]);
  return { items, more, total, loading, next: () => setPage((p) => p + 1) };
}

const levelText = (l: Level, locale: string) => `${l.score} — ${locale === 'az' ? l.nameAz : l.nameEn}`;

export function LinkStateText({ row }: { row: LinkRow }) {
  const { t } = useI18n();
  const v = { n: row.draftNo ?? '', a: row.activeNo ?? '' };
  const text: Record<LinkRow['state'], string> = {
    ADD_TO_DRAFT: t('Added to the existing draft v{n}', v),
    NEW_DRAFT_FROM_ACTIVE: t('A new draft v{n} is created as a copy of the active v{a}, and the competency is added to it', v),
    NEW_PROFILE: t('The first profile of the position is created as draft v{n}', v),
    ALREADY_IN_DRAFT: t('Already in draft v{n} — skipped', v),
    ALREADY_IN_NEW_DRAFT: t('Already in the active v{a} — skipped (change its level in the position profile)', v),
    POSITION_INACTIVE: t('Inactive position — skipped'),
    NOT_FOUND: t('Not found or outside your access — skipped'),
  };
  const tone = row.state === 'ADD_TO_DRAFT' ? 'text-slate-700' : row.state === 'NEW_DRAFT_FROM_ACTIVE' || row.state === 'NEW_PROFILE' ? 'text-amber-800' : 'text-slate-500';
  return <span className={`text-xs ${tone}`} data-link-state={row.state}>{text[row.state]}</span>;
}

/** A position as a choice: its title, the full structure path (or "directly under the company") and the PCODE. */
export function PositionLabel({ p }: { p: PositionChoice }) {
  const { t } = useI18n();
  return (
    <span className="block min-w-0">
      <span className="block font-medium text-slate-800">{p.title}</span>
      <span className="block break-words text-xs text-slate-600" data-picker-path>{p.path || t('Directly under the company')}</span>
      <span className="block font-mono text-xs text-slate-500">PCODE: {p.pcode}</span>
    </span>
  );
}

const profileText = (p: PositionChoice, t: (k: string, v?: Record<string, string | number>) => string) =>
  p.inDraft || p.inActive ? t('already linked') : p.draftNo ? t('draft v{n}', { n: p.draftNo }) : p.activeNo ? t('active v{n}', { n: p.activeNo }) : t('no profile');

/**
 * Searchable multi-select of positions (/api/competency/positions: the server searches title, PCODE and unit names and
 * pages; only active positions of the live structure within the user's company and scope). The choice lives apart from
 * the list, so it stays while the search changes or more pages load; positions already holding the competency are
 * shown but cannot be chosen again.
 */
export function PositionPicker({ competencyId, chosen, onChange, label }: { competencyId?: number; chosen: Map<number, PositionChoice>; onChange: (m: Map<number, PositionChoice>) => void; label?: string }) {
  const { t } = useI18n();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const list = usePaged<PositionChoice>(open ? `/api/competency/positions?competencyId=${competencyId ?? ''}&q=${encodeURIComponent(q)}` : null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const linked = (p: PositionChoice) => p.inDraft || p.inActive;
  const toggle = (p: PositionChoice) => { if (linked(p)) return; const n = new Map(chosen); if (n.has(p.id)) n.delete(p.id); else n.set(p.id, p); onChange(n); };
  const remove = (id: number) => { const n = new Map(chosen); n.delete(id); onChange(n); };

  return (
    // Escape closes the open list (from the search or a choice), not the dialog around the form
    <div ref={box} data-position-picker onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setOpen(false); } }}>
      <span className="label">{label ?? t('Positions')}</span>
      <p className="mb-1 text-xs text-slate-500">{t('{n} position(s) chosen', { n: chosen.size })}</p>
      {chosen.size > 0 && (
        <ul className="mb-2 space-y-1" data-picker-chosen={chosen.size}>
          {[...chosen.values()].map((p) => (
            <li key={p.id} className="flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 px-2 py-1.5 text-sm" data-picker-chosen-item={p.id}>
              <span className="min-w-0 flex-1"><PositionLabel p={p} /></span>
              <button type="button" className="btn btn-sm shrink-0" onClick={() => remove(p.id)} aria-label={t('Remove {name} from the choice', { name: p.pcode })} data-picker-remove={p.id}>×</button>
            </li>
          ))}
        </ul>
      )}
      <input className="input" role="combobox" aria-expanded={open} value={q} placeholder={t('Search by title, PCODE or unit')}
        onFocus={() => setOpen(true)} onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onKeyDown={(e) => { if (e.key === 'Enter') e.preventDefault(); }} data-picker-search />
      {open && (
        <div className="mt-1 max-h-72 w-full overflow-y-auto rounded-md border border-slate-200 bg-white text-sm shadow-sm" role="listbox" aria-multiselectable="true" data-picker-list={list.total}>
          {list.items.map((p) => {
            const on = chosen.has(p.id), off = linked(p);
            return (
              <button key={p.id} type="button" role="option" aria-selected={on} aria-disabled={off} onClick={() => toggle(p)} data-picker-option={p.id} data-picker-linked={off || undefined}
                className={`flex w-full items-start gap-2 border-b border-slate-100 px-3 py-2 text-left ${off ? 'cursor-not-allowed opacity-60' : 'hover:bg-slate-50'} ${on ? 'bg-brand-50' : ''}`}>
                <span aria-hidden className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] leading-none ${on || off ? 'border-brand-600 bg-brand-600 text-white' : 'border-slate-300 bg-white'}`}>{on || off ? '✓' : ''}</span>
                <span className="min-w-0 flex-1"><PositionLabel p={p} /><span className="block text-xs text-slate-500">{profileText(p, t)}</span></span>
              </button>
            );
          })}
          {!list.loading && list.items.length === 0 && <p className="px-3 py-2 text-slate-500">{t('Nothing found.')}</p>}
          {list.loading && <p className="px-3 py-2 text-slate-500">{t('Working…')}</p>}
          {list.more && !list.loading && <button type="button" className="block w-full px-3 py-1.5 text-left text-xs text-brand-700 hover:bg-slate-50" onClick={list.next} data-picker-more>{t('Show more')} ({list.items.length} / {list.total})</button>}
          <button type="button" className="sticky bottom-0 block w-full border-t border-slate-100 bg-white px-3 py-1.5 text-left text-xs text-slate-500 hover:bg-slate-50" onClick={() => setOpen(false)}>{t('Close')}</button>
        </div>
      )}
    </div>
  );
}

/**
 * The positions field of the competency form. Saving the form stores the competency only; the chosen positions go to
 * the competency's page, where the one link mechanism (level, weight, the plan of the effect, a separate confirmation)
 * puts them into draft profiles. In an edit the current links are shown — deactivated positions marked — and stay: they
 * change only in the position profile.
 */
export function CompetencyPositionsField({ competencyId, existing, existingTotal }: { competencyId?: number; existing?: PositionChoice[]; existingTotal?: number }) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState<Map<number, PositionChoice>>(new Map());
  return (
    <div className="space-y-2 rounded-md border border-slate-200 p-3" data-competency-positions-field>
      {existing && (
        <div data-existing-links={existingTotal ?? existing.length}>
          <span className="label">{t('Current links ({n})', { n: existingTotal ?? existing.length })}</span>
          {existing.length === 0 ? <p className="text-xs text-slate-500">{t('No position profile holds this competency yet.')}</p> : (
            <ul className="max-h-48 space-y-1 overflow-y-auto">
              {existing.map((p) => (
                <li key={p.id} className="flex flex-wrap items-start gap-2 rounded-md border border-slate-100 px-2 py-1.5 text-sm" data-existing-link={p.id} data-existing-inactive={!p.active || undefined}>
                  <span className="min-w-0 flex-1"><PositionLabel p={p} /></span>
                  <span className="flex flex-wrap gap-1 text-xs">
                    {p.inActive && <span className="rounded bg-green-50 px-1.5 py-0.5 text-green-800">{t('active v{n}', { n: p.activeNo ?? '' })}</span>}
                    {p.inDraft && <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-800">{t('draft v{n}', { n: p.draftNo ?? '' })}</span>}
                    {!p.active && <span className="rounded bg-red-50 px-1.5 py-0.5 text-red-700">{t('Inactive position — the link stays in its profile')}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {(existingTotal ?? 0) > existing.length && <p className="mt-1 text-xs text-slate-500">{t('and {n} more — see the list on the competency page', { n: (existingTotal ?? 0) - existing.length })}</p>}
          <p className="mt-1 text-xs text-slate-500">{t('Existing links change only in the position profile (a draft version); this form does not remove them.')}</p>
        </div>
      )}
      <PositionPicker competencyId={competencyId} chosen={chosen} onChange={setChosen} label={existing ? t('Add positions') : t('Related positions')} />
      {[...chosen.keys()].map((id) => <input key={id} type="hidden" name="positionId" value={id} />)}
      <p className={`text-xs ${chosen.size ? 'text-amber-800' : 'text-slate-600'}`} data-save-meaning={chosen.size ? 'save-then-link' : 'save-only'}>
        {chosen.size
          ? t('Saving stores the competency only. The {n} chosen position(s) are not written to any profile yet: after saving, the competency page opens with them chosen — set the required level and the weight, check the effect on the profiles and confirm separately.', { n: chosen.size })
          : t('Saving stores the competency only; no profile changes.')}
      </p>
    </div>
  );
}

/** The competency screen: choose positions (title, structure path, PCODE), a required level, check, then confirm. */
export function LinkPositions({ competencyId, levels, initial = [], fromSave = false }: { competencyId: number; levels: Level[]; initial?: PositionChoice[]; fromSave?: boolean }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [chosen, setChosen] = useState<Map<number, PositionChoice>>(() => new Map(initial.map((p) => [p.id, p])));
  const [levelId, setLevelId] = useState(String(levels.find((l) => l.score === '3')?.id ?? levels[0]?.id ?? ''));
  const [weight, setWeight] = useState('');
  const [plan, planAction, checking] = useActionState<ActionResult<LinkPlan>, FormData>(planLinksAction, {});
  const [applied, applyAction, applying] = useActionState<ActionResult, FormData>(applyLinksAction, {});
  const [shown, setShown] = useState<LinkPlan | null>(null);
  const [pending, setPending] = useState(fromSave && initial.length > 0);
  const lastApplied = useRef(applied);

  useEffect(() => { setShown(plan.data ?? null); }, [plan]);
  useEffect(() => {
    if (applied !== lastApplied.current && applied.ok) { setChosen(new Map()); setShown(null); setPending(false); router.replace(`/competencies/${competencyId}`, { scroll: false }); router.refresh(); }
    lastApplied.current = applied;
  }, [applied, router, competencyId]);

  const change = (m: Map<number, PositionChoice>) => { setShown(null); setChosen(m); };
  const fields = (fd: FormData) => { fd.set('competencyId', String(competencyId)); fd.set('levelId', levelId); fd.set('weight', weight); for (const id of chosen.keys()) fd.append('positionId', String(id)); return fd; };
  const check = () => startTransition(() => planAction(fields(new FormData())));
  const apply = () => { if (!shown) return; const fd = fields(new FormData()); fd.set('stamp', shown.stamp); startTransition(() => applyAction(fd)); };

  return (
    <div className="space-y-3" data-link-positions>
      {pending && <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-link-from-save={chosen.size}>{t('The competency is saved. The chosen positions are not in any profile yet: choose the required level (and the weight), check the effect on the profiles and confirm.')}</p>}
      <PositionPicker competencyId={competencyId} chosen={chosen} onChange={change} label={t('Search positions')} />
      <div className="grid gap-3 sm:grid-cols-[14rem_8rem]">
        <label className="block"><span className="label">{t('Required level')}</span>
          <select className="input" value={levelId} onChange={(e) => { setLevelId(e.target.value); setShown(null); }} data-link-level>
            {levels.map((l) => <option key={l.id} value={l.id}>{levelText(l, locale)}</option>)}
          </select></label>
        <label className="block"><span className="label">{t('Weight (optional)')}</span>
          <input className="input" value={weight} onChange={(e) => { setWeight(e.target.value); setShown(null); }} inputMode="decimal" data-link-weight /></label>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-slate-600" data-link-chosen={chosen.size}>{t('{n} position(s) chosen', { n: chosen.size })}</span>
        <button type="button" className="btn" disabled={!chosen.size || checking} onClick={check} data-link-check>{checking ? t('Working…') : t('Check the effect on the profiles')}</button>
      </div>
      {plan.error && <Message state={plan} />}
      {shown && (
        <div className="rounded-md border border-amber-200 bg-amber-50/40 p-3" data-link-plan={shown.stamp}>
          <p className="mb-2 text-sm text-slate-700">{t('The competency goes only into draft profiles; an active profile does not change until its new version is activated.')}</p>
          <div className="overflow-x-auto">
            <table className="tbl">
              <thead><tr><th>PCODE</th><th>{t('Position')}</th><th>{t('What happens')}</th></tr></thead>
              <tbody>{shown.rows.map((r) => <tr key={r.positionId}><td className="font-mono text-xs">{r.pcode || r.positionId}</td><td>{r.title}<div className="text-xs text-slate-500">{r.path || (r.pcode ? t('Directly under the company') : '')}</div></td><td><LinkStateText row={r} /></td></tr>)}</tbody>
            </table>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-primary" disabled={!shown.ok || applying} onClick={apply} data-link-apply>{applying ? t('Working…') : t('Confirm and add to {n} draft profile(s)', { n: shown.ok })}</button>
            <button type="button" className="btn" onClick={() => setShown(null)}>{t('Cancel')}</button>
          </div>
        </div>
      )}
      {(applied.ok || applied.error) && <Message state={applied} />}
    </div>
  );
}

interface CompetencyOption { id: number; code: string; nameAz: string; nameEn: string; scale: string; levels: Level[] }

/** The profile screen: adds a competency to the position's existing draft (the same mechanism, never a new version). */
export function AddToDraft({ positionId }: { positionId: number }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<CompetencyOption | null>(null);
  const [levelId, setLevelId] = useState('');
  const [state, action, pending] = useActionState<ActionResult, FormData>(addToDraftAction, {});
  const list = usePaged<CompetencyOption>(open ? `/api/competency/options?q=${encodeURIComponent(q)}` : null);
  const last = useRef(state);
  useEffect(() => {
    if (state !== last.current && state.ok) { setChosen(null); setQ(''); router.refresh(); }
    last.current = state;
  }, [state, router]);
  const pick = (c: CompetencyOption) => { setChosen(c); setOpen(false); setLevelId(String(c.levels.find((l) => l.score === '3')?.id ?? c.levels[0]?.id ?? '')); };

  return (
    <form action={action} className="space-y-2" data-add-to-draft>
      <input type="hidden" name="positionId" value={positionId} />
      <input type="hidden" name="competencyId" value={chosen?.id ?? ''} />
      <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_14rem_8rem_auto] md:items-end">
        <div className="relative">
          <span className="label">{t('Competency')}</span>
          <input className="input" value={open ? q : chosen ? `${chosen.code} · ${locale === 'az' ? chosen.nameAz : chosen.nameEn}` : ''} placeholder={t('Type to search…')}
            onFocus={() => { setOpen(true); setQ(''); }} onChange={(e) => setQ(e.target.value)} data-add-search />
          {open && (
            <div className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-md border border-slate-200 bg-white text-sm shadow-lg">
              {list.items.map((c) => <button key={c.id} type="button" className="block w-full px-3 py-1.5 text-left hover:bg-slate-50" onClick={() => pick(c)} data-add-option={c.code}>{c.code} · {locale === 'az' ? c.nameAz : c.nameEn}<span className="ml-2 text-xs text-slate-500">{c.scale}</span></button>)}
              {!list.loading && list.items.length === 0 && <p className="px-3 py-2 text-slate-500">{t('Nothing found.')}</p>}
              {list.more && !list.loading && <button type="button" className="block w-full px-3 py-1.5 text-left text-xs text-brand-700 hover:bg-slate-50" onClick={list.next}>{t('Show more')}</button>}
              <button type="button" className="block w-full border-t border-slate-100 px-3 py-1.5 text-left text-xs text-slate-500 hover:bg-slate-50" onClick={() => setOpen(false)}>{t('Close')}</button>
            </div>
          )}
        </div>
        <label className="block"><span className="label">{t('Required level')}</span>
          <select name="levelId" className="input" value={levelId} onChange={(e) => setLevelId(e.target.value)} disabled={!chosen} required>
            {(chosen?.levels ?? []).map((l) => <option key={l.id} value={l.id}>{levelText(l, locale)}</option>)}
          </select></label>
        <label className="block"><span className="label">{t('Weight (optional)')}</span><input name="weight" className="input" inputMode="decimal" /></label>
        <button type="submit" className="btn btn-primary" disabled={!chosen || pending}>{pending ? t('Working…') : t('Add to the draft')}</button>
      </div>
      {(state.ok || state.error) && <Message state={state} />}
    </form>
  );
}
