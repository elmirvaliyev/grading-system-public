import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { levelsOf, raterAssessment } from '@/core/competency-assessments';
import { getI18n } from '@/i18n/server';
import { Card, Notice, PageHeader } from '@/components/ui';
import { AnswerForm, type FormItem } from '@/components/competency-assessment';
import { fmtDate } from '@/lib/format';
import { AssessmentBadge } from '../../../competencies/_parts';

export const dynamic = 'force-dynamic';

/** The rater's form (G2.3): open assessments are filled and submitted; afterwards the rater sees what was submitted. */
export default async function MyAssessmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();
  const { t, locale } = await getI18n();
  // an assessment assigned to someone else does not exist for this user
  const a = await raterAssessment(db, user.companyId ?? 1, user.id, Number(id) || 0).catch(() => null);
  // a closed or archived period is no daily task any more (G3)
  if (!a || a.period.status !== 'ACTIVE') notFound();
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);
  const desc = (x: { descriptionAz: string | null; descriptionEn: string | null }) => (locale === 'en' ? x.descriptionEn ?? x.descriptionAz : x.descriptionAz ?? x.descriptionEn);
  const levels = levelsOf(a);
  const open = a.status === 'DRAFT' || a.status === 'RETURNED';
  const items: FormItem[] = a.items.map((i) => ({
    id: i.id, code: i.code, name: name(i), description: desc(i), required: i.requiredScore, requiredName: locale === 'az' ? i.requiredNameAz : i.requiredNameEn, weight: i.weight,
    answer: i.answers[0] ? { levelId: i.answers[0].levelId, comment: i.answers[0].comment, author: i.answers[0].authorName, mine: i.answers[0].authorUserId === user.id } : null,
  }));
  return (
    <>
      <PageHeader title={`${a.employeeNo} · ${a.employeeName}`} subtitle={<Link href="/my/assessments" className="text-brand-600 hover:underline">← {t('My assessments')}</Link>}>
        <AssessmentBadge status={a.status} />
      </PageHeader>
      <Card>
        <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-3" data-rater-context>
          <div><dt className="text-xs text-slate-500">{t('Position')}</dt><dd><span className="font-mono">{a.pcode}</span> · {a.positionTitle}{!a.isPrimary && <span className="ml-1 text-xs text-amber-800">({t('additional assignment')})</span>}</dd></div>
          <div><dt className="text-xs text-slate-500">{t('Structure')}</dt><dd>{a.structurePath || '—'}</dd></div>
          <div><dt className="text-xs text-slate-500">{t('Period')}</dt><dd>{a.period.name} · {t('reference date {date}', { date: fmtDate(a.referenceDate) })}</dd></div>
        </dl>
      </Card>
      <div className="mt-4">
        {a.status === 'RETURNED' && a.returnReason && <Notice>{t('HR returned the assessment for correction: {reason}', { reason: a.returnReason })}</Notice>}
        {open ? (
          <AnswerForm assessmentId={a.id} items={items} levels={levels.map((l) => ({ id: l.id, score: l.score, name: name(l), description: desc(l) }))} overallComment={a.overallComment} weighted={a.weighted} commentRequired={a.period.modelVersion.commentRequired} />
        ) : (
          <Card title={t('Submitted answers')} pad={false}>
            <p className="px-4 pt-3 text-xs text-slate-500">{t('The assessment was submitted: it changes only if HR returns it for correction.')}</p>
            <table className="tbl" data-submitted-answers>
              <thead><tr><th>{t('Competency')}</th><th className="num">{t('Required')}</th><th>{t('Answer')}</th></tr></thead>
              <tbody>{a.items.map((i) => { const ans = i.answers[0], l = levels.find((x) => x.id === ans?.levelId); return (
                <tr key={i.id}><td><span className="font-mono text-xs">{i.code}</span> {name(i)}</td><td className="num">{i.requiredScore}</td><td>{ans ? <>{ans.score} <span className="text-xs text-slate-500">{l ? name(l) : ''}</span>{ans.comment && <div className="text-xs text-slate-600">{ans.comment}</div>}</> : '—'}</td></tr>
              ); })}</tbody>
            </table>
            {a.finalScore && <p className="border-t border-slate-100 px-4 py-3 text-sm">{t('Final score')}: <span className="font-semibold tabular-nums" data-final-score={a.finalScore}>{a.finalScore}</span></p>}
          </Card>
        )}
      </div>
    </>
  );
}
