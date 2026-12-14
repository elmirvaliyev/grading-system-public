// Calculation details of one assessment: the daily page (active period) and the period archive (snapshot).
// The caller has checked the period and the scope; the archive shows no evaluation or edit action.

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db, num, numOrNull } from '@/server/db';
import type { Scope } from '@/server/scope';
import { inScope } from '@/server/scope';
import { loadModel } from '@/server/model-repo';
import { labelMaps } from '@/server/display-labels';
import { isFrozen } from '@/server/period-close';
import { getI18n } from '@/i18n/server';
import { buildGradeTable, compileModel } from '@/engine/engine';
import type { BreakdownNode } from '@/engine/types';
import { BreakdownTable } from '@/components/breakdown';
import { Card, GradeBadge, Notice, PageHeader, Stat, StatusBadge } from '@/components/ui';
import { fmtDate, fmtDateTime, fmtMoney, fmtPct, fmtScore } from '@/lib/format';
import { PeriodTag } from './period-state';

export const loadAssessment = (id: number) => db.assessment.findUnique({
  where: { id },
  include: { result: true, modelVersion: true, period: true, position: { include: { unit1: true, unit2: true, unit3: true } } },
});
type Loaded = NonNullable<Awaited<ReturnType<typeof loadAssessment>>>;

export async function CalculationView({ a, scope, archive }: { a: Loaded; scope: Scope; archive: boolean }) {
  const { t, tm, locale } = await getI18n();
  // a closed or archived period: the position as it was frozen (the scope is today's rule on the units it had)
  const frozen = isFrozen(a.period) ? await db.periodSnapshotRow.findFirst({ where: { assessmentId: a.id, snapshot: { current: true } }, include: { snapshot: true } }) : null;
  // a frozen period with a snapshot shows only what the snapshot holds (never today's data of another row)
  if (isFrozen(a.period) && !frozen && (await db.periodSnapshot.count({ where: { periodId: a.periodId, current: true } }))) notFound();
  if (!inScope(scope, frozen ?? a.position)) notFound();
  const r = a.result;
  const p = frozen ? { ...a.position, pcode: frozen.pcode, title: frozen.title, titleDetail: '', headcount: frozen.headcount, currentBudget: frozen.currentBudget } : a.position;
  const back = archive ? `/grading/archive/${a.periodId}` : '/grading';
  const header = (
    <PageHeader title={t('Calculation Details')} subtitle={`${p.titleDetail || p.title} · ${p.pcode}`}>
      <PeriodTag period={a.period} />
      <Link href={back} className="btn" data-back>← {archive ? t('Results of the period') : t('Grading Results')}</Link>
      {!archive && <Link href={`/evaluation/${p.id}`} className="btn">{t('Evaluation')}</Link>}
      {r && <a href={`/api/export?type=breakdown&assessment=${a.id}`} className="btn">{t('Export to Excel')}</a>}
    </PageHeader>
  );
  if (!r) return (<>{header}<Notice>{t('This assessment has not been calculated yet.')}</Notice></>);
  const breakdown = JSON.parse(r.breakdown) as BreakdownNode;
  const warnings = JSON.parse(r.warnings) as string[];
  const maxScore = num(r.maxScore), total = num(r.totalScore);
  // the grade table this result was graded against: the version's rules at the stored population maximum
  const table = buildGradeTable(compileModel(frozen ? JSON.parse(frozen.snapshot.model) : await loadModel(a.modelVersionId)), maxScore);
  const row = table.find((g) => g.grade === r.grade);
  const next = table.filter((g) => g.scoreMin !== null && g.scoreMin > total).sort((x, y) => x.scoreMin! - y.scoreMin!)[0];
  const labels = await labelMaps(a.modelVersionId, locale);
  const nm = (n: BreakdownNode) => labels.factorNames[n.code] || n.name;
  const gradeName = r.grade !== null ? labels.gradeNames[r.grade] : undefined;

  return (
    <>
      {header}
      {frozen && <Notice tone="blue"><span data-frozen>{t('Period "{name}" is {status}: shown as frozen on {date}.', { name: a.period.name, status: t(a.period.status.toLowerCase()), date: fmtDate(frozen.snapshot.closedAt) })}</span></Notice>}
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-slate-600">
        {t('Calculated with')} <span className="font-medium text-slate-900">{a.modelVersion.name}</span><StatusBadge status={a.modelVersion.status} />
        <span>{t('effective {from} → {to}', { from: fmtDate(a.modelVersion.effectiveFrom), to: fmtDate(a.modelVersion.effectiveTo) })}</span>
        <span className="text-slate-400">· {t('calculated {at}', { at: fmtDateTime(r.calculatedAt) })}</span>
      </div>
      {warnings.length > 0 && <Notice>{t('Some inputs score 0 because they are not in the option list:')} {warnings.map((w) => tm(w)).join('; ')}.</Notice>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label={t('Total score')} value={fmtScore(total)} hint={t('{pct} of {max} points', { pct: fmtPct(r.totalPct), max: fmtScore(breakdown.maxPoints) })} />
        <div className="card px-4 py-3"><div className="text-xs font-medium text-slate-500">{t('Grade')}</div><div className="mt-1.5 flex items-center gap-2"><GradeBadge grade={r.grade} />{gradeName && <span className="text-sm">{gradeName}</span>}</div>
          <div className="mt-1 text-xs text-slate-500">{row && row.scoreMin !== null ? t('threshold {n}', { n: fmtScore(row.scoreMin) }) : ''}</div></div>
        <Stat label={t('Salary minimum')} value={fmtMoney(numOrNull(r.salaryMin))} />
        <Stat label={t('Salary midpoint')} value={fmtMoney(numOrNull(r.salaryMid))} />
        <Stat label={t('Salary maximum')} value={fmtMoney(numOrNull(r.salaryMax))} />
      </div>

      <Card title={t('How the score was calculated')} className="mt-4" pad={false}>
        <BreakdownTable breakdown={breakdown} labels={labels} />
      </Card>

      <Card title={t('How the grade and salary range were determined')} className="mt-4">
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-700">
          <li>{t('Total score {total} = {parts}.', { total: fmtScore(total), parts: breakdown.children?.map((c) => `${nm(c)} ${fmtScore(c.points)}`).join(' + ') ?? '' })}</li>
          {a.modelVersion.gradeMethod === 'FORMULA'
            ? <li>{t('Grade thresholds follow the highest score in the population ({max}): each grade starts at its formula value for that maximum.', { max: fmtScore(maxScore) })}</li>
            : <li>{t('Grade thresholds are the fixed boundaries configured in this model version.')}</li>}
          <li>
            {t('Grade {g} is the highest grade whose threshold ({th}) does not exceed the score', { g: r.grade ?? '—', th: fmtScore(row?.scoreMin) })}
            {next ? ` — ${t('the next grade ({g}) starts at {th}, {d} points away.', { g: next.grade, th: fmtScore(next.scoreMin), d: fmtScore(next.scoreMin! - total) })}` : ` — ${t('this is the top grade.')}`}
          </li>
          <li>{t('Salary range of grade {g}: {min} – {mid} – {max} ({source}).', { g: r.grade ?? '—', min: fmtMoney(numOrNull(r.salaryMin)), mid: fmtMoney(numOrNull(r.salaryMid)), max: fmtMoney(numOrNull(r.salaryMax)), source: a.modelVersion.salaryMethod === 'FORMULA' ? t('from the salary formulas') : t('from the manual salary table') })}</li>
          <li>{t('Budget at midpoint for this position: {mid} × {n} employees = {total}; current budget {current}.', { mid: fmtMoney(numOrNull(r.salaryMid)), n: p.headcount, total: fmtMoney((numOrNull(r.salaryMid) ?? 0) * p.headcount), current: fmtMoney(num(p.currentBudget)) })}</li>
        </ol>
        <p className="mt-3 text-xs text-slate-500">{t('See Grade Structure for all thresholds and the formulas behind them.')} <Link className="text-brand-600 hover:underline" href={archive ? `/grading/archive/${a.periodId}?tab=structure` : '/grade-structure'}>{t('Grade Structure')} →</Link></p>
      </Card>
    </>
  );
}
