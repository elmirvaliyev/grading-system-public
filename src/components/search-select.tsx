'use client';

// Shared select for large reference lists (positions, employees, units): the server searches and
// pages (/api/core/options), so the browser never loads the whole list, and the server decides
// what the user may choose. The chosen id is submitted in a hidden input.

import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/i18n/client';

interface Item { value: string; label: string; hint?: string }

export function SearchSelect({ name, source, initial, required, placeholder, url }: {
  name: string; source: 'positions' | 'employees' | 'units' | 'raters'; initial?: Item | null; required?: boolean; placeholder?: string;
  /** another server list with the same answer shape (e.g. /api/competency/raters?exceptEmployee=…); default /api/core/options */
  url?: string;
}) {
  const { t } = useI18n();
  const [chosen, setChosen] = useState<Item | null>(initial ?? null);
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [page, setPage] = useState(1);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const base = url ?? `/api/core/options?source=${source}`;
        const res = await fetch(`${base}${base.includes('?') ? '&' : '?'}q=${encodeURIComponent(q)}&page=${page}`, { signal: ctrl.signal });
        if (res.ok) {
          const data = (await res.json()) as { items: Item[]; more: boolean };
          setItems((prev) => (page === 1 ? data.items : [...prev, ...data.items]));
          setMore(data.more);
        }
      } catch { /* aborted */ } finally { setLoading(false); }
    }, 200);
    return () => { clearTimeout(timer); ctrl.abort(); };
  }, [q, page, open, source, url]);

  useEffect(() => {
    const close = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  return (
    <div ref={box} className="relative" data-search-select={source}>
      <input type="hidden" name={name} value={chosen?.value ?? ''} />
      <input
        className="input" value={open ? q : chosen?.label ?? ''} placeholder={placeholder ?? t('Type to search…')} required={required && !chosen}
        onFocus={() => { setOpen(true); setQ(''); setPage(1); }}
        onChange={(e) => { setQ(e.target.value); setPage(1); }}
        aria-label={placeholder ?? t('Search')}
      />
      {open && (
        <div className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-md border border-slate-200 bg-white text-sm shadow-lg">
          {chosen && !required && <button type="button" className="block w-full px-3 py-1.5 text-left text-slate-500 hover:bg-slate-50" onClick={() => { setChosen(null); setOpen(false); }}>{t('— none —')}</button>}
          {items.map((it) => (
            <button key={it.value} type="button" className="block w-full px-3 py-1.5 text-left hover:bg-slate-50" onClick={() => { setChosen(it); setOpen(false); }}>
              {it.label}{it.hint && <span className="ml-2 text-xs text-slate-500">{it.hint}</span>}
            </button>
          ))}
          {!loading && items.length === 0 && <p className="px-3 py-2 text-slate-500">{t('Nothing found.')}</p>}
          {loading && <p className="px-3 py-2 text-slate-500">{t('Working…')}</p>}
          {more && !loading && <button type="button" className="block w-full px-3 py-1.5 text-left text-xs text-blue-700 hover:bg-slate-50" onClick={() => setPage((p) => p + 1)}>{t('Show more')}</button>}
        </div>
      )}
    </div>
  );
}
