'use client';

// The positions of one unit of an ARCHIVED structure version (docs/11 step F), in the dialog of the live structure
// page (Modal). Loaded only when it opens, search and paging on the server (/api/structure-archive/[id]/positions);
// read only: no edit, deactivate, delete or grading. The employees of the chosen day come with the employee right.

import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '@/i18n/client';
import { Modal } from './action-form';
import { ActiveBadge } from './manage';

interface Item { rowId: number; positionId: number | null; pcode: string | null; title: string; unit: string; headcount: number; reportsTo: string | null; active: boolean; employees?: { employeeNo: string; fullName: string; primary: boolean; start: string; end: string | null; recordedUnit: string | null }[] }
interface Data { day: string; detail: boolean; unit: { rowId: number; name: string; code: string | null; type: string; path: string[] }; items: Item[]; total: number; page: number; more: boolean }

export function ArchivePositionsDialog({ versionId, unitRowId, name, day }: { versionId: number; unitRowId: number; name: string; day: string }) {
  const { t } = useI18n();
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
      const res = await fetch(`/api/structure-archive/${versionId}/positions?unit=${unitRowId}&children=${children ? 1 : 0}&page=${page}&day=${day}&q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new Error(res.status === 403 ? 'You do not have permission to do this.' : 'The positions could not be loaded.');
      setData(await res.json());
    } catch (e) { setError((e as Error).message); } finally { setLoading(false); }
  }, [versionId, unitRowId, children, page, day, q]);
  useEffect(() => { if (open) void load(); }, [open, load]);
  const people = data?.items.some((i) => i.employees !== undefined) ?? false;

  return (
    <>
      <button type="button" className="text-left hover:underline" onClick={() => setOpen(true)} data-archive-dialog={unitRowId}>{name}</button>
      <Modal open={open} onClose={() => setOpen(false)} title={t('Positions — {name}', { name })} wide>
        {data && <p className="mb-2 text-xs text-slate-500" data-unit-path>{data.unit.path.join(' › ')} · {data.unit.code} · {data.unit.type} · {t('archived version, read only')}</p>}
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder={t('Pcode or title')} className="input max-w-xs" aria-label={t('Search')} />
          <label className="flex items-center gap-1"><input type="checkbox" checked={children} onChange={(e) => { setChildren(e.target.checked); setPage(1); }} />{t('Include sub-units')}</label>
          {people && <span className="text-xs text-slate-500">{t('Employees on {date}', { date: data!.day })}</span>}
        </div>
        {loading && <p className="text-sm text-slate-500" role="status">{t('Loading…')}</p>}
        {error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{t(error)}</p>}
        {data && !loading && !error && (data.items.length === 0 ? <p className="text-sm text-slate-500">{t('No positions in this unit.')}</p> : (
          <table className="tbl" data-archive-positions>
            <thead><tr><th>Pcode</th><th>{t('Position title')}</th><th>{t('Unit')}</th><th className="num">{t('Headcount')}</th><th>{t('Reports to')}</th>{people && <th>{t('Employees')}</th>}<th>{t('Status')}</th></tr></thead>
            <tbody>{data.items.map((p) => (
              <tr key={p.rowId} data-archive-position={p.rowId}>
                <td className="font-mono text-xs">{p.pcode ?? '—'}</td><td>{p.title}</td><td className="text-xs">{p.unit}</td>
                <td className="num">{p.headcount}</td><td className="text-xs">{p.reportsTo ?? '—'}</td>
                {people && <td className="text-xs" data-archive-people>{p.employees!.length === 0 ? '—' : p.employees!.map((e) => (
                  <span key={`${e.employeeNo}-${e.start}`} className="block">{e.employeeNo} {e.fullName}{e.primary ? '' : ` (${t('additional')})`} · {e.start}{e.end ? ` – ${e.end}` : ''}
                    {e.recordedUnit !== null && <span className="block text-amber-800" data-archive-recorded-unit>{t('the assignment recorded another unit: {unit}', { unit: e.recordedUnit || '—' })}</span>}</span>
                ))}</td>}
                <td><ActiveBadge active={p.active} /></td>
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
