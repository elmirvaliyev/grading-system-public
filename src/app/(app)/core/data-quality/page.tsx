import Link from 'next/link';
import { allowed, requireAccess } from '@/server/auth';
import { levelsOfRoute, routeResource } from '@/platform/permissions';
import { consistencyReport, countByKind, PROBLEM_KINDS, RELATIONS } from '@/core/consistency';
import { getI18n } from '@/i18n/server';
import { qualityReport, type Severity } from '@/core/quality';
import { Badge, Card, PageHeader, Stat } from '@/components/ui';

export const dynamic = 'force-dynamic';

const TITLES: Record<string, [string, string]> = {
  'position-no-unit': ['Positions without an organisational unit', 'Every position must belong to a unit.'],
  'position-inactive-unit': ['Active positions in inactive units', 'Move the position or reactivate the unit.'],
  'position-over-headcount': ['Positions with more employees than approved', 'Current assignments exceed the approved headcount.'],
  'employee-no-assignment': ['Active employees without a current assignment', 'Place the employee on a position.'],
  'employee-multiple-primary': ['Employees with more than one current primary assignment', 'Only one primary assignment may be current.'],
  'employee-inactive-position': ['Employees on inactive positions', 'Reassign the employee or reactivate the position.'],
  'employee-no-status': ['Active employees without a status', 'Set the employee status.'],
  'employee-duplicate-email': ['Employees sharing an e-mail address', 'An e-mail address should identify one person.'],
  'unit-no-type': ['Units without a unit type', 'Every unit needs a type from the unit-type list.'],
  'position-vacant': ['Vacant positions', 'Active positions without a current assignment (information).'],
  'user-no-employee': ['Login accounts not linked to an employee', 'Link the account to an employee in Users & Roles (information).'],
};
const TONE: Record<Severity, 'red' | 'amber' | 'blue'> = { error: 'red', warning: 'amber', info: 'blue' };
const RELATION_TITLES: Record<string, string> = { structure: 'Structure chain of the position', unitType: 'Unit type of the unit', category: 'Job category of the position', family: 'Job family of the position' };
const KIND_TITLES: Record<string, string> = { EMPTY: 'Empty link', MISSING_REF: 'Missing reference', CROSS_COMPANY: 'Other company', MISMATCH: 'Value contradiction' };
const ROWS = 200;

/** Data quality of the core master data, within the user's scope. Read-only. */
export default async function DataQualityPage() {
  const { user, scope } = await requireAccess();
  const { t } = await getI18n();
  const issues = await qualityReport(user.companyId ?? 1, scope);
  const count = (s: Severity) => issues.filter((i) => i.severity === s).reduce((n, i) => n + i.count, 0);
  // text ↔ ID consistency (roadmap B0): same company and scope as the rest of the page; read-only
  const consistency = await consistencyReport(user.companyId ?? 1, scope);
  const matrix = countByKind(consistency);
  // a link is shown only where the user may open the page (the same rule the page applies)
  const canOpen = async (route: string) => { const lv = levelsOfRoute(route); const res = routeResource(route); return (!lv || lv.includes(user.role)) && (!res || (await allowed(res.resource, 'VIEW', res.parent))); };
  const [openPositions, openStructures] = await Promise.all([canOpen('/positions'), canOpen('/structures')]);
  const hrefOf = (i: (typeof consistency)[number]) => (i.record === 'position' ? (openPositions ? `/positions/${i.id}` : null) : openStructures ? '/structures' : null);
  return (
    <>
      <PageHeader title={t('Data quality')} subtitle={t('Checks of the core master data: employees, assignments, positions and units')} />
      <div className="mb-4 grid grid-cols-3 gap-3">
        <Stat label={t('Errors')} value={count('error')} />
        <Stat label={t('Warnings')} value={count('warning')} />
        <Stat label={t('Information')} value={count('info')} />
      </div>
      <div className="grid gap-3 lg:grid-cols-2" data-quality>
        {issues.map((i) => (
          <Card key={i.code} title={<span className="flex items-center gap-2"><Badge tone={i.count === 0 ? 'green' : TONE[i.severity]}>{i.count}</Badge>{t(TITLES[i.code]?.[0] ?? i.code)}</span>}>
            <p className="text-xs text-slate-500">{t(TITLES[i.code]?.[1] ?? '')}</p>
            {i.examples.length > 0 && (
              <ul className="mt-2 space-y-0.5 text-sm">
                {i.examples.map((x, n) => <li key={n}><Link className="text-blue-700 hover:underline" href={x.href}>{x.label}</Link></li>)}
                {i.count > i.examples.length && <li className="text-xs text-slate-500">{t('… and {n} more', { n: i.count - i.examples.length })}</li>}
              </ul>
            )}
          </Card>
        ))}
      </div>

      <Card title={<span className="flex items-center gap-2"><Badge tone={consistency.length ? 'amber' : 'green'}>{consistency.length}</Badge>{t('Text and ID consistency')}</span>} className="mt-4" pad={false}>
        <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">{t('Grading reads the texts; the IDs are their master-data references. Both must agree before the IDs become the source. Nothing is corrected automatically. Display names (AZ/EN) are not compared.')}</p>
        <div className="overflow-x-auto">
          <table className="tbl" data-consistency-summary>
            <thead><tr><th>{t('Relation')}</th>{PROBLEM_KINDS.map((k) => <th key={k} className="num">{t(KIND_TITLES[k])}</th>)}</tr></thead>
            <tbody>
              {RELATIONS.map((r) => (
                <tr key={r}><td>{t(RELATION_TITLES[r])}</td>{PROBLEM_KINDS.map((k) => <td key={k} className={`num ${matrix[r][k] ? 'font-semibold text-amber-700' : 'text-slate-400'}`}>{matrix[r][k]}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
        {consistency.length > 0 && (
          <div className="overflow-x-auto border-t border-slate-100">
            <table className="tbl" data-consistency-issues>
              <thead><tr><th>{t('Problem')}</th><th>{t('Code')}</th><th>{t('Name')}</th><th>{t('Grading text')}</th><th>{t('ID reference')}</th><th>{t('Explanation')}</th><th /></tr></thead>
              <tbody>
                {consistency.slice(0, ROWS).map((i) => {
                  const href = hrefOf(i);
                  return (
                    <tr key={`${i.relation}-${i.record}-${i.id}`}>
                      <td className="text-xs"><div>{t(RELATION_TITLES[i.relation])}</div><Badge tone={i.kind === 'MISMATCH' ? 'amber' : 'red'}>{t(KIND_TITLES[i.kind])}</Badge></td>
                      <td className="whitespace-nowrap font-mono text-xs">{i.code}</td>
                      <td className="text-xs">{i.name}</td>
                      <td className="max-w-xs break-words text-xs">{i.textValue}</td>
                      <td className="max-w-xs break-words text-xs">{i.idValue}</td>
                      <td className="text-xs text-slate-600">{t(i.reason)}</td>
                      <td className="text-right">{href && <Link className="btn btn-sm" href={href}>{t('Open')}</Link>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {consistency.length > ROWS && <p className="px-4 py-2 text-xs text-slate-500">{t('Showing the first {n} of {total}.', { n: ROWS, total: consistency.length })}</p>}
          </div>
        )}
      </Card>
    </>
  );
}
