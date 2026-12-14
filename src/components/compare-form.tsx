'use client';

import { useMemo, useState, useTransition } from 'react';
import { compareModelsAction, type CompareData, type ScenarioResult } from '@/app/actions/compare';
import type { ActionResult } from '@/app/actions/helpers';
import { useI18n } from '@/i18n/client';
import { BarChart } from './charts';
import { fmtCoef, fmtInt, fmtMoney0, fmtScore, fmtSignedPct } from '@/lib/format';

export interface CompareProps {
  baselineId: number;
  scenarioId: number;
  baselineName: string;
  scenarioName: string;
  indicator: { code: string; name: string; maxPoints: number; options: { label: string; display: string; coefficient: number }[] };
  categories: { name: string; positions: number; management: boolean }[];
  positions: { pcode: string; title: string; category: string; unit: string }[];
}

const MODES: [string, string, string][] = [
  ['zero', 'All positions = 0', 'Nobody has a value. This is what the data supports today.'],
  ['management', 'Only management positions receive values', 'One value for all management positions; choose what the others get.'],
  ['ladder', 'Scenario-based assumptions', 'Runs every level of the model’s scale for management positions and compares them side by side.'],
  ['custom', 'Custom value by position', 'Set the value position by position.'],
  ['import', 'Import values from Excel', 'Upload a file with Pcode and value; download the template first.'],
];

const signed = (n: number, f: (x: number) => string) => `${n > 0 ? '+' : ''}${f(n)}`;
const fmtMove = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(2)}`;

function Tile({ label, value, hint }: { label: string; value: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="rounded-md border border-slate-200 bg-white px-3 py-2">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">{value}</div>
      {hint && <div className="text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

function Dashboard({ s, d, display }: { s: ScenarioResult; d: CompareData; display: (label: string) => string }) {
  const { t } = useI18n();
  const st = s.stats, i = s.indicator;
  return (
    <div className="space-y-4">
      <div className="card p-4">
        <h3 className="text-sm font-semibold">{d.baselineName} <span className="font-normal text-slate-500">{t('vs')}</span> {d.scenarioName} <span className="font-normal text-slate-500">· {s.label}</span></h3>
        <p className="mb-3 text-xs text-slate-500">{s.detail}</p>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-6">
          <Tile label={t('Total positions')} value={fmtInt(st.total)} />
          <Tile label={t('Grade increase')} value={fmtInt(st.up)} hint={t('largest +{n} grades', { n: st.maxUp })} />
          <Tile label={t('Grade decrease')} value={fmtInt(st.down)} hint={t('largest {n} grades', { n: st.maxDown })} />
          <Tile label={t('Unchanged')} value={fmtInt(st.unchanged)} />
          <Tile label={t('Average grade movement')} value={fmtMove(st.avgMove)} hint={t('grades per position')} />
          <Tile label={t('Maximum grade movement')} value={`+${st.maxUp} / ${st.maxDown}`} hint={t('up / down')} />
          <Tile label={t('Highest score')} value={`${fmtScore(st.maxScoreBefore)} → ${fmtScore(st.maxScoreAfter)}`} />
          <Tile label={t('Average score')} value={`${fmtScore(st.avgScoreBefore)} → ${fmtScore(st.avgScoreAfter)}`} />
          <Tile label={t('Monthly midpoint payroll')} value={fmtMoney0(st.monthlyAfter)} hint={t('current model {n}', { n: fmtMoney0(st.monthlyBefore) })} />
          <Tile label={t('Annual midpoint payroll')} value={fmtMoney0(st.annualAfter)} hint={t('current model {n}', { n: fmtMoney0(st.annualBefore) })} />
          <Tile label={t('Budget difference')} value={signed(st.diff, fmtMoney0)} hint={t('per month · {n} per year', { n: signed(st.diff * 12, fmtMoney0) })} />
          <Tile label={t('Budget difference %')} value={fmtSignedPct(st.diffPct)} />
        </div>
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <div className="card p-4">
          <h3 className="mb-2 text-sm font-semibold">{t('Grade distribution — positions per grade')}</h3>
          <BarChart xTitle={t('Grade')} series={[d.baselineName, d.scenarioName]} data={st.distribution.map((x) => ({ label: String(x.grade), values: [x.before, x.after] }))} />
          <details className="mt-2 text-xs text-slate-600">
            <summary className="cursor-pointer">{t('Show as table')}</summary>
            <table className="tbl mt-1"><thead><tr><th>{t('Grade')}</th><th className="num">{t('Before')}</th><th className="num">{t('After')}</th><th className="num">{t('Change')}</th></tr></thead>
              <tbody>{[...st.distribution].reverse().map((x) => <tr key={x.grade}><td>{x.grade}</td><td className="num">{x.before}</td><td className="num">{x.after}</td><td className="num">{signed(x.after - x.before, String)}</td></tr>)}</tbody></table>
          </details>
        </div>

        <div className="card p-4">
          <h3 className="text-sm font-semibold">{t('Impact of {name} alone', { name: d.indicatorName })}</h3>
          <p className="mb-3 text-xs text-slate-500">{t('This scenario compared with the same model where the indicator is 0 for everyone — so the differences below come only from this indicator (worth up to {n} points).', { n: fmtCoef(d.indicatorMaxPoints) })}</p>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-3">
            <Tile label={t('Positions given a value')} value={fmtInt(s.assigned)} hint={t('{n} score above 0', { n: fmtInt(s.scoring) })} />
            <Tile label={t('Points added')} value={`+${fmtScore(i.maxPointsAdded)}`} hint={t('max per position · average +{n}', { n: fmtScore(i.avgPointsAdded) })} />
            <Tile label={t('Highest score')} value={`${fmtScore(i.maxScoreZero)} → ${fmtScore(i.maxScoreAfter)}`} hint={t('moves every grade threshold')} />
            <Tile label={t('Positions changing grade')} value={fmtInt(i.gradeChanged)} hint={t('{u} up · {d} down', { u: i.up, d: i.down })} />
            <Tile label={t('…of which without a value')} value={fmtInt(i.indirect)} hint={t('regraded only because thresholds moved')} />
            <Tile label={t('Midpoint payroll effect')} value={signed(i.monthlyDelta, fmtMoney0)} hint={t('per month · {n} per year', { n: signed(i.annualDelta, fmtMoney0) })} />
          </div>
        </div>
      </div>

      {s.movers.length > 0 && (
        <details className="card">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">{t('Positions affected by the indicator ({n})', { n: s.movers.length })}</summary>
          <div className="max-h-96 overflow-auto">
            <table className="tbl">
              <thead><tr><th>{t('Pcode')}</th><th>{t('Position')}</th><th>{t('Category')}</th><th>{t('Assumed value')}</th><th className="num">{t('Points added')}</th><th className="num">{t('Grade, current model')}</th><th className="num">{t('Grade, indicator = 0')}</th><th className="num">{t('Grade, this scenario')}</th></tr></thead>
              <tbody>{s.movers.map((m) => (
                <tr key={m.pcode}><td className="font-mono text-xs">{m.pcode}</td><td>{m.title}</td><td className="text-xs">{m.category}</td><td className="text-xs">{m.value ? display(m.value) : '—'}</td>
                  <td className="num">{m.points ? `+${fmtScore(m.points)}` : '—'}</td><td className="num">{m.gradeBaseline ?? '—'}</td><td className="num">{m.gradeZero ?? '—'}</td>
                  <td className={`num ${m.gradeAfter !== m.gradeZero ? 'font-semibold' : ''}`}>{m.gradeAfter ?? '—'}</td></tr>
              ))}</tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

export function CompareForm(p: CompareProps) {
  const { t, tm } = useI18n();
  const [state, setState] = useState<ActionResult<CompareData>>({});
  const [pending, start] = useTransition();
  const [mode, setMode] = useState('ladder');
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState('');
  const [mgmtOnly, setMgmtOnly] = useState(true);
  const [management, setManagement] = useState<Set<string>>(() => new Set(p.categories.filter((c) => c.management).map((c) => c.name)));
  const [shown, setShown] = useState(0);
  const d = state.data;
  const options = p.indicator.options;
  const display = (label: string) => options.find((o) => o.label === label)?.display ?? label;
  // scenario labels from the server read "Management = <canonical label>"
  const scenarioLabel = (s: string) => {
    const m = /^Management = (.+)$/.exec(s);
    return m ? t('Management = {value}', { value: display(m[1]) }) : tm(s);
  };
  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return p.positions.filter((x) => (!mgmtOnly || management.has(x.category)) && (!q || `${x.pcode} ${x.title} ${x.unit}`.toLowerCase().includes(q)));
  }, [p.positions, filter, mgmtOnly, management]);
  const toggle = (name: string) => { const next = new Set(management); if (next.has(name)) next.delete(name); else next.add(name); setManagement(next); };
  const select = (name: string, value?: string, onChange?: (v: string) => void, blank = t('no value (scores 0)')) => (
    <select name={name} value={value} onChange={onChange && ((e) => onChange(e.target.value))} className="input">
      <option value="">{blank}</option>
      {options.map((o) => <option key={o.label} value={o.label}>{t('{label} — coefficient {c} = {p} pts', { label: o.display, c: fmtCoef(o.coefficient), p: fmtCoef(o.coefficient * p.indicator.maxPoints) })}</option>)}
    </select>
  );
  const localizedData = d && { ...d, scenarios: d.scenarios.map((s) => ({ ...s, label: scenarioLabel(s.label), detail: tm(s.detail) })) };

  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); const fd = new FormData(e.currentTarget); start(async () => { setState(await compareModelsAction({}, fd)); setShown(0); }); }}>
        <input type="hidden" name="baselineId" value={p.baselineId} />
        <input type="hidden" name="scenarioId" value={p.scenarioId} />
        <input type="hidden" name="indicator" value={p.indicator.code} />
        <input type="hidden" name="mode" value={mode} />
        <input type="hidden" name="custom" value={JSON.stringify(custom)} />
        {[...management].map((m) => <input key={m} type="hidden" name="mgmtCategory" value={m} />)}

        <div className="grid gap-4 lg:grid-cols-[20rem_1fr]">
          <fieldset className="card p-4">
            <legend className="px-1 text-sm font-semibold">{t('Assumption for missing answers')}</legend>
            <div className="space-y-2">
              {MODES.map(([key, label, hint]) => (
                <label key={key} className={`flex cursor-pointer gap-2 rounded-md border p-2 text-sm ${mode === key ? 'border-brand-600 bg-brand-50' : 'border-slate-200'}`}>
                  <input type="radio" className="mt-0.5" checked={mode === key} onChange={() => setMode(key)} />
                  <span><span className="font-medium">{t(label)}</span><span className="block text-xs text-slate-500">{t(hint)}</span></span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="card p-4">
            {(mode === 'management' || mode === 'ladder') && (
              <>
                <div className="mb-1 text-sm font-semibold">{t('Which position categories count as management?')}</div>
                <div className="mb-4 flex flex-wrap gap-2">
                  {p.categories.map((c) => (
                    <label key={c.name} className={`flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-sm ${management.has(c.name) ? 'border-brand-600 bg-brand-50' : 'border-slate-200'}`}>
                      <input type="checkbox" checked={management.has(c.name)} onChange={() => toggle(c.name)} />{c.name} <span className="text-xs text-slate-400">{c.positions}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
            {mode === 'zero' && <p className="text-sm text-slate-600">{t('Every position scores 0 on {name}. Because no position can earn its {n} points, all scores in the {model} are capped lower than the model intends.', { name: p.indicator.name, n: fmtCoef(p.indicator.maxPoints), model: p.scenarioName })}</p>}
            {mode === 'management' && (
              <div className="grid max-w-2xl gap-3 md:grid-cols-2">
                <div><label className="label">{t('Value for management positions')}</label>{select('mgmtValue', undefined, undefined, t('choose…'))}</div>
                <div><label className="label">{t('Value for all other positions')}</label>{select('otherValue')}</div>
              </div>
            )}
            {mode === 'ladder' && (
              <>
                <p className="mb-2 text-sm text-slate-600">{t('One scenario per level of the model’s own scale, applied to the selected management positions (other positions get no value):')}</p>
                <table className="tbl max-w-xl">
                  <thead><tr><th>{t('Scenario — management has')}</th><th className="num">{t('Coefficient')}</th><th className="num">{t('Points')}</th></tr></thead>
                  <tbody>{[...options].sort((a, b) => a.coefficient - b.coefficient).map((o) => <tr key={o.label}><td>{o.display}</td><td className="num">{fmtCoef(o.coefficient)}</td><td className="num">{fmtCoef(o.coefficient * p.indicator.maxPoints)}</td></tr>)}</tbody>
                </table>
              </>
            )}
            {mode === 'custom' && (
              <>
                <div className="mb-2 flex flex-wrap items-center gap-3">
                  <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('Filter by Pcode, title, structure')} className="input w-72" />
                  <label className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={mgmtOnly} onChange={(e) => setMgmtOnly(e.target.checked)} /> {t('Management categories only')}</label>
                  <span className="text-xs text-slate-500">{t('{n} positions have a value · {m} shown', { n: Object.values(custom).filter(Boolean).length, m: visible.length })}</span>
                  <select className="input w-64" value="" onChange={(e) => { if (!e.target.value) return; const v = e.target.value === '__clear' ? '' : e.target.value; setCustom({ ...custom, ...Object.fromEntries(visible.map((x) => [x.pcode, v])) }); }}>
                    <option value="">{t('Set all shown to…')}</option>{options.map((o) => <option key={o.label} value={o.label}>{o.display}</option>)}<option value="__clear">{t('no value')}</option>
                  </select>
                </div>
                <div className="max-h-80 overflow-y-auto rounded border border-slate-200">
                  <table className="tbl">
                    <thead><tr><th>{t('Pcode')}</th><th>{t('Position')}</th><th>{t('Category')}</th><th>{t('Value')}</th></tr></thead>
                    <tbody>{visible.map((x) => (
                      <tr key={x.pcode}><td className="font-mono text-xs">{x.pcode}</td><td>{x.title}<div className="text-xs text-slate-500">{x.unit}</div></td><td className="text-xs">{x.category}</td>
                        <td className="w-72">{select(`c_${x.pcode}`, custom[x.pcode] ?? '', (v) => setCustom({ ...custom, [x.pcode]: v }))}</td></tr>
                    ))}</tbody>
                  </table>
                </div>
              </>
            )}
            {mode === 'import' && (
              <div className="max-w-xl space-y-3 text-sm text-slate-600">
                <p>1. <a className="text-brand-700 underline" href={`/api/export?type=answers-template&v=${p.scenarioId}&indicator=${p.indicator.code}`}>{t('Download the template')}</a> — {t('one row per position, with a dropdown of the model’s options in the last column.')}</p>
                <p>2. {t('Fill in the values and upload the file. Rows left empty score 0. The file is only read for this simulation; nothing is stored.')}</p>
                <input type="file" name="file" accept=".xlsx" className="block w-full text-sm" />
              </div>
            )}
          </div>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <button className="btn btn-primary" disabled={pending}>{pending ? t('Simulating…') : t('Run comparison')}</button>
          <span className="text-xs text-slate-500">{t('Nothing is saved. Production assessments and both model versions stay as they are.')}</span>
        </div>
      </form>

      {state.error && <p role="alert" className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{tm(state.error)}</p>}

      {localizedData && (
        <div className="mt-5 space-y-4">
          <div role="note" className="rounded-md border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <b>{t('Hypothetical results.')}</b> {t('No position has real {name} data. Everything below rests on the assumption you selected and must not be used for pay or grading decisions until real values are entered and the model is approved and activated.', { name: localizedData.indicatorName })}
          </div>
          {localizedData.notes.map((n) => <p key={n} className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">{tm(n)}</p>)}

          {localizedData.scenarios.length > 1 && (
            <div className="card overflow-x-auto">
              <h3 className="px-4 pt-4 text-sm font-semibold">{t('Scenarios side by side — each compared with {name}', { name: localizedData.baselineName })}</h3>
              <table className="tbl mt-2">
                <thead><tr><th>{t('Scenario')}</th><th className="num">{t('Up')}</th><th className="num">{t('Down')}</th><th className="num">{t('Unchanged')}</th><th className="num">{t('Avg. move')}</th><th className="num">{t('Highest score')}</th><th className="num">{t('Avg. score')}</th><th className="num">{t('Monthly midpoint payroll')}</th><th className="num">{t('Difference')}</th><th className="num">%</th><th className="num">{t('Regraded by indicator')}</th><th /></tr></thead>
                <tbody>{localizedData.scenarios.map((s, k) => (
                  <tr key={s.label} className={k === shown ? 'bg-brand-50' : ''}>
                    <td className="font-medium">{s.label}</td><td className="num">{s.stats.up}</td><td className="num">{s.stats.down}</td><td className="num">{s.stats.unchanged}</td>
                    <td className="num">{fmtMove(s.stats.avgMove)}</td><td className="num">{fmtScore(s.stats.maxScoreAfter)}</td><td className="num">{fmtScore(s.stats.avgScoreAfter)}</td>
                    <td className="num">{fmtMoney0(s.stats.monthlyAfter)}</td><td className="num">{signed(s.stats.diff, fmtMoney0)}</td><td className="num">{fmtSignedPct(s.stats.diffPct)}</td>
                    <td className="num">{s.indicator.gradeChanged}</td>
                    <td className="text-right"><button type="button" className="btn btn-sm" onClick={() => setShown(k)}>{k === shown ? t('Shown below') : t('View')}</button></td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <Dashboard s={localizedData.scenarios[Math.min(shown, localizedData.scenarios.length - 1)]} d={localizedData} display={display} />
        </div>
      )}
    </>
  );
}
