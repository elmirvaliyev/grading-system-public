import Link from 'next/link';
import { db } from '@/server/db';
import { canEdit, requireAccess } from '@/server/auth';
import { positionWhere } from '@/server/scope';
import { dailyContext, getResultViews } from '@/server/views';
import { NoActivePeriod, PeriodTag } from '../grading/_parts/period-state';
import { Badge, Card, Empty, GradeBadge, PageHeader } from '@/components/ui';
import { fmtDateTime, fmtScore } from '@/lib/format';
import { getI18n } from '@/i18n/server';

const PAGE_SIZE = 50;

export default async function EvaluationList({ searchParams }: { searchParams: Promise<{ filter?: string; q?: string; page?: string; period?: string; v?: string }> }) {
  const { user, scope } = await requireAccess();
  const sp = await searchParams;
  const { filter = '', q = '', page = '1' } = sp;
  const { t, tm } = await getI18n();
  // answers are given in the ACTIVE period only; a closed or archived one is read in the period archive
  const { pv, active, missing } = await dailyContext(sp);
  if (!pv || !active) return <NoActivePeriod title={t('Job Evaluation')} missing={missing} basePath="/evaluation" hasActive={!!active} />;
  const positions = await db.position.findMany({ where: { active: true, ...positionWhere(scope) }, include: { unit1: true }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }] });
  const results = new Map((await getResultViews(pv, scope)).map((r) => [r.positionId, r]));
  const needle = q.trim().toLowerCase();
  const all = positions.map((p) => {
    const r = results.get(p.id);
    return { p, r, status: !r ? 'pending' : r.warnings.length ? 'review' : 'done' };
  });
  const rows = all.filter((x) => (!filter || x.status === filter) && (!needle || [x.p.pcode, x.p.title, x.p.titleDetail].some((s) => s.toLowerCase().includes(needle))));
  const count = (s: string) => all.filter((x) => x.status === s).length;
  // the tabs count every position; one page of rows is rendered (scripts/perf-check.ts)
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const pageRows = rows.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const link = (p: number) => `/evaluation?${new URLSearchParams({ ...(filter ? { filter } : {}), ...(q ? { q } : {}), page: String(p) })}`;
  const tab = (key: string, label: string, n: number) => (
    <Link href={`/evaluation${key ? `?filter=${key}` : ''}`} className={`rounded-md border px-3 py-1.5 text-sm ${filter === key ? 'border-brand-600 bg-brand-50 font-medium text-brand-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
      {t(label)} <span className="tabular-nums text-slate-400">{n}</span>
    </Link>
  );

  return (
    <>
      <PageHeader title={t('Job Evaluation')} subtitle={t('Answer the indicators for each position; the server calculates score, grade and salary range')}>
        <PeriodTag period={active} />
      </PageHeader>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {tab('', 'All', all.length)}{tab('pending', 'Pending', count('pending'))}{tab('review', 'Needs review', count('review'))}{tab('done', 'Evaluated', count('done'))}
        <form className="ml-auto flex gap-2">
          {filter && <input type="hidden" name="filter" value={filter} />}
          <input name="q" defaultValue={q} placeholder={t('Search Pcode or title')} className="input w-56" /><button className="btn">{t('Search')}</button>
        </form>
      </div>
      <Card pad={false}>
        {rows.length === 0 ? <Empty>{t('Nothing here.')}</Empty> : (
          <table className="tbl">
            <thead><tr><th>{t('Pcode')}</th><th>{t('Position')}</th><th>{t('Structure')}</th><th>{t('Status')}</th><th className="num">{t('Score')}</th><th>{t('Grade')}</th><th>{t('Last change')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {pageRows.map(({ p, r, status }) => (
                <tr key={p.id}>
                  <td className="whitespace-nowrap font-mono text-xs">{p.pcode}</td>
                  <td className="font-medium">{p.titleDetail || p.title}</td>
                  <td className="text-xs text-slate-600">{p.unit1?.name}</td>
                  <td>
                    {status === 'pending' ? <Badge tone="amber">{t('Pending')}</Badge> : status === 'review' ? <Badge tone="red">{t('Needs review')}</Badge> : <Badge tone="green">{t('Evaluated')}</Badge>}
                    {status === 'review' && <div className="mt-0.5 max-w-xs text-xs text-slate-500">{r!.warnings.map((w) => tm(w)).join('; ')}</div>}
                  </td>
                  <td className="num">{fmtScore(r?.total)}</td>
                  <td><GradeBadge grade={r?.grade} /></td>
                  <td className="whitespace-nowrap text-xs text-slate-500">{r ? fmtDateTime(r.updatedAt) : '—'}</td>
                  <td className="whitespace-nowrap text-right">
                    <Link href={`/evaluation/${p.id}`} className="btn btn-sm">{canEdit(user.role) ? t('Evaluate') : t('View')}</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {pages > 1 && (
        <div className="mt-3 flex items-center gap-2 text-sm" data-pager>
          {current > 1 && <Link className="btn btn-sm" href={link(current - 1)}>← {t('Previous')}</Link>}
          <span className="text-slate-600">{t('Page {p} of {n}', { p: current, n: pages })}</span>
          {current < pages && <Link className="btn btn-sm" href={link(current + 1)}>{t('Next')} →</Link>}
        </div>
      )}
    </>
  );
}
