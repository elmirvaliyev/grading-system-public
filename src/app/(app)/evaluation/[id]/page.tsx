import Link from 'next/link';
import { getActivePeriod } from '@/server/periods';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { canEdit, ORG_WIDE, requireAccess } from '@/server/auth';
import { inScope } from '@/server/scope';
import { getActiveVersion } from '@/server/model-repo';
import { labelMaps } from '@/server/display-labels';
import { getI18n } from '@/i18n/server';
import { localized } from '@/i18n/core';
import { EvaluationForm, type EvalGroup } from '@/components/evaluation-form';
import { GradeBadge, PageHeader } from '@/components/ui';
import { NoActivePeriod, PeriodTag } from '../../grading/_parts/period-state';
import { fmtMoney, fmtScore } from '@/lib/format';

export default async function EvaluatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, scope } = await requireAccess();
  const { t, locale } = await getI18n();
  const position = await db.position.findUnique({ where: { id: Number(id) || 0 }, include: { unit1: true, unit2: true, unit3: true } });
  if (!position || !inScope(scope, position)) notFound();
  // answers are given in the ACTIVE evaluation period, with its methodology version
  const period = await getActivePeriod();
  const version = period?.modelVersionId ? await db.modelVersion.findUnique({ where: { id: period.modelVersionId } }) : null;
  if (!period || !version) {
    return <NoActivePeriod title={position.titleDetail || position.title} missing={false} basePath="/evaluation" hasActive={false} />;
  }
  const factors = await db.factor.findMany({ where: { modelVersionId: version.id, active: true }, include: { options: { orderBy: { sortOrder: 'asc' } } }, orderBy: { sortOrder: 'asc' } });
  const assessment = await db.assessment.findUnique({
    where: { periodId_positionId: { periodId: period.id, positionId: position.id } },
    include: { inputs: true, result: true },
  });
  const answers = new Map(assessment?.inputs.map((i) => [i.factorCode, i.value]) ?? []);

  // one form section per group that directly holds answered indicators, in display order
  const groups: EvalGroup[] = factors.filter((f) => f.kind === 'GROUP').map((g) => ({
    name: localized(g, locale),
    indicators: factors.filter((f) => f.parentCode === g.code && f.kind === 'INDICATOR' && f.sourceType === 'ANSWER').map((f) => ({
      code: f.code, name: localized(f, locale), description: f.description ?? null, value: answers.get(f.code) ?? null,
      options: f.options.filter((o) => o.active).map((o) => ({ value: o.label, label: localized(o, locale), description: o.description ?? null })),
    })),
  })).filter((g) => g.indicators.length);
  const derived = factors.filter((f) => f.kind === 'INDICATOR' && f.sourceType !== 'ANSWER');
  const r = assessment?.result;
  const labels = await labelMaps(version.id, locale);

  return (
    <>
      <PageHeader title={position.titleDetail || position.title} subtitle={`${position.pcode} · ${[position.unit1?.name, position.unit2?.name, position.unit3?.name].filter(Boolean).filter((n, i, a) => a.indexOf(n) === i).join(' › ')}`}>
        <PeriodTag period={period} />
        <Link href="/evaluation" className="btn">← {t('Job Evaluation')}</Link>
        <Link href={`/positions/${position.id}`} className="btn">{t('Position details')}</Link>
        {assessment && <Link href={`/grading/${assessment.id}`} className="btn">{t('Calculation details')}</Link>}
      </PageHeader>

      <div className="card mb-4 flex flex-wrap items-center gap-x-8 gap-y-2 px-4 py-3 text-sm">
        <div><span className="text-slate-500">{t('Saved score')} </span><span className="font-semibold tabular-nums">{fmtScore(r?.totalScore)}</span></div>
        <div className="flex items-center gap-2"><span className="text-slate-500">{t('Grade')}</span><GradeBadge grade={r?.grade} name={r?.grade !== undefined && r?.grade !== null ? labels.gradeNames[r.grade] : undefined} /></div>
        <div><span className="text-slate-500">{t('Salary range')} </span><span className="tabular-nums">{fmtMoney(r?.salaryMin)} · {fmtMoney(r?.salaryMid)} · {fmtMoney(r?.salaryMax)}</span></div>
        <div className="text-xs text-slate-500">{t('Model:')} {version.name}</div>
      </div>

      <EvaluationForm positionId={position.id} groups={groups} canSave={canEdit(user.role)} canPreview={ORG_WIDE.includes(user.role)} note={assessment?.note ?? ''} labels={labels} />

      {derived.length > 0 && (
        <p className="mt-4 text-xs text-slate-500">
          {t('Also scored automatically from the position record: {list} (structure types, position category “{category}”, job family “{family}”).', { list: derived.map((d) => localized(d, locale)).join(', '), category: position.positionCategory || '—', family: position.jobFamily || '—' })}
        </p>
      )}
    </>
  );
}
