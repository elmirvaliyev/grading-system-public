'use client';

import type { BreakdownNode } from '@/engine/types';
import { useI18n } from '@/i18n/client';
import { fmtCoef, fmtPct, fmtScore } from '@/lib/format';

const SOURCE = { ANSWER: 'Selected', ATTRIBUTE: 'Position attribute', FORMULA: 'Rule' } as const;

export interface LabelMaps { factorNames?: Record<string, string>; optionLabels?: Record<string, Record<string, string>> }

function Rows({ node, depth, labels }: { node: BreakdownNode; depth: number; labels: LabelMaps }): React.ReactNode {
  const { t, tm } = useI18n();
  const pad = { paddingLeft: `${0.75 + depth * 1.25}rem` };
  // names come from the version's display labels by code; the stored breakdown keeps the canonical name
  const name = labels.factorNames?.[node.code] || node.name;
  if (node.kind === 'INDICATOR') {
    const value = node.value === null || node.value === undefined ? null : labels.optionLabels?.[node.code]?.[node.value] || node.value;
    return (
      <tr>
        <td style={pad}>
          <span className="text-slate-800">{name}</span>
          {node.matched === false && <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">{tm(node.note ?? '')}</span>}
        </td>
        <td className="text-slate-700">
          {node.source === 'FORMULA' ? <span className="text-slate-500">{t('calculated by rule')}</span> : (value ?? <span className="text-slate-400">—</span>)}
          <span className="ml-2 text-[11px] text-slate-400">{t(SOURCE[node.source ?? 'ANSWER'])}</span>
        </td>
        <td className="num">{fmtCoef(node.coefficient)}</td>
        <td className="num">{fmtPct(node.weight, 2)}</td>
        <td className="num text-slate-500">{fmtScore(node.maxPoints)}</td>
        <td className="num">{fmtScore(node.points)}</td>
        <td className="num text-slate-400" />
      </tr>
    );
  }
  return (
    <>
      <tr className={depth === 0 ? 'bg-brand-50' : depth === 1 ? 'bg-slate-100/80' : 'bg-slate-50'}>
        <td style={pad} className="font-semibold text-slate-900" colSpan={3}>{name}</td>
        <td className="num font-medium">{depth === 0 ? '' : fmtPct(node.weight, 2)}</td>
        <td className="num text-slate-500">{fmtScore(node.maxPoints)}</td>
        <td className="num font-semibold">{fmtScore(node.points)}</td>
        <td className="num font-medium">{fmtPct(node.pct)}</td>
      </tr>
      {node.children?.map((c) => <Rows key={c.code} node={c} depth={depth + 1} labels={labels} />)}
    </>
  );
}

/** "How was this calculated": every indicator's value, coefficient, weight and points, rolled up. */
export function BreakdownTable({ breakdown, labels = {} }: { breakdown: BreakdownNode; labels?: LabelMaps }) {
  const { t } = useI18n();
  return (
    <div className="overflow-x-auto">
      <table className="tbl">
        <thead>
          <tr>
            <th>{t('Factor / indicator')}</th><th>{t('Value')}</th><th className="num">{t('Coefficient')}</th><th className="num">{t('Weight in group')}</th>
            <th className="num">{t('Max points')}</th><th className="num">{t('Points')}</th><th className="num">{t('Achieved')}</th>
          </tr>
        </thead>
        <tbody><Rows node={breakdown} depth={0} labels={labels} /></tbody>
      </table>
      <p className="px-3 py-2 text-xs text-slate-500">{t('Indicator points = coefficient × weight × group points. A group’s points are the sum of its parts; “Achieved” is points ÷ max points.')}</p>
    </div>
  );
}
