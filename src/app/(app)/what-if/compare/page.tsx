import Link from 'next/link';
import { db } from '@/server/db';
import { ORG_WIDE, requireUser } from '@/server/auth';
import { loadModel } from '@/server/model-repo';
import { getContext } from '@/server/views';
import { labelMaps } from '@/server/display-labels';
import { getI18n } from '@/i18n/server';
import { CompareForm } from '@/components/compare-form';
import { Notice, PageHeader, StatusBadge } from '@/components/ui';
import type { ModelDefinition } from '@/engine/types';

/** Category level-2 value that marks management positions in the workbook data. */
const MANAGEMENT_L2 = 'Rəhbər';

export default async function ComparePage({ searchParams }: { searchParams: Promise<{ s?: string; i?: string }> }) {
  const user = await requireUser(...ORG_WIDE);
  const { s, i } = await searchParams;
  const { t, locale } = await getI18n();
  const { version: baseline, versions } = await getContext();
  if (!baseline) return (<><PageHeader title={t('Model Comparison')} /><Notice>{t('No evaluated model version to compare against.')}</Notice></>);

  // indicators a version asks for that no position has an answer to
  const answered = new Set((await db.assessmentInput.findMany({ where: { assessment: { modelVersionId: baseline.id }, value: { not: null } }, distinct: ['factorCode'], select: { factorCode: true } })).map((x) => x.factorCode));
  const candidates: { id: number; name: string; status: string; model: ModelDefinition; missing: string[] }[] = [];
  for (const v of versions.filter((x) => x.id !== baseline.id && (user.role === 'ADMIN' || x.status !== 'DRAFT'))) {
    const model = await loadModel(v.id);
    const missing = model.factors.filter((f) => f.active && f.kind === 'INDICATOR' && f.sourceType === 'ANSWER' && !answered.has(f.code)).map((f) => f.code);
    if (missing.length) candidates.push({ ...v, model, missing });
  }
  const chosen = candidates.find((c) => String(c.id) === s) ?? candidates[0];
  if (!chosen) {
    return (
      <>
        <PageHeader title={t('Model Comparison')}><Link href="/what-if" className="btn">← {t('What-If Analysis')}</Link></PageHeader>
        <Notice tone="blue">{t('No model version has an indicator without answers, so there is nothing to make assumptions about. Use the What-If page to compare versions directly.')}</Notice>
      </>
    );
  }
  const code = chosen.missing.includes(i ?? '') ? i! : chosen.missing[0];
  const factor = chosen.model.factors.find((f) => f.code === code)!;
  const labels = await labelMaps(chosen.id, locale);
  const factorName = (c: string) => labels.factorNames[c] || chosen.model.factors.find((f) => f.code === c)!.name;
  // max points = total points × the weights on the path from the root
  let maxPoints = Number(chosen.model.parameters.find((p) => p.code === 'total_point')?.value ?? 0);
  for (let f = chosen.model.factors.find((x) => x.code === code); f; f = chosen.model.factors.find((x) => x.code === f!.parentCode)) maxPoints *= f.weight;

  const positions = await db.position.findMany({ where: { active: true, assessments: { some: { modelVersionId: baseline.id } } }, include: { unit1: true }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }] });
  const categories = [...new Set(positions.map((p) => p.positionCategory))].map((name) => {
    const list = positions.filter((p) => p.positionCategory === name);
    // pre-selected when most positions of the category are classified as management; the user can change it
    return { name, positions: list.length, management: list.filter((p) => p.categoryL2 === MANAGEMENT_L2).length * 2 > list.length };
  }).sort((a, b) => Number(b.management) - Number(a.management) || b.positions - a.positions);

  return (
    <>
      <PageHeader title={t('Model Comparison')} subtitle={t('Compare two model versions fairly when one of them scores an indicator that has no data yet')}>
        <Link href="/what-if" className="btn">← {t('What-If Analysis')}</Link>
      </PageHeader>
      <Notice>
        <b>{t('Scenario results are hypothetical.')}</b> {t('“{name}” exists only in {model}, and no position has a real answer for it. The numbers on this page depend entirely on the assumption you choose. Nothing here is saved, and neither model is changed or activated.', { name: factorName(code), model: chosen.name })}
      </Notice>

      <div className="mb-4 grid gap-3 md:grid-cols-2">
        <div className="card px-4 py-3 text-sm"><div className="text-xs text-slate-500">{t('Baseline (production)')}</div><div className="mt-0.5 flex items-center gap-2 font-medium">{baseline.name}<StatusBadge status={baseline.status} /></div></div>
        <div className="card px-4 py-3 text-sm">
          <div className="text-xs text-slate-500">{t('Compared with')}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            {candidates.map((c) => (
              <Link key={c.id} href={`/what-if/compare?s=${c.id}`} className={`flex items-center gap-2 rounded-md border px-2 py-1 ${c.id === chosen.id ? 'border-brand-600 bg-brand-50 font-medium text-brand-700' : 'border-slate-200 text-slate-600'}`}>{c.name}<StatusBadge status={c.status} /></Link>
            ))}
          </div>
          {chosen.missing.length > 1 && (
            <div className="mt-2 flex flex-wrap gap-2 text-xs">{t('Indicator without data:')}{chosen.missing.map((m) => <Link key={m} href={`/what-if/compare?s=${chosen.id}&i=${m}`} className={m === code ? 'font-semibold text-brand-700' : 'text-slate-600 underline'}>{factorName(m)}</Link>)}</div>
          )}
        </div>
      </div>

      <CompareForm key={`${chosen.id}-${code}`} baselineId={baseline.id} scenarioId={chosen.id} baselineName={baseline.name} scenarioName={chosen.name}
        indicator={{ code, name: factorName(code), maxPoints, options: factor.options.filter((o) => o.active).map((o) => ({ label: o.label, display: labels.optionLabels[code]?.[o.label] || o.label, coefficient: o.coefficient })) }}
        categories={categories}
        positions={positions.map((p) => ({ pcode: p.pcode, title: p.titleDetail || p.title, category: p.positionCategory, unit: p.unit1?.name ?? '' }))} />
    </>
  );
}
