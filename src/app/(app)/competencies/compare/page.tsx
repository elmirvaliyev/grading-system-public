import Link from 'next/link';
import { db } from '@/server/db';
import { requireAccess } from '@/server/auth';
import { ARCHIVE_STATUSES } from '@/core/competency-archive';
import { comparison } from '@/core/competency-compare';
import { CHANGE_TEXT, NOT_COMPARABLE_TEXT } from '@/lib/competency-texts';
import { getI18n } from '@/i18n/server';
import { Pager } from '@/components/pager';
import { Card, Empty, Notice, PageHeader } from '@/components/ui';
import { fmtDate } from '@/lib/format';
import { SnapshotNote } from '../_parts';

export const dynamic = 'force-dynamic';

/** The comparison of closed and archived competency periods (G3.3), read only, matched by stable ids. */
export default async function ComparePage({ searchParams }: { searchParams: Promise<{ p?: string | string[]; q?: string; page?: string }> }) {
  const sp = await searchParams;
  const { user, scope } = await requireAccess('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const companyId = user.companyId ?? 1;
  const chosen = [sp.p ?? []].flat().map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const q = sp.q ?? '';
  const choices = await db.competencyPeriod.findMany({ where: { companyId, status: { in: ARCHIVE_STATUSES } }, orderBy: [{ endDate: 'desc' }, { id: 'desc' }], take: 60, select: { id: true, name: true, startDate: true, endDate: true, status: true } });
  let result: Awaited<ReturnType<typeof comparison>> | null = null, error: string | null = null;
  if (chosen.length) {
    try { result = await comparison(db, companyId, scope, { periodIds: chosen, q }, Number(sp.page) || 1); } catch (e) { error = e instanceof Error ? e.message : String(e); }
  }
  const params = (extra: Record<string, string> = {}) => { const u = new URLSearchParams(); for (const id of chosen) u.append('p', String(id)); if (q) u.set('q', q); for (const [k, v] of Object.entries(extra)) u.set(k, v); return u.toString(); };
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);

  return (
    <>
      <PageHeader title={t('Period comparison')} subtitle={t('Closed and archived competency periods side by side, matched by employee, assessed position and competency.')}>
        <Link className="btn" href="/competencies/archive">{t('Period archive')}</Link>
        {result && <a className="btn" href={`/api/competency/export?type=compare&${params()}`} data-export="compare">{t('Export comparison (Excel)')}</a>}
      </PageHeader>
      <Card title={t('Periods to compare')}>
        {choices.length < 2 ? <p className="text-sm text-slate-500">{t('At least two closed or archived periods are needed for a comparison.')}</p> : (
          <form className="space-y-3" data-compare-form>
            <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
              {choices.map((c) => (
                <label key={c.id} className="flex items-center gap-2 text-sm"><input type="checkbox" name="p" value={c.id} defaultChecked={chosen.includes(c.id)} data-compare-period={c.name} /> {c.name} <span className="text-xs text-slate-500">{fmtDate(c.startDate)} — {fmtDate(c.endDate)} · {t(c.status === 'CLOSED' ? 'Closed' : 'Archived')}</span></label>
              ))}
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <label className="block"><span className="label">{t('Search')}</span><input name="q" defaultValue={q} className="input w-64" placeholder={t('Employee, PCODE or position')} /></label>
              <button className="btn btn-primary">{t('Compare')}</button>
            </div>
          </form>
        )}
      </Card>
      {error && <div className="mt-3"><Notice tone="amber">{t(error)}</Notice></div>}
      {result && (
        <div className="mt-4">
          <Notice tone="blue">{t('A difference of final scores is shown only when both results rest on the same scale version, weighting, competencies and weights (the same model version alone is not enough); a level difference only on the same scale version. Otherwise the reason is shown instead. Results are completed or published results; no percentages or result groups are derived.')}</Notice>
          <SnapshotNote />
          <Card title={t('{n} employees', { n: result.employees })} pad={false}>
            {result.rows.length === 0 ? <Empty>{t('No result matches.')}</Empty> : (
              <table className="tbl" data-compare-rows={result.rows.length}>
                <thead><tr><th>{t('Employee')}</th>{result.periods.map((p) => <th key={p.id} className="num">{p.name}</th>)}<th>{t('Comparison')}</th></tr></thead>
                <tbody>
                  {result.rows.map((r) => (
                    <tr key={`${r.employeeId}:${r.positionId}:${r.isPrimary}`} data-compare-row={`${r.employeeNo}:${r.pcode}`}>
                      <td className="align-top">
                        <div className="font-medium">{r.employeeNo} · {r.employeeName}</div>
                        <div className="text-xs"><span className="font-mono">{r.pcode}</span> · {r.positionTitle}{!r.isPrimary && <span className="ml-1 text-amber-800">({t('additional assignment')})</span>}</div>
                        {r.ambiguous.length > 0 && <div className="text-xs text-amber-800" data-ambiguous={r.ambiguous.map((x) => x.periodId).join(',')}>{t('Not matched in {list}: several results of this employee on this position and assignment kind; none is picked at random.', { list: r.ambiguous.map((x) => `${result!.periods.find((p) => p.id === x.periodId)?.name} (${x.count})`).join(', ') })}</div>}
                        {r.positionChanged.length > 0 && <div className="text-xs text-amber-800" data-position-changed>{t('Position changed: also assessed on {list}; not taken as the same position.', { list: r.positionChanged.map((o) => `${o.pcode} ${o.positionTitle}`).join(', ') })}</div>}
                      </td>
                      {r.cells.map((c, i) => <td key={i} className="num align-top" data-cell-score={c?.finalScore ?? ''}>{c ? <><Link className="text-brand-700 hover:underline" href={`/competencies/archive/${c.periodId}/${c.assessmentId}`}>{c.finalScore ?? '—'}</Link><div className="text-xs text-slate-500">{c.scaleLabel}</div></> : <span className="text-slate-400">—</span>}</td>)}
                      <td className="align-top text-xs">
                        {r.steps.length === 0 ? <span className="text-slate-500">{t('Only one period: nothing to compare.')}</span> : r.steps.map((s) => (
                          <details key={`${s.fromPeriodId}-${s.toPeriodId}`} className="mb-1" data-step={s.scoreDelta ?? 'n/a'}>
                            <summary className="cursor-pointer">
                              {result!.periods.find((p) => p.id === s.fromPeriodId)?.name} → {result!.periods.find((p) => p.id === s.toPeriodId)?.name}:{' '}
                              {s.scoreDelta !== null ? <b data-score-delta={s.scoreDelta}>{s.scoreDelta}</b> : <span className="text-amber-800" data-not-comparable={s.notComparable.join(',')}>{t('not comparable')} ({s.notComparable.map((x) => t(NOT_COMPARABLE_TEXT[x])).join(', ')})</span>}
                            </summary>
                            {s.changes.length > 0 && <div className="mt-1">{t('Changed')}: {s.changes.map((x) => t(CHANGE_TEXT[x])).join(', ')}</div>}
                            {s.added.length > 0 && <div>{t('Added competencies')}: {s.added.join(', ')}</div>}
                            {s.removed.length > 0 && <div>{t('Removed competencies')}: {s.removed.join(', ')}</div>}
                            <table className="mt-1 w-full text-xs">
                              <thead><tr><th className="text-left">{t('Competency')}</th><th>{t('Required')}</th><th>{t('Actual')}</th><th>{t('Difference')}</th></tr></thead>
                              <tbody>{s.competencies.map((c) => {
                                const item = r.cells.find((x) => x?.periodId === s.toPeriodId)?.items.find((i) => i.competencyId === c.competencyId);
                                return (
                                  <tr key={c.competencyId} data-level-delta={c.levelDelta ?? ''}>
                                    <td>{c.code}{item ? ` · ${name(item)}` : ''}</td>
                                    <td className="text-center">{c.requiredFrom} → {c.requiredTo}</td>
                                    <td className="text-center">{c.scoreFrom ?? '—'} → {c.scoreTo ?? '—'}</td>
                                    <td className="text-center">{c.levelDelta ?? <span className="text-slate-500">{c.reason === 'SCALE_VERSION' ? t('different scale versions') : t('no answer')}</span>}</td>
                                  </tr>
                                );
                              })}</tbody>
                            </table>
                          </details>
                        ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Pager current={result.current} pages={result.pages} link={(n) => `/competencies/compare?${params({ page: String(n) })}`} />
        </div>
      )}
    </>
  );
}
