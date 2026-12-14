import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireAccess } from '@/server/auth';
import { archivedAssessment, archivedPeriod } from '@/core/competency-archive';
import { getI18n } from '@/i18n/server';
import { Card, Notice, PageHeader } from '@/components/ui';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { AssessmentBadge, SnapshotNote } from '../../../_parts';

export const dynamic = 'force-dynamic';

/** One result of a closed or archived period (G3.2), read only: everything as recorded in the snapshot. */
export default async function ArchivedResultPage({ params }: { params: Promise<{ id: string; assessmentId: string }> }) {
  const { id, assessmentId } = await params;
  const { user, scope } = await requireAccess('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const companyId = user.companyId ?? 1;
  const p = await archivedPeriod(db, companyId, Number(id) || 0);
  if (!p) notFound();
  const a = await archivedAssessment(db, companyId, scope, p.id, Number(assessmentId) || 0);
  if (!a) notFound();
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);
  const level = new Map(a.levels.map((l) => [l.id, l]));
  const scale = p.summary.scales.find((x) => x.versionId === a.scaleVersionId);
  const statusText: Record<string, string> = { DRAFT: 'Draft', SUBMITTED: 'Submitted', RETURNED: 'Returned for correction', COMPLETED: 'Review complete', PUBLISHED: 'Published', CANCELLED: 'Cancelled' };

  return (
    <>
      <PageHeader title={`${a.employeeNo} · ${a.employeeName}`} subtitle={<Link href={`/competencies/archive/${p.id}`} className="text-brand-600 hover:underline">← {p.name}</Link>}>
        <AssessmentBadge status={a.status} />
      </PageHeader>
      <Notice tone="blue"><span data-no-correction>{t('Read only: correcting or reopening a published or closed result is not available.')}</span></Notice>
      <SnapshotNote />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={t('Context (as recorded)')} className="lg:col-span-2">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2" data-archive-result-context>
            <div><dt className="text-xs text-slate-500">{t('Assignment')}</dt><dd>{a.isPrimary ? t('Primary assignment') : <span className="text-amber-800">{t('Additional assignment')}</span>}</dd></div>
            <div><dt className="text-xs text-slate-500">{t('Reference date')}</dt><dd>{fmtDate(a.referenceDate)}</dd></div>
            <div><dt className="text-xs text-slate-500">{t('Position (as recorded)')}</dt><dd data-recorded-pcode={a.pcode}><span className="font-mono">{a.pcode}</span> · <span data-recorded-title>{a.positionTitle}</span></dd></div>
            <div><dt className="text-xs text-slate-500">{t('Structure (as recorded)')}</dt><dd>{a.structurePath || '—'}</dd></div>
            <div><dt className="text-xs text-slate-500">{t('Model (as at closing)')}</dt><dd>{p.summary.model.code} v{p.summary.model.versionNo} · {name(p.summary.model)} · {a.weighted ? t('weighted') : t('equal weights')}</dd></div>
            <div><dt className="text-xs text-slate-500">{t('Profile and scale')}</dt><dd>{t('Profile v{n}', { n: a.profile.no })} · {scale ? `${scale.code} v${scale.versionNo} · ${name(scale)}` : `#${a.scaleVersionId}`}</dd></div>
          </dl>
        </Card>
        <Card title={t('Score')}>
          {a.finalScore ? (
            <div data-final-score={a.finalScore}>
              <div className="text-3xl font-semibold tabular-nums">{a.finalScore}</div>
              <div className="text-xs text-slate-500">{t('Exact: {sum} / {weights}', { sum: a.weightedSum ?? '—', weights: a.weightSum ?? '—' })}</div>
            </div>
          ) : <p className="text-sm text-slate-500">{t('No final score.')}</p>}
          {a.overallComment && <p className="mt-2 text-sm" data-overall-comment>{a.overallComment}</p>}
        </Card>
      </div>

      <div className="mt-4"><Card title={t('Competencies (as recorded)')} pad={false}>
        <table className="tbl" data-archive-items={a.items.length}>
          <thead><tr><th>{t('Competency')}</th><th>{t('Required level')}</th><th className="num">{t('Weight')}</th><th>{t('Answer')}</th><th>{t('Author')}</th></tr></thead>
          <tbody>
            {a.items.map((i) => {
              const ans = i.answers[0];
              const l = ans ? level.get(ans.levelId) : null;
              return (
                <tr key={i.id} data-archive-item={i.code}>
                  <td><span className="font-mono text-xs">{i.code}</span> · {name(i)}</td>
                  <td className="text-xs">{i.requiredScore} · {locale === 'az' ? i.requiredNameAz : i.requiredNameEn}</td>
                  <td className="num">{i.weight}</td>
                  <td className="text-xs" data-answer={ans?.score ?? ''}>{ans ? `${ans.score} · ${l ? name(l) : ''}` : '—'}{ans?.comment && <div className="text-slate-500">{ans.comment}</div>}</td>
                  <td className="text-xs">{ans?.authorName ?? '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card></div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title={t('Raters')}>
          <ul className="space-y-1 text-sm" data-archive-raters>
            {a.raters.map((r) => <li key={r.id}>{r.userName} · {r.basis === 'REPORTS_TO' ? t('proposed from the reports-to link') : t('chosen by HR')}{r.reason ? ` — ${r.reason}` : ''} <span className="text-xs text-slate-500">{fmtDateTime(r.assignedAt)}{r.endedAt ? ` → ${fmtDateTime(r.endedAt)}` : ''}</span></li>)}
            {a.raters.length === 0 && <li className="text-slate-500">—</li>}
          </ul>
        </Card>
        <Card title={t('Status history')}>
          <ul className="space-y-1 text-sm" data-archive-events>
            {a.events.map((e) => <li key={e.id}>{e.fromStatus ? `${t(statusText[e.fromStatus] ?? e.fromStatus)} → ` : ''}{t(statusText[e.toStatus] ?? e.toStatus)} · {e.byName} <span className="text-xs text-slate-500">{fmtDateTime(e.at)}</span>{e.reason ? <div className="text-xs text-slate-500">{e.reason}</div> : null}</li>)}
          </ul>
        </Card>
      </div>
    </>
  );
}
