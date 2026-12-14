// Grade structure, salary structure and budget of ONE period: the daily screens (the active period) and a
// period in the archive (its snapshot). `resultsBase` is the result list of the same period.

import Link from 'next/link';
import { getBudget, getGradeStructure } from '@/server/views';
import { labelMaps } from '@/server/display-labels';
import type { PeriodRef } from '@/server/periods';
import type { Scope } from '@/server/scope';
import { getI18n } from '@/i18n/server';
import { BarChart, HBarChart, RangeChart } from '@/components/charts';
import { Card, GradeBadge, Notice, Stat } from '@/components/ui';
import { fmtInt, fmtMoney, fmtMoney0, fmtPct, fmtScore, fmtSignedPct } from '@/lib/format';
import type { BudgetRow } from '@/engine/types';

type Pv = PeriodRef & { modelVersionId: number };

export async function GradeStructureView({ pv, scope, resultsBase }: { pv: Pv; scope: Scope; resultsBase: string }) {
  const { t, locale } = await getI18n();
  const [{ rows, maxScore, model, errors }, labels] = await Promise.all([getGradeStructure(pv, scope), labelMaps(pv.modelVersionId, locale)]);
  const desc = [...rows].sort((a, b) => b.grade - a.grade);
  const formula = model.formulas.find((f) => f.code === 'score_min');
  const named = Object.keys(labels.gradeNames).length > 0;
  return (
    <>
      {errors.length > 0 && <Notice tone="red">{errors.join('; ')}</Notice>}
      <Notice tone="blue">
        {model.gradeMethod === 'FORMULA'
          ? <>{t('Thresholds are calculated: {expr}. The highest score in the population is {max}, so thresholds move when that score changes. An administrator can switch a draft version to fixed boundaries in the Admin Panel.', { expr: formula?.expression ?? '', max: fmtScore(maxScore) })} <Link href="/admin" className="underline">{t('Admin Panel')}</Link></>
          : t('This version uses fixed grade boundaries; they do not depend on the population.')}
      </Notice>
      <div className="grid gap-4 xl:grid-cols-5">
        <Card title={t('Grades')} pad={false} className="xl:col-span-3">
          <table className="tbl">
            <thead><tr><th>{t('Grade')}</th>{named && <th>{t('Name')}</th>}<th className="num">{t('Score from')}</th><th className="num">{t('Midpoint')}</th><th className="num">{t('Score to')}</th><th className="num">{t('Positions')}</th><th className="num">{t('Employees')}</th></tr></thead>
            <tbody>
              {desc.map((g) => (
                <tr key={g.grade}>
                  <td><GradeBadge grade={g.grade} name={labels.gradeNames[g.grade]} /></td>
                  {named && <td>{labels.gradeNames[g.grade] ?? ''}</td>}
                  <td className="num">{fmtScore(g.scoreMin)}</td>
                  <td className="num text-slate-500">{fmtScore(g.values.score_mid)}</td>
                  <td className="num text-slate-500">{fmtScore(g.values.score_max)}</td>
                  <td className="num">{g.positions ? <Link className="text-brand-700 hover:underline" href={`${resultsBase}?grade=${g.grade}`}>{fmtInt(g.positions)}</Link> : '0'}</td>
                  <td className="num">{fmtInt(g.headcount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title={t('Employees by grade')} className="xl:col-span-2">
          <BarChart xTitle={t('Grade')} series={[t('Employees')]} data={rows.map((g) => ({ label: String(g.grade), values: [g.headcount] }))} height={260} />
        </Card>
      </div>
    </>
  );
}

export async function SalaryStructureView({ pv, scope }: { pv: Pv; scope: Scope }) {
  const { t } = await getI18n();
  const { rows, model, views } = await getGradeStructure(pv, scope);
  const desc = [...rows].sort((a, b) => b.grade - a.grade);
  const param = (code: string) => model.parameters.find((p) => p.code === code)?.value;
  // market midpoint (average of market min and max) averaged over the positions of a grade that have market data
  const market = (grade: number) => {
    const m = views.filter((v) => v.grade === grade && v.marketMin !== null && v.marketMax !== null).map((v) => (v.marketMin! + v.marketMax!) / 2);
    return m.length ? m.reduce((s, x) => s + x, 0) / m.length : null;
  };
  return (
    <>
      <Notice tone="blue">
        {model.salaryMethod === 'FORMULA'
          ? t('Grade 0 starts at the minimum wage ({wage}). Each grade’s minimum is the grade below plus a step that grows with the grade (up to {step} at the top) plus inflation ({inflation}). Midpoint and maximum add half and all of the gap to the grade below.', { wage: fmtMoney(param('min_wage')), step: fmtPct(param('salary_step_rate')), inflation: fmtPct(param('inflation_rate')) })
          : t('This version uses a manually maintained salary table.')}
      </Notice>
      <div className="grid gap-4 xl:grid-cols-5">
        <Card title={t('Salary ranges')} pad={false} className="xl:col-span-3">
          <table className="tbl">
            <thead><tr><th>{t('Grade')}</th><th className="num">{t('Step')}</th><th className="num">{t('Minimum')}</th><th className="num">{t('Midpoint')}</th><th className="num">{t('Maximum')}</th><th className="num">{t('Avg. market mid')}</th><th className="num">{t('Employees')}</th></tr></thead>
            <tbody>
              {desc.map((g) => (
                <tr key={g.grade}>
                  <td><GradeBadge grade={g.grade} /></td>
                  <td className="num text-slate-500">{g.values.increase_pct === undefined ? '—' : fmtPct(g.values.increase_pct)}</td>
                  <td className="num">{fmtMoney(g.salaryMin)}</td>
                  <td className="num font-medium">{fmtMoney(g.salaryMid)}</td>
                  <td className="num">{fmtMoney(g.salaryMax)}</td>
                  <td className="num text-slate-500">{fmtMoney(market(g.grade))}</td>
                  <td className="num">{fmtInt(g.headcount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title={t('Salary range by grade')} className="xl:col-span-2">
          <RangeChart height={320} data={rows.filter((g) => g.salaryMin !== null).map((g) => ({ label: String(g.grade), min: g.salaryMin!, mid: g.salaryMid!, max: g.salaryMax! }))} />
        </Card>
      </div>
    </>
  );
}

export async function BudgetView({ pv, scope }: { pv: Pv; scope: Scope }) {
  const { t } = await getI18n();
  const { rows, total } = await getBudget(pv, scope);
  const sorted = [...rows].sort((a, b) => b.mid - a.mid);
  const line = (r: BudgetRow, bold = false) => (
    <tr key={r.unit} className={bold ? 'bg-slate-50 font-semibold' : ''}>
      <td>{bold ? t('Total') : r.unit}</td>
      <td className="num">{fmtInt(r.positions)}</td>
      <td className="num">{fmtInt(r.headcount)}</td>
      <td className="num">{fmtMoney(r.current)}</td>
      <td className="num">{fmtMoney(r.min)}</td><td className="num">{fmtMoney(r.mid)}</td><td className="num">{fmtMoney(r.max)}</td>
      <td className="num">{fmtSignedPct(r.growthMin)}</td><td className="num">{fmtSignedPct(r.growthMid)}</td><td className="num">{fmtSignedPct(r.growthMax)}</td>
    </tr>
  );
  const vs = (g: number | null) => t('{pct} vs current', { pct: fmtSignedPct(g) });
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('Current payroll')} value={fmtMoney0(total.current)} hint={t('{n} employees', { n: fmtInt(total.headcount) })} />
        <Stat label={t('At grade minimum')} value={fmtMoney0(total.min)} hint={vs(total.growthMin)} />
        <Stat label={t('At grade midpoint')} value={fmtMoney0(total.mid)} hint={vs(total.growthMid)} />
        <Stat label={t('At grade maximum')} value={fmtMoney0(total.max)} hint={vs(total.growthMax)} />
      </div>
      <Card title={t('By structure')} pad={false} className="mt-4">
        <table className="tbl">
          <thead>
            <tr><th>{t('Structure')}</th><th className="num">{t('Positions')}</th><th className="num">{t('Employees')}</th><th className="num">{t('Current')}</th><th className="num">{t('Grade min')}</th><th className="num">{t('Grade mid')}</th><th className="num">{t('Grade max')}</th><th className="num">Δ {t('Min')}</th><th className="num">Δ {t('Mid')}</th><th className="num">Δ {t('Max')}</th></tr>
          </thead>
          <tbody>{sorted.map((r) => line(r))}{line(total, true)}</tbody>
        </table>
      </Card>
      <Card title={t('Current payroll vs grade midpoint, by structure')} className="mt-4">
        <HBarChart series={[t('Current payroll'), t('Grade midpoint')]} data={sorted.map((r) => ({ label: r.unit, values: [r.current, r.mid] }))} />
      </Card>
    </>
  );
}
