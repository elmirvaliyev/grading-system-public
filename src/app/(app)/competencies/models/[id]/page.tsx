import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { allowed, requireUser } from '@/server/auth';
import { COMPETENCY_MODELS } from '@/platform/permissions';
import { RATER_KINDS, RATERS_AVAILABLE, ratersOf, versionEditable } from '@/core/competency-periods';
import { getI18n } from '@/i18n/server';
import { ActionButton, ActionForm, ConfirmButton, EditDialog, Field, SubmitButton } from '@/components/action-form';
import { ActiveBadge } from '@/components/manage';
import { Badge, Card, PageHeader } from '@/components/ui';
import { fmtDateTime } from '@/lib/format';
import { activateModelVersionAction, newModelVersionAction, saveModelRulesAction, updateModelAction } from '@/app/actions/competency-assessment';
import { VersionBadge } from '../../_parts';

export const dynamic = 'force-dynamic';

const RATER_TEXT: Record<string, string> = { MANAGER: 'Manager', SELF: 'The employee (self-assessment)', HR: 'HR', ASSIGNED: 'Assigned raters' };

/** One assessment model with its versions and their rules. */
export default async function ModelPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const m = await db.competencyModel.findFirst({ where: { id: Number(id) || 0, companyId: user.companyId ?? 1 }, include: { versions: { orderBy: { no: 'desc' }, include: { periods: { select: { id: true, name: true, status: true } } } } } });
  if (!m) notFound();
  const [mayCreate, mayEdit, mayApprove] = await Promise.all([allowed(COMPETENCY_MODELS, 'CREATE', 'competency'), allowed(COMPETENCY_MODELS, 'EDIT', 'competency'), allowed(COMPETENCY_MODELS, 'APPROVE', 'competency')]);
  const hasDraft = m.versions.some((v) => v.status === 'DRAFT');
  return (
    <>
      <PageHeader title={`${locale === 'az' ? m.nameAz : m.nameEn} (${m.code})`} subtitle={<Link href="/competencies/models" className="text-brand-600 hover:underline">← {t('Assessment models')}</Link>}>
        <ActiveBadge active={m.active} />
        {mayEdit && (
          <EditDialog action={updateModelAction} hidden={{ id: m.id }} title={t('Edit — {name}', { name: m.code })} label={t('Edit')} className="btn" keepValues>
            <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={m.nameAz} required className="input" /></Field>
            <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={m.nameEn} required className="input" /></Field>
            <Field label={t('Description (AZ)')}><textarea name="descriptionAz" defaultValue={m.descriptionAz ?? ''} rows={2} className="input" /></Field>
            <Field label={t('Description (EN)')}><textarea name="descriptionEn" defaultValue={m.descriptionEn ?? ''} rows={2} className="input" /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={m.active} /> {t('Active')}</label>
          </EditDialog>
        )}
        {mayCreate && !hasDraft && <ActionButton action={newModelVersionAction} hidden={{ modelId: m.id }} className="btn">{t('New version')}</ActionButton>}
      </PageHeader>
      <div className="space-y-4">
        {m.versions.map((v) => {
          const editable = mayEdit && versionEditable(v);
          const raters = ratersOf(v);
          return (
            <Card key={v.id} title={<span className="flex flex-wrap items-center gap-2" data-model-version={v.no}>{t('Version {n}', { n: v.no })} <VersionBadge status={v.status} />
              {v.lockedAt && <Badge>{t('used by a period since {date} — locked', { date: fmtDateTime(v.lockedAt) })}</Badge>}</span>}
              action={v.status === 'DRAFT' && mayApprove ? <ConfirmButton action={activateModelVersionAction} hidden={{ versionId: v.id, modelId: m.id }} danger={false} className="btn btn-sm btn-primary" confirmLabel={t('Activate')}
                message={t('Activate version {n}? New periods can use it; periods that use an earlier version keep it.', { n: v.no })}>{t('Activate')}</ConfirmButton> : undefined}>
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <h3 className="mb-1 text-xs font-semibold uppercase text-slate-500">{t('Raters')}</h3>
                  <ul className="space-y-1 text-sm" data-model-raters>
                    {RATER_KINDS.map((k) => (
                      <li key={k} className="flex items-center gap-2">
                        <input type="checkbox" checked={raters.includes(k)} disabled readOnly aria-label={t(RATER_TEXT[k])} />
                        <span className={RATERS_AVAILABLE.includes(k) ? '' : 'text-slate-400'}>{t(RATER_TEXT[k])}</span>
                        {!RATERS_AVAILABLE.includes(k) && <Badge>{t('not available yet')}</Badge>}
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs text-slate-500">{t('The first working flow is the manager assessment; the other raters come with later stages and are not offered yet.')}</p>
                </div>
                <div>
                  <h3 className="mb-1 text-xs font-semibold uppercase text-slate-500">{t('Rules')}</h3>
                  {editable ? (
                    <ActionForm action={saveModelRulesAction} hidden={{ versionId: v.id, modelId: m.id }} className="space-y-2" keepValues>
                      <label className="flex items-start gap-2 text-sm"><input type="checkbox" name="weighted" defaultChecked={v.weighted} className="mt-1" data-model-weighted /> <span>{t('Weighted competencies')}<span className="block text-xs text-slate-500">{t('On: SUM(score × weight) / SUM(weight) with the weights of the position profile. Off: every competency weighs the same.')}</span></span></label>
                      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked disabled className="mt-1" /> <span>{t('Every competency answered before submitting')}<span className="block text-xs text-slate-500">{t('Fixed in this first version: an unanswered competency is never counted as 0.')}</span></span></label>
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="commentRequired" defaultChecked={v.commentRequired} /> {t('Overall comment required')}</label>
                      <SubmitButton className="btn btn-sm">{t('Save')}</SubmitButton>
                    </ActionForm>
                  ) : (
                    <ul className="space-y-1 text-sm" data-model-rules>
                      <li>{v.weighted ? t('Weighted: SUM(score × weight) / SUM(weight)') : t('Equal weights')}</li>
                      <li>{t('Every competency answered before submitting')}</li>
                      <li>{v.commentRequired ? t('Overall comment required') : t('Overall comment optional')}</li>
                    </ul>
                  )}
                  <p className="mt-2 text-xs text-slate-500">{t('The final score is shown with 2 decimals (rounded half up); the exact sums are kept. Result groups and their limits are not defined yet.')}</p>
                </div>
              </div>
              {v.periods.length > 0 && <p className="mt-3 text-xs text-slate-500">{t('Used by:')} {v.periods.map((p) => <Link key={p.id} href={`/competencies/periods/${p.id}`} className="mr-2 text-brand-700 hover:underline">{p.name}</Link>)}</p>}
            </Card>
          );
        })}
      </div>
    </>
  );
}
