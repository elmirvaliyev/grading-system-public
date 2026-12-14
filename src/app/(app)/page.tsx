import Link from 'next/link';
import { requireAccess } from '@/server/auth';
import { positionWhere, type Scope } from '@/server/scope';
import { getBudget, getContext, getGradeStructure, periodOf } from '@/server/views';
import { dashboardData } from '@/server/dashboard';
import { db } from '@/server/db';
import { PeriodTag } from './grading/_parts/period-state';
import { getI18n } from '@/i18n/server';
import { BarChart, HBarChart, RangeChart } from '@/components/charts';
import { Badge, Card, GradeBadge, Notice, PageHeader, Stat } from '@/components/ui';
import { fmtDate, fmtDateTime, fmtInt, fmtMoney0, fmtScore, fmtSignedPct } from '@/lib/format';

const LINK_TITLES: Record<string, [string, string]> = {
  '/structures': ['Organisational Structure', 'Units and their positions'],
  '/positions': ['Positions', 'PCODE, headcount, structure'],
  '/core/employees': ['Employees', 'People and their assignments'],
  '/structures/versions': ['Structure versions', 'Drafts, activation, archive'],
  '/grading/periods': ['Evaluation periods', 'Open, close and archive periods'],
  '/import': ['Data import', 'Excel files with a check before saving'],
};

/**
 * The dashboard: an overview of the HR platform within the user's rights and scope (src/server/dashboard.ts).
 * Grading is one section of it: its figures need an ACTIVE evaluation period; without one only that section
 * says so — a closed period's results are never shown here as current ones.
 */
export default async function Dashboard({ searchParams }: { searchParams: Promise<{ denied?: string }> }) {
  const { denied } = await searchParams;
  const { user, scope } = await requireAccess();
  const { t } = await getI18n();
  const d = await dashboardData(user, scope);
  const n = (v: number | null) => (v === null ? '—' : fmtInt(v));
  const core = d.employees !== null || d.positions !== null || d.units !== null;
  const links = Object.entries(d.links).filter(([, ok]) => ok);

  return (
    <>
      <PageHeader title={t('Dashboard')} subtitle={t('Overview of the HR platform within your access')} />
      {denied && <Notice tone="red">{t('Your role does not have access to that page.')}</Notice>}

      {core && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" data-dashboard-core>
          {d.employees !== null && <Stat label={t('Active employees')} value={<span data-dash="employees">{n(d.employees)}</span>} hint={d.employees === 0 ? t('No employees entered yet') : scope ? t('with a current assignment in your units') : t('active records')} />}
          {d.positions !== null && <Stat label={t('Active positions')} value={<span data-dash="positions">{n(d.positions)}</span>} hint={t('position records')} />}
          {d.headcount !== null && <Stat label={t('Total headcount')} value={<span data-dash="headcount">{n(d.headcount)}</span>} hint={t('sum of the headcount of active positions')} />}
          {d.vacancies !== null && <Stat label={t('Vacancies')} value={<span data-dash="vacancies">{n(d.vacancies)}</span>} hint={t('headcount minus current primary assignments, per position')} />}
          {d.units !== null && <Stat label={t('Active units')} value={<span data-dash="units">{n(d.units)}</span>} hint={t('organisational units')} />}
        </div>
      )}

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        {d.version !== null || d.seeVersions ? (
          <Card title={t('Structure')} action={d.links['/structures'] ? <Link href="/structures" className="text-xs text-brand-600 hover:underline">{t('Open')} →</Link> : undefined}>
            <dl className="space-y-2 text-sm" data-dash-structure>
              <div><dt className="text-xs text-slate-500">{t('Current structure version')}</dt>
                <dd className="font-medium text-slate-900" data-dash="version">{d.version ? d.version.name : '—'}
                  {d.version && <span className="ml-1 text-xs font-normal text-slate-500">· {t('in force from: {date}', { date: d.version.effectiveFrom ? fmtDate(d.version.effectiveFrom) : t('unknown') })}</span>}</dd></div>
              {d.seeVersions && (
                <div><dt className="text-xs text-slate-500">{t('Open structure draft')}</dt>
                  <dd data-dash="draft">{d.draft ? (
                    <span className="flex flex-wrap items-center gap-2">
                      <Link href={`/structures/versions/${d.draft.id}`} className="font-medium text-brand-700 hover:underline">{d.draft.name}</Link>
                      <Badge tone={d.draft.effectiveFrom ? 'slate' : 'amber'}>{t('effective date: {date}', { date: d.draft.effectiveFrom ? fmtDate(d.draft.effectiveFrom) : t('not set') })}</Badge>
                      <Link href={`/structures/versions/${d.draft.id}/activate`} className="text-xs text-brand-600 hover:underline" data-dash-readiness>{t('Readiness: open the activation check')} →</Link>
                    </span>
                  ) : <span className="text-slate-500">{t('none')}</span>}</dd></div>
              )}
            </dl>
          </Card>
        ) : null}

        {d.quality !== null && (
          <Card title={t('Data quality')} action={<Link href="/core/data-quality" className="text-xs text-brand-600 hover:underline">{t('Open')} →</Link>}>
            <div className="text-2xl font-semibold tabular-nums text-slate-900" data-dash="quality">{fmtInt(d.quality.problems)}</div>
            <p className="mt-1 text-xs text-slate-500">{d.quality.problems === 0 ? t('No errors or warnings in your data.') : t('errors and warnings ({n} errors); information items are not counted', { n: fmtInt(d.quality.errors) })}</p>
          </Card>
        )}

        {links.length > 0 && (
          <Card title={t('Quick links')}>
            <ul className="grid gap-1 text-sm" data-dash-links>
              {links.map(([href]) => (
                <li key={href}><Link href={href} className="block rounded px-1.5 py-1 hover:bg-slate-50">
                  <span className="block font-medium text-brand-700">{t(LINK_TITLES[href][0])}</span><span className="block text-xs text-slate-500">{t(LINK_TITLES[href][1])}</span>
                </Link></li>
              ))}
            </ul>
          </Card>
        )}
      </div>

      {d.grading && <GradingSection period={d.grading.period} frozen={d.grading.frozenPeriods} canManage={d.links['/grading/periods']} scope={scope} />}
    </>
  );
}

/** The grading section: figures of the ACTIVE period only; otherwise a neutral empty state in this section. */
async function GradingSection({ period, frozen, canManage, scope }: { period: NonNullable<Awaited<ReturnType<typeof dashboardData>>['grading']>['period']; frozen: number; canManage: boolean; scope: Scope }) {
  const { t } = await getI18n();
  const title = t('Grading');
  if (!period) {
    return (
      <section className="mt-4" data-dash-grading="none">
        <Card title={title}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm font-medium text-slate-800"><span data-no-active-period="none">{t('There is no active evaluation period.')}</span></p>
              <p className="mt-0.5 text-xs text-slate-500">{frozen ? t('{n} closed or archived period(s) are in the archive; their results are not shown here.', { n: frozen }) : t('No period has been closed yet.')}</p>
            </div>
            <div className="flex gap-2">
              {canManage && <Link href="/grading/periods" className="btn btn-primary">{t('Create a period')}</Link>}
              <Link href="/grading/archive" className="btn">{t('Period archive')}</Link>
            </div>
          </div>
        </Card>
      </section>
    );
  }
  const ctx = await getContext();
  const pv = periodOf(ctx);
  if (!pv || !ctx.version) return null;
  const totalPositions = await db.position.count({ where: { active: true, ...positionWhere(scope) } });
  const [{ rows: grades, views }, budget] = await Promise.all([getGradeStructure(pv, scope), getBudget(pv, scope)]);
  const scored = views.filter((v) => v.total !== null);
  const withWarnings = views.filter((v) => v.warnings.length);
  const pending = Math.max(0, totalPositions - views.length);
  const avg = scored.length ? scored.reduce((s, v) => s + v.total!, 0) / scored.length : null;
  const recent = [...views].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()).slice(0, 8);
  // the highest score shown is the highest within the user's own scope
  const maxScore = scored.length ? Math.max(...scored.map((v) => v.total!)) : null;
  const tot = budget.total;
  const cur = ctx.currency ? `, ${ctx.currency}` : '';
  return (
    <section className="mt-6" data-dash-grading="active">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-slate-900">{title}</h2>
        <PeriodTag period={period} />
        <span className="text-xs text-slate-500">{t('Model: {name}', { name: ctx.version.name })}</span>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
        <Stat label={t('Evaluated')} value={fmtInt(views.length)} hint={pending ? t('{n} pending', { n: pending }) : t('all positions')} />
        <Stat label={t('Needs review')} value={fmtInt(withWarnings.length)} hint={<Link className="text-brand-600 hover:underline" href="/evaluation?filter=review">{t('answers outside option lists')}</Link>} />
        <Stat label={t('Average score')} value={fmtScore(avg)} hint={t('highest {n}', { n: fmtScore(maxScore) })} />
        <Stat label={t('Headcount in the budget')} value={fmtInt(tot.headcount)} hint={t('headcount of evaluated positions')} />
        <Stat label={`${t('Current payroll')}${cur}`} value={fmtMoney0(tot.current)} hint={t('per month, all positions')} />
        <Stat label={t('Budget at grade midpoint')} value={fmtMoney0(tot.mid)} hint={t('{pct} vs current', { pct: fmtSignedPct(tot.growthMid) })} />
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card title={t('Positions by grade')}>
          <BarChart xTitle={t('Grade')} series={[t('Positions')]} data={grades.map((g) => ({ label: String(g.grade), values: [g.positions] }))} />
        </Card>
        <Card title={`${t('Salary range by grade')}${cur}`}>
          <RangeChart data={grades.filter((g) => g.salaryMin !== null).map((g) => ({ label: String(g.grade), min: g.salaryMin!, mid: g.salaryMid!, max: g.salaryMax! }))} />
        </Card>
        <Card title={t('Budget impact by structure — current payroll vs grade midpoint')} action={<Link href="/budget" className="text-xs text-brand-600 hover:underline">{t('Budget analysis')} →</Link>}>
          <HBarChart series={[t('Current payroll'), t('Grade midpoint')]} data={[...budget.rows].sort((a, b) => b.mid - a.mid).map((r) => ({ label: r.unit, values: [r.current, r.mid] }))} />
        </Card>
        <Card title={t('Recently modified assessments')} pad={false} action={<Link href="/grading" className="text-xs text-brand-600 hover:underline">{t('All results')} →</Link>}>
          <table className="tbl">
            <thead><tr><th>{t('Position')}</th><th className="num">{t('Score')}</th><th>{t('Grade')}</th><th>{t('Updated')}</th></tr></thead>
            <tbody>
              {recent.map((r) => (
                <tr key={r.assessmentId}>
                  <td><Link href={`/grading/${r.assessmentId}`} className="font-medium text-brand-700 hover:underline">{r.title}</Link><div className="text-xs text-slate-500">{r.pcode} · {r.unit1}</div></td>
                  <td className="num">{fmtScore(r.total)}</td>
                  <td><GradeBadge grade={r.grade} /></td>
                  <td className="whitespace-nowrap text-xs text-slate-500">{fmtDateTime(r.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </section>
  );
}
