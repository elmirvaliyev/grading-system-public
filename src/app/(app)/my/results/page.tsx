import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { levelsOf } from '@/core/competency-assessments';
import { getI18n } from '@/i18n/server';
import { Card, Empty, PageHeader } from '@/components/ui';
import { fmtDate } from '@/lib/format';

export const dynamic = 'force-dynamic';

/**
 * The employee's own competency results (G2.4): a narrow self-view rule, not access to HR results — only the
 * assessments of the employee linked to the signed-in account, and only once HR has published them.
 */
export default async function MyResultsPage() {
  const user = await requireUser();
  const { t, locale } = await getI18n();
  const account = await db.user.findUnique({ where: { id: user.id }, select: { employeeId: true } });
  const rows = account?.employeeId ? await db.competencyAssessment.findMany({
    where: { companyId: user.companyId ?? 1, employeeId: account.employeeId, status: 'PUBLISHED' }, orderBy: { publishedAt: 'desc' }, take: 50,
    include: { period: { select: { name: true } }, items: { where: { supersededAt: null }, orderBy: { sortOrder: 'asc' }, include: { answers: { where: { current: true } } } } },
  }) : [];
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);
  return (
    <>
      <PageHeader title={t('My results')} subtitle={t('Your competency assessments, once HR has published them.')} />
      {!account?.employeeId ? <Card><Empty>{t('Your account is not linked to an employee record, so there are no results to show.')}</Empty></Card>
        : rows.length === 0 ? <Card><Empty>{t('No published result yet.')}</Empty></Card>
        : <div className="space-y-4" data-my-results={rows.length}>{rows.map((a) => {
          const levels = levelsOf(a);
          return (
            <Card key={a.id} title={<span>{a.period.name} · <span className="font-mono text-xs">{a.pcode}</span> {a.positionTitle}</span>} pad={false}>
              <p className="px-4 pt-3 text-sm">{t('Final score')}: <span className="text-lg font-semibold tabular-nums" data-my-score={a.finalScore}>{a.finalScore}</span> <span className="text-xs text-slate-500">· {t('published {date}', { date: a.publishedAt ? fmtDate(a.publishedAt) : '' })}</span></p>
              <table className="tbl mt-2">
                <thead><tr><th>{t('Competency')}</th><th className="num">{t('Required')}</th><th>{t('Assessed')}</th></tr></thead>
                <tbody>{a.items.map((i) => { const ans = i.answers[0], l = levels.find((x) => x.id === ans?.levelId); return (
                  <tr key={i.id}><td>{name(i)}</td><td className="num">{i.requiredScore}</td><td>{ans ? <>{ans.score} <span className="text-xs text-slate-500">{l ? name(l) : ''}</span>{ans.comment && <div className="text-xs text-slate-600">{ans.comment}</div>}</> : '—'}</td></tr>
                ); })}</tbody>
              </table>
              {a.overallComment && <p className="border-t border-slate-100 px-4 py-3 text-sm">{a.overallComment}</p>}
            </Card>
          );
        })}</div>}
    </>
  );
}
