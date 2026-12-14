import Link from 'next/link';
import { db } from '@/server/db';
import { ORG_WIDE, requireUser } from '@/server/auth';
import { loadModel } from '@/server/model-repo';
import { getContext, getGradeStructure, periodOf } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { localized } from '@/i18n/core';
import { ScenarioForm } from '@/components/scenario-form';
import { Card, Notice, PageHeader, StatusBadge } from '@/components/ui';
import type { FactorDef } from '@/engine/types';

export default async function WhatIfPage({ searchParams }: { searchParams: Promise<{ s?: string; q?: string }> }) {
  const user = await requireUser(...ORG_WIDE);
  const { s, q = '' } = await searchParams;
  const { t, locale } = await getI18n();
  const ctx = await getContext();
  const { version: baseline, versions } = ctx;
  // What-If works with the answers of the ACTIVE period (docs/08 §2.5)
  const pv = ctx.period?.status === 'ACTIVE' ? periodOf(ctx) : null;
  if (!baseline || !pv) return (<><PageHeader title={t('What-If Analysis')} /><Notice>{t('No evaluated model version to simulate against.')}</Notice></>);
  const selectable = versions.filter((v) => user.role === 'ADMIN' || v.status !== 'DRAFT');
  const scenarioV = selectable.find((v) => String(v.id) === s) ?? selectable.find((v) => v.id === baseline.id)!;
  const [scenario, structure, factorRows, paramRows] = await Promise.all([
    loadModel(scenarioV.id), getGradeStructure(pv, null),
    db.factor.findMany({ where: { modelVersionId: scenarioV.id } }), db.parameter.findMany({ where: { modelVersionId: scenarioV.id } }),
  ]);
  const factorName = (code: string, fallback: string) => { const f = factorRows.find((x) => x.code === code); return f ? localized(f, locale) : fallback; };

  // factor tree flattened in display order with depth
  const weights: { code: string; name: string; depth: number; weight: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    scenario.factors.filter((f: FactorDef) => f.parentCode === parent && f.active).sort((a, b) => a.sortOrder - b.sortOrder).forEach((f) => {
      if (parent !== null) weights.push({ code: f.code, name: factorName(f.code, f.name), depth, weight: f.weight });
      walk(f.code, depth + 1);
    });
  };
  walk(null, 0);
  const thresholds = scenario.gradeMethod === 'FIXED'
    ? scenario.gradeBoundaries
    : structure.rows.filter((r) => r.scoreMin !== null).map((r) => ({ grade: r.grade, minScore: r.scoreMin! }));

  const needle = q.trim();
  const found = needle ? await db.position.findMany({
    where: { active: true, OR: [{ pcode: { contains: needle, mode: 'insensitive' as const } }, { title: { contains: needle, mode: 'insensitive' as const } }, { titleDetail: { contains: needle, mode: 'insensitive' as const } }] }, take: 12, orderBy: { rowNo: 'asc' },
  }) : [];

  return (
    <>
      <PageHeader title={t('What-If Analysis')} subtitle={t('Simulate changes and see score, grade, salary and budget effects — nothing is saved')} />

      <Card title={t('1 · One position — change its answers')}>
        <form className="flex flex-wrap items-end gap-2">
          {s && <input type="hidden" name="s" value={s} />}
          <div><label className="label">{t('Find a position')}</label><input name="q" defaultValue={q} className="input w-72" placeholder={t('Pcode or title')} /></div>
          <button className="btn">{t('Search')}</button>
          <span className="pb-2 text-xs text-slate-500">{t('Open a position and use “Preview result” — it recalculates the whole population without saving.')}</span>
        </form>
        {needle && (
          <div className="mt-3 flex flex-wrap gap-2">
            {found.length === 0 ? <span className="text-sm text-slate-500">{t('No position found.')}</span>
              : found.map((p) => <Link key={p.id} href={`/evaluation/${p.id}`} className="btn btn-sm">{p.pcode} · {p.titleDetail || p.title}</Link>)}
          </div>
        )}
      </Card>

      <div className="mb-3 mt-6">
        <h2 className="text-sm font-semibold text-slate-800">{t('2 · The model — change rules for all positions')}</h2>
        <p className="text-sm text-slate-500">{t('Baseline: {name}. Choose which version’s rules to simulate, then optionally override values on top of it.', { name: baseline.name })}</p>
        <div className="mt-2 flex flex-wrap gap-1.5">
          {selectable.map((v) => (
            <Link key={v.id} href={`/what-if?s=${v.id}`} className={`flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-sm ${v.id === scenarioV.id ? 'border-brand-600 bg-brand-50 font-medium text-brand-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}>
              {v.name} <StatusBadge status={v.status} />
            </Link>
          ))}
        </div>
      </div>
      <div className="card mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
        <span><b>{t('Model comparison with assumptions.')}</b> {t('When a version scores an indicator that has no answers yet (e.g. leadership experience), compare it with the active model under explicit assumptions.')}</span>
        <Link href="/what-if/compare" className="btn">{t('Open model comparison')}</Link>
      </div>
      <ScenarioForm key={scenarioV.id} baselineId={baseline.id} scenarioId={scenarioV.id} weights={weights} thresholds={thresholds} fixed={scenario.gradeMethod === 'FIXED'}
        parameters={scenario.parameters.filter((p) => p.active).map((p) => ({ code: p.code, name: p.name, value: p.value, type: p.type }))}
        paramNames={Object.fromEntries(paramRows.map((p) => [p.code, localized(p, locale)]))} />
    </>
  );
}
