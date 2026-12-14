'use client';

// The positions of one organisational unit, in a dialog on the structure page (roadmap F). Loaded only when
// the dialog opens (search and paging on the server: /api/core/unit-positions). Deactivate and delete reuse
// the actions and rules of the positions list (server-side checks, audit); editing opens the existing
// position form — there is no second set of rules here. A native <dialog>: keyboard, Escape, and the focus
// goes back to the unit name when it closes.

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useI18n } from '@/i18n/client';
import type { ActionResult } from '@/app/actions/helpers';
import { Modal } from './action-form';
import { ActiveBadge, DeleteButton, ToggleActive } from './manage';
import { GradeBadge } from './ui';

type Action = (prev: ActionResult, fd: FormData) => Promise<ActionResult>;
interface Item { id: number; pcode: string; title: string; headcount: number; active: boolean; unit: string; unitId: number | null; grade?: number | null }
interface Data { unit: { id: number; name: string; code: string | null; type: string; path: string[] }; items: Item[]; total: number; page: number; more: boolean; can: { edit: boolean; delete: boolean; grading: boolean } }

export function UnitPositionsDialog({ unitId, name, toggleAction, deleteAction }: { unitId: number; name: string; toggleAction: Action; deleteAction: Action }) {
  const { t } = useI18n();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState(false);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Data | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const res = await fetch(`/api/core/unit-positions?unit=${unitId}&children=${children ? 1 : 0}&page=${page}&q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new Error(res.status === 403 ? 'You do not have permission to do this.' : 'The positions could not be loaded.');
      setData(await res.json());
    } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [unitId, children, page, q]);
  useEffect(() => { if (open) void load(); }, [open, load]);
  // after a change: the list and the counts of the structure page
  const changed = useCallback(() => { void load(); router.refresh(); }, [load, router]);

  return (
    <>
      <button type="button" className="text-left hover:underline" onClick={() => setOpen(true)} data-unit-dialog={unitId}>{name}</button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('Positions — {name}', { name })} wide>
        {data && <p className="mb-2 text-xs text-slate-500" data-unit-path>{data.unit.path.join(' › ')} · {data.unit.code} · {data.unit.type}</p>}
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={t('Pcode or title')} className="input max-w-xs" aria-label={t('Search')} />
          <label className="flex items-center gap-1"><input type="checkbox" checked={children} onChange={(e) => { setChildren(e.target.checked); setPage(1); }} />{t('Include sub-units')}</label>
        </div>
        {loading && <p className="text-sm text-slate-500" role="status">{t('Loading…')}</p>}
        {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{t(error)}</p>}
        {data && !loading && !error && (data.items.length === 0 ? <p className="text-sm text-slate-500">{t('No positions in this unit.')}</p> : (
          <table className="tbl" data-unit-positions>
            <thead><tr><th>Pcode</th><th>{t('Position title')}</th>{children && <th>{t('Unit')}</th>}<th className="num">{t('Headcount')}</th>{data.can.grading && <th>{t('Grade')}</th>}<th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>{data.items.map((p) => (
              <tr key={p.id} data-position={p.id}>
                <td className="font-mono text-xs">{p.pcode}</td><td>{p.title}</td>{children && <td className="text-xs">{p.unit}</td>}
                <td className="num">{p.headcount}</td>{data.can.grading && <td>{p.grade != null ? <GradeBadge grade={p.grade} /> : '—'}</td>}
                <td><ActiveBadge active={p.active} /></td>
                <td className="whitespace-nowrap text-right"><span className="inline-flex gap-1">
                  {data.can.edit && <Link href={`/positions/${p.id}`} className="btn btn-sm">{t('Edit')}</Link>}
                  {data.can.edit && <ToggleActive action={toggleAction} hidden={{ id: p.id }} active={p.active} what={p.pcode} onDone={changed} />}
                  {data.can.delete && <DeleteButton action={deleteAction} hidden={{ id: p.id }} what={p.pcode} onDone={changed} />}
                </span></td>
              </tr>
            ))}</tbody>
          </table>
        ))}
        {data && (data.page > 1 || data.more) && (
          <div className="mt-3 flex items-center gap-2 text-sm">
            <button type="button" className="btn btn-sm" disabled={data.page <= 1} onClick={() => setPage(data.page - 1)}>‹</button>
            <span>{t('{from}–{to} of {total}', { from: (data.page - 1) * 20 + 1, to: (data.page - 1) * 20 + data.items.length, total: data.total })}</span>
            <button type="button" className="btn btn-sm" disabled={!data.more} onClick={() => setPage(data.page + 1)}>›</button>
          </div>
        )}
      </Modal>
    </>
  );
}
