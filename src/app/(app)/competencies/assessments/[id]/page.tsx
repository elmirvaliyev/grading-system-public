import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { allowed, requireAccess } from '@/server/auth';
import { COMPETENCY_PARTICIPANTS, COMPETENCY_PUBLISH, COMPETENCY_REVIEW } from '@/platform/permissions';
import { hrAssessment, levelsOf, planProfileUpdate, proposeRater, scoreOf } from '@/core/competency-assessments';
import { getI18n } from '@/i18n/server';
import { ActionForm, ConfirmButton, EditDialog, Field, SubmitButton } from '@/components/action-form';
import { SearchSelect } from '@/components/search-select';
import { Card, Empty, Notice, PageHeader } from '@/components/ui';
import { BLOCK_TEXT, RATER_BLOCK_TEXT, WARNING_TEXT } from '@/lib/competency-texts';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { applyProfileUpdateAction, assignRaterAction, moveAssessmentAction } from '@/app/actions/competency-assessment';
import { AssessmentBadge } from '../../_parts';

export const dynamic = 'force-dynamic';

/**
 * One assessment for HR: the context it was created with, the rater and its history, the answers with their authors,
 * the score, the review steps and the status history. HR never edits the rater's answers or score here.
 */
export default async function HrAssessmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, scope } = await requireAccess('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const companyId = user.companyId ?? 1;
  const a = await hrAssessment(db, companyId, scope, Number(id) || 0).catch(() => null);
  if (!a) notFound();
  const [mayEdit, mayReview, mayPublish] = await Promise.all([allowed(COMPETENCY_PARTICIPANTS, 'EDIT', 'competency'), allowed(COMPETENCY_REVIEW, 'APPROVE', 'competency'), allowed(COMPETENCY_PUBLISH, 'APPROVE', 'competency')]);
  // a closed or archived period is frozen (docs/12 §7): in a closed one only a completed result can still be published
  const periodActive = a.period.status === 'ACTIVE';
  const open = periodActive && (a.status === 'DRAFT' || a.status === 'RETURNED');
  const mayPublishNow = mayPublish && (periodActive || a.period.status === 'CLOSED');
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);
  const levels = new Map(levelsOf(a).map((l) => [l.id, l]));
  const warnings = JSON.parse(a.warnings) as string[];
  const update = open && mayEdit ? await planProfileUpdate(db, a) : null;
  const proposal = !a.raterUserId ? await proposeRater(db, companyId, a.positionId, a.employeeId, a.referenceDate) : null;
  const answered = a.items.filter((i) => i.answers.length).length;
  const live = scoreOf(a);
  const profileNo = (await db.positionCompetencyProfile.findUniqueOrThrow({ where: { id: a.profileId } })).no;
  const scaleNo = (await db.competencyScaleVersion.findUniqueOrThrow({ where: { id: a.scaleVersionId }, include: { scale: true } }));
  const statusText: Record<string, string> = { DRAFT: 'Draft', SUBMITTED: 'Submitted', RETURNED: 'Returned for correction', COMPLETED: 'Review complete', PUBLISHED: 'Published', CANCELLED: 'Cancelled' };

  return (
    <>
      <PageHeader title={`${a.employeeNo} · ${a.employeeName}`} subtitle={<Link href={`/competencies/periods/${a.periodId}`} className="text-brand-600 hover:underline">← {a.period.name}</Link>}>
        <AssessmentBadge status={a.status} />
        {a.status === 'SUBMITTED' && periodActive && mayReview && <ConfirmButton action={moveAssessmentAction} hidden={{ assessmentId: a.id, move: 'complete' }} danger={false} className="btn btn-primary" confirmLabel={t('Complete the review')} message={t('Complete the HR review? The answers and the score stay as the rater submitted them.')}>{t('Complete the review')}</ConfirmButton>}
        {(a.status === 'SUBMITTED' || a.status === 'COMPLETED') && periodActive && mayReview && (
          <EditDialog action={moveAssessmentAction} hidden={{ assessmentId: a.id, move: 'return' }} title={t('Return for correction')} label={t('Return for correction')} submitLabel={t('Return')}>
            <Field label={t('Reason (shown to the rater)')}><textarea name="reason" required rows={3} className="input" /></Field>
          </EditDialog>
        )}
        {a.status === 'COMPLETED' && mayPublishNow && <ConfirmButton action={moveAssessmentAction} hidden={{ assessmentId: a.id, move: 'publish' }} danger={false} className="btn btn-primary" confirmLabel={t('Publish')} message={t('Publish the result? The employee can then see it; a published assessment does not change.')}>{t('Publish')}</ConfirmButton>}
        {open && mayEdit && (
          <EditDialog action={moveAssessmentAction} hidden={{ assessmentId: a.id, move: 'cancel' }} title={t('Cancel the assessment')} label={t('Cancel the assessment')} submitLabel={t('Cancel the assessment')}>
            <Field label={t('Reason')}><textarea name="reason" required rows={2} className="input" /></Field>
            <p className="text-xs text-slate-500">{t('The assessment stays in the history as cancelled; the employee can then be added again with the same assignment.')}</p>
          </EditDialog>
        )}
      </PageHeader>
      {!periodActive && <Notice tone="blue"><span data-period-frozen={a.period.status}>{a.period.status === 'CLOSED' ? t('The period is closed: this assessment no longer changes. A completed result can still be published; correcting a published or closed result is not available.') : t('The period is archived: this assessment no longer changes, publication included. Correcting a published or closed result is not available.')}</span></Notice>}
      {a.status === 'RETURNED' && a.returnReason && <Notice>{t('Returned for correction: {reason}', { reason: a.returnReason })}</Notice>}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={t('Context (fixed when the assessment was created)')} className="lg:col-span-2">
          <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2" data-assessment-context>
            <div><dt className="text-xs text-slate-500">{t('Assignment')}</dt><dd>{a.isPrimary ? t('Primary assignment') : <span className="text-amber-800">{t('Additional assignment')}</span>}</dd></div>
            <div><dt className="text-xs text-slate-500">{t('Reference date')}</dt><dd>{fmtDate(a.referenceDate)}</dd></div>
            <div><dt className="text-xs text-slate-500">{t('Position')}</dt><dd data-context-pcode={a.pcode}><span className="font-mono">{a.pcode}</span> · {a.positionTitle}</dd></div>
            <div><dt className="text-xs text-slate-500">{t('Structure')}</dt><dd>{a.structurePath || '—'}</dd></div>
            <div><dt className="text-xs text-slate-500">{t('Model')}</dt><dd>{a.period.modelVersion.model.code} v{a.period.modelVersion.no} · {a.weighted ? t('weighted') : t('equal weights')}</dd></div>
            <div><dt className="text-xs text-slate-500">{t('Profile and scale')}</dt><dd>{t('Profile v{n}', { n: profileNo })} · {scaleNo.scale.code} v{scaleNo.no}</dd></div>
          </dl>
          {(a.pcode !== a.position.pcode || a.positionTitle !== (a.position.titleDetail || a.position.title) || !a.position.active) && (
            <p className="mt-3 text-xs text-slate-500" data-context-changed>{t('Today the position is {pcode} · {title}{inactive}; the assessment keeps what it was created with.', { pcode: a.position.pcode, title: a.position.titleDetail || a.position.title, inactive: a.position.active ? '' : ` (${t('inactive')})` })}</p>
          )}
          {warnings.length > 0 && <div className="mt-3">{warnings.map((w) => <p key={w} className="text-xs text-amber-800">⚠ {t(WARNING_TEXT[w] ?? w)}</p>)}</div>}
        </Card>
        <Card title={t('Score')}>
          {a.finalScore ? (
            <div data-final-score={a.finalScore}>
              <div className="text-3xl font-semibold tabular-nums">{a.finalScore}</div>
              <p className="mt-1 text-xs text-slate-500">{t('Σ score × weight = {ws}; Σ weight = {w}. Shown rounded half up to 2 decimals.', { ws: a.weightedSum ?? '', w: a.weightSum ?? '' })}</p>
            </div>
          ) : <p className="text-sm text-slate-500">{t('Not submitted yet: {a} of {n} answered.', { a: answered, n: a.items.length })}{live.complete ? ` ${t('Score of the current answers: {s}', { s: live.finalScore })}` : ''}</p>}
          <p className="mt-2 text-xs text-slate-500">{t('Result groups are not defined yet.')}</p>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Card title={t('Rater')}>
          {a.rater ? <p className="text-sm" data-current-rater={a.rater.id}>{a.rater.name} <span className="text-xs text-slate-500">{a.rater.email}</span></p>
            : <p className="text-sm text-red-700" data-no-rater>{t('No rater. ')}{proposal && !proposal.ok ? t(RATER_BLOCK_TEXT[proposal.block], { detail: proposal.detail ?? '' }) : t('Choose one below.')}</p>}
          {open && mayEdit && (
            <ActionForm action={assignRaterAction} hidden={{ assessmentId: a.id }} className="mt-3 space-y-2" keepValues>
              <Field label={a.rater ? t('Another rater') : t('Rater')}><SearchSelect name="raterUserId" source="raters" url={`/api/competency/raters?exceptEmployee=${a.employeeId}`} required placeholder={t('Name, e-mail or employee number')} /></Field>
              <Field label={t('Reason')}><textarea name="reason" required rows={2} className="input" /></Field>
              {answered > 0 && (
                <fieldset className="text-sm" data-answers-fate>
                  <legend className="label">{t('The {n} answer(s) given so far', { n: answered })}</legend>
                  <label className="mr-4"><input type="radio" name="answers" value="KEEP" required /> {t('keep them (with their author)')}</label>
                  <label><input type="radio" name="answers" value="CLEAR" /> {t('clear them (kept in the history)')}</label>
                </fieldset>
              )}
              <SubmitButton className="btn btn-sm">{t('Assign the rater')}</SubmitButton>
            </ActionForm>
          )}
          {a.raters.length > 0 && (
            <table className="tbl mt-3" data-rater-history={a.raters.length}>
              <thead><tr><th>{t('Rater')}</th><th>{t('Basis')}</th><th>{t('From')}</th><th>{t('Until')}</th></tr></thead>
              <tbody>{a.raters.map((r) => (
                <tr key={r.id}><td className="text-xs">{r.userName}{r.reason && <div className="text-slate-500">{r.reason}</div>}</td>
                  <td className="text-xs">{r.basis === 'REPORTS_TO' ? t('reporting line') : t('chosen by HR')}</td>
                  <td className="whitespace-nowrap text-xs">{fmtDateTime(r.assignedAt)}<div className="text-slate-500">{r.assignedBy}</div></td>
                  <td className="whitespace-nowrap text-xs">{r.endedAt ? <>{fmtDateTime(r.endedAt)}{r.answersDecision && <div className="text-slate-500">{r.answersDecision === 'KEPT' ? t('answers kept') : t('answers cleared')}</div>}</> : '—'}</td></tr>
              ))}</tbody>
            </table>
          )}
        </Card>

        <Card title={t('Profile update')}>
          {!open ? <p className="text-sm text-slate-500">{periodActive ? t('A submitted assessment keeps its profile; a profile change needs a return for correction first.') : t('The period is closed or archived: the profile of this assessment no longer changes.')}</p>
            : !update || update.state === 'CURRENT' ? <p className="text-sm text-slate-500" data-profile-update="current">{t('The assessment uses the profile version in force on the reference date.')}</p>
            : update.state === 'NO_PROFILE' ? <p className="text-sm text-slate-500">{t('No profile version is in force on the reference date now; the assessment keeps its own.')}</p>
            : update.state === 'BLOCKED' ? <p className="text-sm text-red-700" data-profile-update="blocked">{t('Profile v{n} is in force on the reference date now, but it cannot be used: {reason}', { n: update.toNo, reason: t(BLOCK_TEXT[update.block]) })}</p>
            : (
              <div data-profile-update="update">
                <p className="mb-2 text-sm">{t('Profile v{n} is in force on the reference date now (the assessment uses v{m}). Nothing changes until you confirm.', { n: update.toNo, m: update.fromNo })}</p>
                {update.scaleChanged && <p className="mb-2 text-xs text-amber-800">{t('The new profile uses another scale version: answers do not move and end (kept in the history).')}</p>}
                <table className="tbl"><thead><tr><th>{t('Code')}</th><th>{t('Change')}</th><th>{t('Before')}</th><th>{t('After')}</th><th>{t('Answer')}</th></tr></thead>
                  <tbody>{update.rows.map((r) => <tr key={r.code} data-update-row={r.kind}><td className="font-mono text-xs">{r.code}</td><td className="text-xs">{t({ ADDED: 'added', REMOVED: 'removed', LEVEL: 'level changed', WEIGHT: 'weight changed', LEVEL_WEIGHT: 'level and weight changed', SAME: 'unchanged' }[r.kind])}</td><td className="text-xs">{r.before ?? '—'}</td><td className="text-xs">{r.after ?? '—'}</td><td className="text-xs">{r.answer === 'CARRIED' ? t('kept, same author') : r.answer === 'ENDED' ? t('ends') : '—'}</td></tr>)}</tbody>
                </table>
                <div className="mt-2"><ConfirmButton action={applyProfileUpdateAction} hidden={{ assessmentId: a.id, stamp: update.stamp }} danger={false} className="btn btn-sm btn-primary" confirmLabel={t('Apply')} message={t('Apply profile v{n} to this assessment with the differences shown?', { n: update.toNo })}>{t('Apply the profile update')}</ConfirmButton></div>
              </div>
            )}
        </Card>
      </div>

      <div className="mt-4">
        <Card title={t('Competencies and answers')} pad={false}>
          {a.items.length === 0 ? <Empty>{t('No competency.')}</Empty> : (
            <table className="tbl" data-assessment-items>
              <thead><tr><th>{t('Competency')}</th><th className="num">{t('Required')}</th>{a.weighted && <th className="num">{t('Weight')}</th>}<th>{t('Answer')}</th><th>{t('Author')}</th></tr></thead>
              <tbody>{a.items.map((i) => {
                const ans = i.answers[0], l = ans ? levels.get(ans.levelId) : null;
                return (
                  <tr key={i.id} data-assessment-item={i.code}>
                    <td><span className="font-mono text-xs">{i.code}</span> {name(i)}{(locale === 'en' ? i.descriptionEn : i.descriptionAz) && <div className="text-xs text-slate-500">{locale === 'en' ? i.descriptionEn : i.descriptionAz}</div>}</td>
                    <td className="num">{i.requiredScore} <span className="text-xs text-slate-500">{locale === 'az' ? i.requiredNameAz : i.requiredNameEn}</span></td>
                    {a.weighted && <td className="num">{i.weight}</td>}
                    <td data-answer={ans?.score ?? ''}>{ans ? <>{ans.score} <span className="text-xs text-slate-500">{l ? name(l) : ''}</span>{ans.comment && <div className="text-xs text-slate-600">{ans.comment}</div>}</> : <span className="text-slate-400">{t('no answer')}</span>}</td>
                    <td className="text-xs">{ans ? <>{ans.authorName}<div className="text-slate-500">{fmtDateTime(ans.updatedAt)}</div></> : '—'}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          )}
          {a.overallComment && <p className="border-t border-slate-100 px-4 py-3 text-sm"><span className="text-xs text-slate-500">{t('Overall comment')}:</span> {a.overallComment}</p>}
        </Card>
      </div>

      <div className="mt-4">
        <Card title={t('Status history')} pad={false}>
          <table className="tbl" data-status-history={a.events.length}>
            <thead><tr><th>{t('When')}</th><th>{t('Status')}</th><th>{t('By')}</th><th>{t('Reason')}</th></tr></thead>
            <tbody>{a.events.map((e) => <tr key={e.id}><td className="whitespace-nowrap text-xs">{fmtDateTime(e.at)}</td><td className="text-xs">{e.fromStatus ? `${t(statusText[e.fromStatus])} → ` : ''}{t(statusText[e.toStatus])}</td><td className="text-xs">{e.byName}</td><td className="text-xs">{e.reason ?? '—'}</td></tr>)}</tbody>
          </table>
        </Card>
      </div>
    </>
  );
}
