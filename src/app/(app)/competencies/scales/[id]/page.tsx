import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { allowed, requireUser } from '@/server/auth';
import { COMPETENCY_SCALES } from '@/platform/permissions';
import { levelsEditable } from '@/core/competencies';
import { getI18n } from '@/i18n/server';
import { ActionButton, ConfirmButton, EditDialog, Field } from '@/components/action-form';
import { ActiveBadge, DeleteButton } from '@/components/manage';
import { Badge, Card, Empty, Notice, PageHeader } from '@/components/ui';
import { fmtDateTime } from '@/lib/format';
import { activateScaleVersionAction, deleteLevelAction, discardScaleVersionAction, newScaleVersionAction, saveLevelAction, updateScaleAction } from '@/app/actions/competencies';
import { VersionBadge } from '../../_parts';

export const dynamic = 'force-dynamic';

/** One rating scale with its versions. Levels are edited in place only while no profile uses the version. */
export default async function ScalePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const s = await db.competencyScale.findFirst({ where: { id: Number(id) || 0, companyId: user.companyId ?? 1 }, include: { versions: { include: { levels: true, _count: { select: { items: true } } }, orderBy: { no: 'desc' } } } });
  if (!s) notFound();
  const [mayCreate, mayEdit, mayApprove] = await Promise.all([allowed(COMPETENCY_SCALES, 'CREATE', 'competency'), allowed(COMPETENCY_SCALES, 'EDIT', 'competency'), allowed(COMPETENCY_SCALES, 'APPROVE', 'competency')]);
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);
  const hasDraft = s.versions.some((v) => v.status === 'DRAFT');
  const levelFields = (l?: { score: string; nameAz: string; nameEn: string; descriptionAz: string | null; descriptionEn: string | null }) => (
    <>
      <Field label={t('Score')} hint={t('A number; one level per score.')}><input name="score" defaultValue={l?.score ?? ''} required className="input w-32 font-mono" inputMode="decimal" /></Field>
      <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={l?.nameAz ?? ''} required className="input" /></Field>
      <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={l?.nameEn ?? ''} required className="input" /></Field>
      <Field label={t('Explanation (AZ)')}><textarea name="descriptionAz" defaultValue={l?.descriptionAz ?? ''} rows={3} className="input" /></Field>
      <Field label={t('Explanation (EN)')}><textarea name="descriptionEn" defaultValue={l?.descriptionEn ?? ''} rows={3} className="input" /></Field>
    </>
  );

  return (
    <>
      <PageHeader title={`${name(s)} (${s.code})`} subtitle={<Link href="/competencies/scales" className="text-brand-600 hover:underline">← {t('Rating scales')}</Link>}>
        {s.isSystem && <Badge tone="blue">{t('System')}</Badge>}
        <ActiveBadge active={s.active} />
        {mayEdit && (
          <EditDialog action={updateScaleAction} hidden={{ id: s.id }} title={t('Edit — {name}', { name: s.code })} label={t('Edit')} className="btn" keepValues>
            <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={s.nameAz} required className="input" /></Field>
            <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={s.nameEn} required className="input" /></Field>
            <Field label={t('Description (AZ)')}><textarea name="descriptionAz" defaultValue={s.descriptionAz ?? ''} rows={2} className="input" /></Field>
            <Field label={t('Description (EN)')}><textarea name="descriptionEn" defaultValue={s.descriptionEn ?? ''} rows={2} className="input" /></Field>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={s.active} disabled={s.isSystem} /> {t('Active')}{s.isSystem && <input type="hidden" name="active" value="on" />}</label>
          </EditDialog>
        )}
        {mayCreate && !hasDraft && <ActionButton action={newScaleVersionAction} hidden={{ scaleId: s.id }} className="btn">{t('New version')}</ActionButton>}
      </PageHeader>
      {(locale === 'en' ? s.descriptionEn : s.descriptionAz) && <p className="mb-4 text-sm text-slate-600">{locale === 'en' ? s.descriptionEn : s.descriptionAz}</p>}

      <div className="space-y-4">
        {s.versions.map((v) => {
          const editable = mayEdit && levelsEditable(v);
          const levels = [...v.levels].sort((a, b) => Number(a.score) - Number(b.score));
          return (
            <Card key={v.id} pad={false} title={<span className="flex flex-wrap items-center gap-2" data-scale-version={v.no}>{t('Version {n}', { n: v.no })} <VersionBadge status={v.status} />
              {v.lockedAt ? <Badge>{t('in use since {date} — locked', { date: fmtDateTime(v.lockedAt) })}</Badge> : v.status !== 'ARCHIVED' && <Badge tone="green">{t('not in use — levels can be edited')}</Badge>}</span>}
              action={<span className="flex gap-1">
                {editable && <EditDialog action={saveLevelAction} hidden={{ versionId: v.id, scaleId: s.id }} title={t('New level')} label={t('Add level')} className="btn btn-sm" keepValues>{levelFields()}</EditDialog>}
                {v.status === 'DRAFT' && mayApprove && <ConfirmButton action={activateScaleVersionAction} hidden={{ versionId: v.id, scaleId: s.id }} danger={false} className="btn btn-sm btn-primary" confirmLabel={t('Activate')}
                  message={t('Activate version {n}? New profile lines will use its levels. Lines chosen with an earlier version keep that version and its levels.', { n: v.no })}>{t('Activate')}</ConfirmButton>}
                {v.status === 'DRAFT' && v.no > 1 && mayEdit && <ConfirmButton action={discardScaleVersionAction} hidden={{ versionId: v.id, scaleId: s.id }} message={t('Discard draft version {n}?', { n: v.no })} confirmLabel={t('Discard')}>{t('Discard')}</ConfirmButton>}
              </span>}>
              {v.lockedAt && v.status === 'ACTIVE' && <div className="px-4 pt-3"><Notice tone="blue">{t('Profiles use this version, so its levels do not change. To change them, create a new version: earlier profiles keep this one.')}</Notice></div>}
              {levels.length === 0 ? <Empty>{t('No levels yet.')}</Empty> : (
                <table className="tbl" data-scale-levels={v.no}>
                  <thead><tr><th className="num">{t('Score')}</th><th>{t('Level')}</th><th>{t('Explanation')}</th>{editable && <th className="text-right">{t('Actions')}</th>}</tr></thead>
                  <tbody>
                    {levels.map((l) => (
                      <tr key={l.id}>
                        <td className="num font-mono">{l.score}</td>
                        <td className="font-medium">{name(l)}</td>
                        <td className="text-xs text-slate-600">{(locale === 'en' ? l.descriptionEn : l.descriptionAz) || '—'}</td>
                        {editable && <td className="whitespace-nowrap text-right"><span className="inline-flex gap-1">
                          <EditDialog action={saveLevelAction} hidden={{ versionId: v.id, scaleId: s.id, id: l.id }} title={t('Edit level')} label={t('Edit')} keepValues>{levelFields(l)}</EditDialog>
                          <DeleteButton action={deleteLevelAction} hidden={{ id: l.id, scaleId: s.id }} what={`${l.score} — ${name(l)}`} />
                        </span></td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          );
        })}
      </div>
    </>
  );
}
