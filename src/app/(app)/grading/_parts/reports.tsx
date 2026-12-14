// The grading reports of ONE period: the daily Reports page (the active period) and a period in the archive
// (its snapshot). Every export link carries the period, so a download never mixes periods.

import { getResultViews } from '@/server/views';
import { loadModel } from '@/server/model-repo';
import { labelMaps } from '@/server/display-labels';
import type { PeriodRef } from '@/server/periods';
import type { Scope } from '@/server/scope';
import { getI18n } from '@/i18n/server';
import { Card } from '@/components/ui';
import { fmtInt, fmtScore } from '@/lib/format';

export const EXPORTS: [string, string, string][] = [
  ['assessments', 'Assessments', 'Positions with every evaluation answer — also the import template'],
  ['grading', 'Grading results', 'Score, grade and salary range of every position, with group scores'],
  ['positions', 'Positions', 'Position master data, headcount, budget and market data'],
  ['structure', 'Grade & salary structure', 'Score thresholds and salary ranges of every grade'],
  ['budget', 'Budget analysis', 'Current payroll vs grading budget per structure'],
  ['breakdowns', 'Calculation breakdowns', 'Every indicator of every position: value, coefficient, weight, points'],
  ['matrix', 'Grade × category report', 'Positions per grade and position category'],
];

/** The Excel exports of the period; `types` limits the list (the archive leaves out today's position master data). */
export async function ExportList({ pv, types, className = '' }: { pv: PeriodRef; types?: string[]; className?: string }) {
  const { t } = await getI18n();
  return (
    <Card title={t('Excel export')} className={className} pad={false}>
      <table className="tbl" data-exports>
        <tbody>
          {EXPORTS.filter(([type]) => !types || types.includes(type)).map(([type, name, desc]) => (
            <tr key={type}>
              <td className="font-medium">{t(name)}</td><td className="text-xs text-slate-600">{t(desc)}</td>
              <td className="text-right"><a className="btn btn-sm" href={`/api/export?type=${type}&period=${pv.id}`}>{t('Download .xlsx')}</a></td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

export async function ReportTables({ pv, scope }: { pv: PeriodRef & { modelVersionId: number }; scope: Scope }) {
  const { t, locale } = await getI18n();
  const [views, model, labels] = await Promise.all([getResultViews(pv, scope), loadModel(pv.modelVersionId), labelMaps(pv.modelVersionId, locale)]);
  const split = model.parameters.find((p) => p.code === 'report_split_unit' && p.active)?.value ?? '';
  const catFactor = model.factors.find((f) => f.attributeKey === 'position_category');
  // categories in ascending coefficient order, plus any category used by positions but missing from the option list
  const cats = [...(catFactor?.options ?? [])].sort((a, b) => a.coefficient - b.coefficient).map((o) => o.label);
  for (const v of views) if (v.positionCategory && !cats.includes(v.positionCategory)) cats.unshift(v.positionCategory);
  const catLabel = (c: string) => (catFactor && labels.optionLabels[catFactor.code]?.[c]) || c;
  const famFactor = model.factors.find((f) => f.attributeKey === 'job_family');
  const famLabel = (c: string) => (famFactor && labels.optionLabels[famFactor.code]?.[c]) || c;
  const grades = [...new Set(views.map((v) => v.grade).filter((g): g is number => g !== null))].sort((a, b) => b - a);
  const sites: [string, (u: string) => boolean][] = split ? [[t('All except {unit}', { unit: split }), (u) => u !== split], [split, (u) => u === split]] : [[t('All structures'), () => true]];

  const families = [...new Set(views.map((v) => v.jobFamily))].map((f) => {
    const rows = views.filter((v) => v.jobFamily === f && v.total !== null);
    return { family: f || '—', positions: rows.length, headcount: rows.reduce((s, v) => s + v.headcount, 0), avg: rows.reduce((s, v) => s + v.total!, 0) / (rows.length || 1), min: Math.min(...rows.map((v) => v.grade ?? 0)), max: Math.max(...rows.map((v) => v.grade ?? 0)) };
  }).sort((a, b) => b.avg - a.avg);

  return (
    <>
      {sites.map(([name, test]) => (
        <Card key={name} title={t('Positions by grade and position category — {site}', { site: name })} className="mt-4" pad={false}>
          <table className="tbl">
            <thead><tr><th>{t('Grade')}</th>{cats.map((c) => <th key={c} className="num">{catLabel(c)}</th>)}<th className="num">{t('Total')}</th></tr></thead>
            <tbody>
              {grades.map((g) => {
                const inGrade = views.filter((v) => v.grade === g && test(v.unit1));
                if (!inGrade.length) return null;
                return (
                  <tr key={g}>
                    <td className="font-medium">{g}</td>
                    {cats.map((c) => { const n = inGrade.filter((v) => v.positionCategory === c).length; return <td key={c} className={`num ${n ? 'bg-brand-50 font-medium' : 'text-slate-300'}`}>{n || '·'}</td>; })}
                    <td className="num font-semibold">{inGrade.length}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      ))}

      <Card title={t('Job families — average score and grade span')} className="mt-4" pad={false}>
        <table className="tbl">
          <thead><tr><th>{t('Job family')}</th><th className="num">{t('Positions')}</th><th className="num">{t('Employees')}</th><th className="num">{t('Average score')}</th><th className="num">{t('Lowest grade')}</th><th className="num">{t('Highest grade')}</th></tr></thead>
          <tbody>{families.map((f) => (<tr key={f.family}><td>{famLabel(f.family)}</td><td className="num">{fmtInt(f.positions)}</td><td className="num">{fmtInt(f.headcount)}</td><td className="num">{fmtScore(f.avg)}</td><td className="num">{f.min}</td><td className="num">{f.max}</td></tr>))}</tbody>
        </table>
      </Card>
    </>
  );
}
