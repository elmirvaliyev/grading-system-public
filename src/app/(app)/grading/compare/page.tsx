import Link from 'next/link';
import { db } from '@/server/db';
import { requireAccess } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { comparePeriods } from '@/server/period-compare';
import { levelsOfRoute } from '@/platform/permissions';
import { Badge, Card, Empty, GradeBadge, Notice, PageHeader } from '@/components/ui';
import { fmtMoney, fmtScore } from '@/lib/format';

export const dynamic = 'force-dynamic';

const STATE_TONE = { evaluated: 'green', added: 'green', removed: 'red', 'not evaluated': 'amber', absent: 'slate' } as const;
const signed = (n: number | null, fmt: (x: number) => string = String) => (n === null ? '—' : n > 0 ? `+${fmt(n)}` : n < 0 ? `−${fmt(-n)}` : '0');

/**
 * Comparing two or more evaluation periods (roadmap B10). Matched by the stable position id; closed periods
 * from their snapshot; a score or grade difference only between periods of the same methodology version.
 */
export default async function ComparePage({ searchParams }: { searchParams: Promise<{ p?: string | string[]; q?: string; unit?: string; kk?: string }> }) {
  const sp = await searchParams;
  const { scope, user } = await requireAccess();
  const { t } = await getI18n();
  const all = await db.evaluationPeriod.findMany({ where: { companyId: user.companyId ?? 1, domain: 'GRADING', status: { not: 'DRAFT' } }, orderBy: [{ startDate: 'asc' }, { id: 'asc' }], select: { id: true, name: true, status: true } });
  const chosen = [...new Set((Array.isArray(sp.p) ? sp.p : sp.p ? [sp.p] : []).map(Number).filter((n) => Number.isInteger(n) && all.some((x) => x.id === n)))];
  const ids = chosen.length >= 2 ? chosen : all.slice(-2).map((p) => p.id);
  const found = ids.length >= 2 ? await comparePeriods(ids, scope, { q: sp.q, unitId: sp.unit ? Number(sp.unit) : null, kk: sp.kk || null }, user.companyId ?? 1) : null;
  const res = found && found.periods.length >= 2 ? found : null;
  const units = res ? [...new Map(res.rows.flatMap((r) => r.cells).filter((c) => c?.unitId).map((c) => [c!.unitId!, c!.unitName])).entries()].sort((a, b) => a[1].localeCompare(b[1], 'az')) : [];
  const kks = res ? [...new Set(res.rows.flatMap((r) => r.cells).map((c) => c?.kk).filter((k): k is string => !!k))].sort() : [];

  return (
    <>
      <PageHeader title={t('Compare periods')} subtitle={t('Positions are matched by their id, not by code or title. A closed period is shown from its snapshot.')}>
        <Link href="/grading/archive" className="btn">{t('Period archive')}</Link>
        {(levelsOfRoute('/grading/periods') ?? []).includes(user.role) && <Link href="/grading/periods" className="btn">{t('Evaluation periods')}</Link>}
      </PageHeader>
      <Card className="mb-4">
        <form className="flex flex-wrap items-end gap-3 text-sm" data-compare-form>
          <fieldset className="flex flex-wrap gap-2"><legend className="label">{t('Periods (two or more)')}</legend>
            {all.map((p) => <label key={p.id} className="flex items-center gap-1"><input type="checkbox" name="p" value={p.id} defaultChecked={ids.includes(p.id)} />{p.name} <span className="text-xs text-slate-500">({t(p.status.toLowerCase())})</span></label>)}
          </fieldset>
          <label><span className="label">{t('Position')}</span><input name="q" defaultValue={sp.q ?? ''} className="input" placeholder={t('Pcode or title')} /></label>
          <label><span className="label">{t('Unit')}</span><select name="unit" defaultValue={sp.unit ?? ''} className="input"><option value="">{t('All')}</option>{units.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
          <label><span className="label">{t('Curation head (KK)')}</span><select name="kk" defaultValue={sp.kk ?? ''} className="input"><option value="">{t('All')}</option>{kks.map((k) => <option key={k} value={k}>KK {k}</option>)}</select></label>
          <button className="btn btn-primary">{t('Compare')}</button>
        </form>
      </Card>
      {!res ? <Notice>{t('Choose two or more periods that are active, closed or archived.')}</Notice> : (
        <>
          <Card title={t('Methodology, scale and population')} className="mb-4" pad={false}>
            <table className="tbl" data-compare-periods>
              <thead><tr><th>{t('Period')}</th><th>{t('Status')}</th><th>{t('Methodology version')}</th><th className="num">{t('Grades')}</th><th className="num">{t('Highest score')}</th><th className="num">{t('Population')}</th><th>{t('Source')}</th><th className="num">{t('Added')}</th><th className="num">{t('Removed')}</th><th className="num">{t('Not evaluated')}</th></tr></thead>
              <tbody>{res.periods.map((p, i) => (
                <tr key={p.id}><td>{p.name}</td><td>{t(p.status.toLowerCase())}</td><td>{p.versionName}</td><td className="num">{p.gradeCount ?? '—'}</td><td className="num">{p.maxScore === null ? '—' : fmtScore(p.maxScore)}</td><td className="num">{p.population}</td><td className="text-xs">{t(p.source)}</td>
                  <td className="num">{i ? res.counts[i].added : '—'}</td><td className="num">{i ? res.counts[i].removed : '—'}</td><td className="num">{res.counts[i].notEvaluated}</td></tr>
              ))}</tbody>
            </table>
            {res.periods.some((p, i) => i > 0 && p.versionId !== res.periods[i - 1].versionId) && <p className="px-4 py-2 text-xs text-amber-800" data-not-comparable>{t('Periods with a different methodology version: their scores and grade numbers are shown side by side, no difference is calculated.')}</p>}
          </Card>
          <Card pad={false}>
            {res.rows.length === 0 ? <Empty>{t('No position matches the filter.')}</Empty> : (
              <div className="overflow-x-auto">
                <table className="tbl" data-compare-rows>
                  <thead><tr><th>{t('Position')}</th>{res.periods.map((p, i) => <th key={p.id} colSpan={i ? 2 : 1}>{p.name}</th>)}</tr></thead>
                  <tbody>{res.rows.map((r) => (
                    <tr key={r.positionId} data-position={r.positionId}>
                      <td className="text-xs"><span className="font-mono">{r.pcode}</span> {r.title}</td>
                      {r.cells.map((c, i) => (
                        <FragmentCells key={i} first={i === 0}>
                          <td className="whitespace-nowrap text-xs">
                            <Badge tone={STATE_TONE[r.state[i] as keyof typeof STATE_TONE]}>{t(r.state[i])}</Badge>
                            {c && <div>{c.total !== null ? fmtScore(c.total) : '—'} · {c.grade !== null ? <GradeBadge grade={c.grade} /> : '—'} · {c.salaryMid !== null ? fmtMoney(c.salaryMid) : '—'}</div>}
                            {c && <div className="text-slate-500">{c.unitName} · KK {c.kk} · {t('headcount {n}', { n: c.headcount })}</div>}
                          </td>
                          {i > 0 && (
                            <td className="whitespace-nowrap text-xs" data-diff>
                              {r.diffs[i - 1].comparable ? <>{t('score')} {signed(r.diffs[i - 1].score, fmtScore)} · {t('grade')} {signed(r.diffs[i - 1].grade)}</> : <span className="text-slate-400">{t('not comparable')}</span>}
                              {r.diffs[i - 1].headcount !== null && r.diffs[i - 1].headcount !== 0 && <div>{t('headcount')} {signed(r.diffs[i - 1].headcount)}</div>}
                              {r.diffs[i - 1].budget !== null && r.diffs[i - 1].budget !== 0 && <div>{t('budget')} {signed(r.diffs[i - 1].budget, (x) => fmtMoney(x))}</div>}
                              {r.diffs[i - 1].kkChanged && <div className="text-amber-800">{t('curation head changed')}</div>}
                              {r.diffs[i - 1].unitChanged && <div className="text-amber-800">{t('unit changed')}</div>}
                            </td>
                          )}
                        </FragmentCells>
                      ))}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </>
  );
}

function FragmentCells({ children }: { children: React.ReactNode; first: boolean }) {
  return <>{children}</>;
}
