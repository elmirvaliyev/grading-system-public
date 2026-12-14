// The result list of ONE period: the daily Results page (the active period) and a period in the archive
// (its snapshot). Filters and links stay inside that period: `base` is the page of the period.

import Link from 'next/link';
import { getResultViews } from '@/server/views';
import type { PeriodRef } from '@/server/periods';
import type { Scope } from '@/server/scope';
import { getI18n } from '@/i18n/server';
import { Badge, Card, Empty, GradeBadge } from '@/components/ui';
import { fmtInt, fmtMoney, fmtPct, fmtScore } from '@/lib/format';
import { Pager, pageOf } from '@/components/pager';

export type ResultFilter = { q?: string; unit?: string; grade?: string; sort?: string; page?: string };

/** Results shown per page; the filter, the counts and the export cover every result of the period. */
export const RESULT_PAGE = 50;

export async function resultRows(pv: PeriodRef, scope: Scope, sp: ResultFilter) {
  const all = await getResultViews(pv, scope);
  const units = [...new Set(all.map((r) => r.unit1).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'az'));
  const grades = [...new Set(all.map((r) => r.grade).filter((g): g is number => g !== null))].sort((a, b) => b - a);
  const needle = (sp.q ?? '').trim().toLowerCase();
  let rows = all.filter((r) => (!sp.unit || r.unit1 === sp.unit) && (!sp.grade || String(r.grade) === sp.grade)
    && (!needle || [r.pcode, r.title, r.jobFamily, r.positionCategory].some((s) => s.toLowerCase().includes(needle))));
  if (sp.sort === 'score') rows = [...rows].sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
  return { all, rows, units, grades, filtered: Boolean(sp.q || sp.unit || sp.grade || sp.sort) };
}

/** `base`: the page of the period (/grading, or /grading/archive/<id>); details open below it. */
export async function ResultsTable({ data, sp, base, currency, review }: { data: Awaited<ReturnType<typeof resultRows>>; sp: ResultFilter; base: string; currency: string; review?: Map<number, string> }) {
  const { t } = await getI18n();
  const { units, grades, filtered } = data;
  // one page of rows is rendered (all of them made the page and its payload grow with the population)
  const { rows, pages, current } = pageOf(data.rows, sp.page, RESULT_PAGE);
  const link = (p: number) => `${base}?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(sp.unit ? { unit: sp.unit } : {}), ...(sp.grade ? { grade: sp.grade } : {}), ...(sp.sort ? { sort: sp.sort } : {}), page: String(p) })}`;
  return (
    <>
      <form action={base} className="mb-3 flex flex-wrap items-end gap-2" data-results-filter>
        <div><label className="label">{t('Search')}</label><input name="q" defaultValue={sp.q} className="input w-56" placeholder={t('Pcode, title…')} /></div>
        <div><label className="label">{t('Structure')}</label><select name="unit" defaultValue={sp.unit} className="input w-64"><option value="">{t('All')}</option>{units.map((u) => <option key={u}>{u}</option>)}</select></div>
        <div><label className="label">{t('Grade')}</label><select name="grade" defaultValue={sp.grade} className="input"><option value="">{t('All')}</option>{grades.map((g) => <option key={g}>{g}</option>)}</select></div>
        <div><label className="label">{t('Order')}</label><select name="sort" defaultValue={sp.sort} className="input"><option value="">{t('Workbook order')}</option><option value="score">{t('Score, high to low')}</option></select></div>
        <button className="btn">{t('Apply')}</button>
        {filtered && <Link href={base} className="btn">{t('Clear')}</Link>}
      </form>
      <Card pad={false}>
        {rows.length === 0 ? <Empty>{t('No results match the filter.')}</Empty> : (
          <table className="tbl" data-results>
            <thead>
              <tr>
                <th>{t('Pcode')}</th><th>{t('Position')}</th><th>{t('Structure')}</th><th>{t('Category')}</th><th className="num">{t('Score')}</th><th className="num">%</th><th>{t('Grade')}</th>
                <th className="num">{t('Min')}{currency && `, ${currency}`}</th><th className="num">{t('Mid')}</th><th className="num">{t('Max')}</th><th className="num">{t('Market mid')}</th><th className="num">{t('Headcount')}</th><th className="text-right">{t('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.assessmentId} data-result={r.assessmentId}>
                  <td className="whitespace-nowrap font-mono text-xs">{r.pcode}</td>
                  <td>
                    <span className="font-medium">{r.title}</span>
                    {r.warnings.length > 0 && <span className="ml-2"><Badge tone="amber">{t('check answers')}</Badge></span>}
                    {review?.has(r.assessmentId) && <span className="ml-2" title={review.get(r.assessmentId)} data-review={r.assessmentId}><Badge tone="red">{t('needs a review')}</Badge></span>}
                  </td>
                  <td className="text-xs text-slate-600">{r.unit1}</td>
                  <td className="text-xs">{r.positionCategory}</td>
                  <td className="num font-medium">{fmtScore(r.total)}</td>
                  <td className="num text-slate-500">{fmtPct(r.pct)}</td>
                  <td><GradeBadge grade={r.grade} /></td>
                  <td className="num">{fmtMoney(r.salaryMin)}</td>
                  <td className="num">{fmtMoney(r.salaryMid)}</td>
                  <td className="num">{fmtMoney(r.salaryMax)}</td>
                  <td className="num text-slate-500">{r.marketMin !== null && r.marketMax !== null ? fmtMoney((r.marketMin + r.marketMax) / 2) : '—'}</td>
                  <td className="num">{fmtInt(r.headcount)}</td>
                  <td className="text-right"><Link href={`${base}/${r.assessmentId}`} className="btn btn-sm">{t('View')}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Pager current={current} pages={pages} link={link} />
    </>
  );
}
