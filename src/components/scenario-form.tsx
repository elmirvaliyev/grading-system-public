'use client';

import { useState, useTransition } from 'react';
import { simulateModelAction, type ScenarioData } from '@/app/actions/whatif';
import type { ActionResult } from '@/app/actions/helpers';
import { useI18n } from '@/i18n/client';
import { BarChart } from './charts';
import { fmtCoef, fmtInt, fmtMoney, fmtMoney0, fmtScore, fmtSignedPct } from '@/lib/format';

export interface ScenarioProps {
  baselineId: number;
  scenarioId: number;
  parameters: { code: string; name: string; value: string; type: string }[];
  paramNames?: Record<string, string>;
  weights: { code: string; name: string; depth: number; weight: number }[];
  thresholds: { grade: number; minScore: number }[];
  fixed: boolean;
}

/**
 * Model-level what-if. Submits through a plain handler (not a form action) so the entered
 * overrides stay in the fields after each run.
 */
export function ScenarioForm(props: ScenarioProps) {
  const { t, tm } = useI18n();
  const [state, setState] = useState<ActionResult<ScenarioData>>({});
  const [pending, start] = useTransition();
  const [fixed, setFixed] = useState(props.fixed);
  const d = state.data;
  const delta = d ? d.budgetAfter.mid - d.budgetBefore.mid : 0;

  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); start(async () => setState(await simulateModelAction({}, fd))); }}>
        <input type="hidden" name="baselineId" value={props.baselineId} />
        <input type="hidden" name="scenarioId" value={props.scenarioId} />
        <div className="grid gap-4 lg:grid-cols-3">
          <fieldset className="card p-4">
            <legend className="px-1 text-sm font-semibold">{t('Parameters')}</legend>
            <p className="mb-3 text-xs text-slate-500">{t('Leave a field empty to keep the scenario version’s value.')}</p>
            <div className="space-y-2">
              {props.parameters.filter((p) => p.type !== 'text').map((p) => (
                <div key={p.code} className="grid grid-cols-[1fr_7rem] items-center gap-2">
                  <label htmlFor={`param_${p.code}`} className="text-sm text-slate-700">{props.paramNames?.[p.code] || p.name}</label>
                  <input id={`param_${p.code}`} name={`param_${p.code}`} placeholder={p.value} className="input num" inputMode="decimal" />
                </div>
              ))}
            </div>
          </fieldset>

          <fieldset className="card p-4">
            <legend className="px-1 text-sm font-semibold">{t('Factor weights')}</legend>
            <p className="mb-3 text-xs text-slate-500">{t('Share of the parent group, e.g. 0.35 or 35%.')}</p>
            <div className="max-h-80 space-y-1 overflow-y-auto pr-1">
              {props.weights.map((w) => (
                <div key={w.code} className="grid grid-cols-[1fr_6rem] items-center gap-2">
                  <label htmlFor={`weight_${w.code}`} className={`truncate text-sm ${w.depth === 1 ? 'font-medium text-slate-900' : 'text-slate-600'}`} style={{ paddingLeft: `${(w.depth - 1) * 0.75}rem` }} title={w.name}>{w.name}</label>
                  <input id={`weight_${w.code}`} name={`weight_${w.code}`} placeholder={fmtCoef(w.weight)} className="input num py-1" inputMode="decimal" />
                </div>
              ))}
            </div>
          </fieldset>

          <fieldset className="card p-4">
            <legend className="px-1 text-sm font-semibold">{t('Grade boundaries')}</legend>
            <label className="mb-3 flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={fixed} onChange={(e) => setFixed(e.target.checked)} />
              <span>{t('Use fixed minimum scores instead of the formula')}<span className="block text-xs text-slate-500">{t('Pre-filled with the current thresholds — change any of them.')}</span></span>
            </label>
            <input type="hidden" name="fixedBoundaries" value={fixed ? '1' : '0'} />
            {fixed && (
              <div className="grid max-h-72 grid-cols-2 gap-x-4 gap-y-1 overflow-y-auto pr-1">
                {[...props.thresholds].sort((a, b) => b.grade - a.grade).map((th) => (
                  <div key={th.grade} className="grid grid-cols-[3.5rem_1fr] items-center gap-1">
                    <label htmlFor={`minScore_${th.grade}`} className="text-xs text-slate-600">{t('Grade {g}', { g: th.grade })}</label>
                    <input type="hidden" name="grade" value={th.grade} />
                    <input id={`minScore_${th.grade}`} name={`minScore_${th.grade}`} defaultValue={th.minScore /* exact: rounding a threshold could itself move a position */} className="input num py-1" inputMode="decimal" />
                  </div>
                ))}
              </div>
            )}
          </fieldset>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <button className="btn btn-primary" disabled={pending}>{pending ? t('Simulating…') : t('Run simulation')}</button>
          <button type="reset" className="btn" onClick={() => { setState({}); setFixed(props.fixed); }}>{t('Reset overrides')}</button>
          <span className="text-xs text-slate-500">{t('Nothing is saved; production data is not touched.')}</span>
        </div>
      </form>

      {state.error && <p role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{tm(state.error)}</p>}

      {d && (
        <div className="mt-5 space-y-4">
          <div className="card border-2 border-dashed border-brand-500 p-4">
            <div className="text-sm font-semibold">{t(d.overrides.length ? 'Result: “{a}” with overrides compared with “{b}”' : 'Result: “{a}” compared with “{b}”', { a: d.scenarioName, b: d.baselineName })}</div>
            {d.overrides.length > 0 && <ul className="mt-1 list-disc pl-5 text-xs text-slate-600">{d.overrides.slice(0, 12).map((o) => <li key={o}>{tm(o)}</li>)}{d.overrides.length > 12 && <li>{t('… and {n} more', { n: d.overrides.length - 12 })}</li>}</ul>}
            <div className="mt-3 grid grid-cols-2 gap-4 text-sm lg:grid-cols-5">
              <div><div className="text-xs text-slate-500">{t('Positions changing grade')}</div><div className="text-2xl font-semibold tabular-nums">{fmtInt(d.changed)}<span className="ml-1 text-sm font-normal text-slate-500">{t('of {n}', { n: fmtInt(d.positions) })}</span></div></div>
              <div><div className="text-xs text-slate-500">{t('Moving up / down')}</div><div className="text-2xl font-semibold tabular-nums">{d.up} <span className="text-sm font-normal text-slate-500">{t('up')}</span> · {d.down} <span className="text-sm font-normal text-slate-500">{t('down')}</span></div></div>
              <div><div className="text-xs text-slate-500">{t('Highest score')}</div><div className="text-lg font-semibold tabular-nums">{fmtScore(d.maxScoreBefore)} → {fmtScore(d.maxScoreAfter)}</div></div>
              <div><div className="text-xs text-slate-500">{t('Budget at midpoint')}</div><div className="text-lg font-semibold tabular-nums">{fmtMoney0(d.budgetBefore.mid)} → {fmtMoney0(d.budgetAfter.mid)}</div></div>
              <div><div className="text-xs text-slate-500">{t('Budget impact')}</div><div className="text-lg font-semibold tabular-nums">{delta > 0 ? '+' : ''}{fmtMoney0(delta)} <span className="text-sm font-normal text-slate-500">({fmtSignedPct(d.budgetBefore.mid ? delta / d.budgetBefore.mid : null)})</span></div></div>
            </div>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <div className="card p-4">
              <h3 className="mb-2 text-sm font-semibold">{t('Positions by grade — baseline vs scenario')}</h3>
              <BarChart xTitle={t('Grade')} series={[t('Baseline'), t('Scenario')]} data={d.distribution.map((x) => ({ label: String(x.grade), values: [x.before, x.after] }))} />
            </div>
            <div className="card overflow-x-auto">
              <h3 className="px-4 pt-4 text-sm font-semibold">{t('Thresholds and midpoints')}</h3>
              <div className="max-h-80 overflow-y-auto">
                <table className="tbl mt-2">
                  <thead><tr><th>{t('Grade')}</th><th className="num">{t('Score from (baseline)')}</th><th className="num">{t('Score from (scenario)')}</th><th className="num">{t('Mid salary (baseline)')}</th><th className="num">{t('Mid salary (scenario)')}</th></tr></thead>
                  <tbody>{[...d.thresholds].sort((a, b) => b.grade - a.grade).map((th) => (
                    <tr key={th.grade}><td>{th.grade}</td><td className="num">{fmtScore(th.before)}</td><td className={`num ${th.before !== th.after ? 'font-semibold' : ''}`}>{fmtScore(th.after)}</td><td className="num">{fmtMoney(th.salaryMidBefore)}</td><td className={`num ${th.salaryMidBefore !== th.salaryMidAfter ? 'font-semibold' : ''}`}>{fmtMoney(th.salaryMidAfter)}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </div>
          </div>

          <div className="card overflow-x-auto">
            <h3 className="px-4 pt-4 text-sm font-semibold">{t('Positions whose grade changes ({n})', { n: d.rows.length })}</h3>
            {d.rows.length === 0 ? <p className="p-4 text-sm text-slate-500">{t('No position changes grade under this scenario.')}</p> : (
              <table className="tbl mt-2">
                <thead><tr><th>{t('Pcode')}</th><th>{t('Position')}</th><th>{t('Structure')}</th><th className="num">{t('Score')}</th><th className="num">{t('Grade')}</th><th className="num">{t('Mid salary')}</th><th className="num">{t('Employees')}</th></tr></thead>
                <tbody>{d.rows.map((r) => (
                  <tr key={r.pcode}>
                    <td className="font-mono text-xs">{r.pcode}</td><td>{r.title}</td><td className="text-xs text-slate-600">{r.unit}</td>
                    <td className="num">{fmtScore(r.scoreBefore)}{r.scoreAfter !== r.scoreBefore && <> → {fmtScore(r.scoreAfter)}</>}</td>
                    <td className="num font-semibold">{r.gradeBefore ?? '—'} → {r.gradeAfter ?? '—'}</td>
                    <td className="num">{fmtMoney(r.midBefore)} → {fmtMoney(r.midAfter)}</td>
                    <td className="num">{r.headcount}</td>
                  </tr>
                ))}</tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </>
  );
}
