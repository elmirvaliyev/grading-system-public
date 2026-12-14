import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { allowed, requireAccess } from '@/server/auth';
import { COMPETENCY_PROFILES, CORE_POSITIONS } from '@/platform/permissions';
import { inScope } from '@/server/scope';
import { activationIssues, currentScaleVersion, dayOf, positionPath, profileDiff, profileVersions } from '@/core/competencies';
import { getI18n } from '@/i18n/server';
import { ActionButton, ActionForm, ConfirmButton, EditDialog, Field, SubmitButton } from '@/components/action-form';
import { Card, Empty, Notice, PageHeader } from '@/components/ui';
import { AddToDraft } from '@/components/competency-link';
import { fmtDateTime } from '@/lib/format';
import { activateProfileAction, createDraftAction, discardDraftAction, moveItemAction, removeItemAction, setDraftDateAction, updateItemAction } from '@/app/actions/competencies';
import { range, VersionBadge } from '../../_parts';

export const dynamic = 'force-dynamic';

/**
 * The competency profile of one position: its draft (the only version that changes), the version in force and the
 * history. Activating the draft shows what changes against the active version first.
 */
export default async function ProfilePage({ params }: { params: Promise<{ positionId: string }> }) {
  const { positionId } = await params;
  const { user, scope } = await requireAccess('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const companyId = user.companyId ?? 1;
  const p = await db.position.findFirst({ where: { id: Number(positionId) || 0, companyId, deletedAt: null }, include: { unit1: true, unit2: true, unit3: true } });
  if (!p || !inScope(scope, p)) notFound();
  const [mayCreate, mayEdit, mayApprove, seePosition] = await Promise.all([allowed(COMPETENCY_PROFILES, 'CREATE', 'competency'), allowed(COMPETENCY_PROFILES, 'EDIT', 'competency'), allowed(COMPETENCY_PROFILES, 'APPROVE', 'competency'), allowed(CORE_POSITIONS, 'VIEW', 'core')]);
  const versions = await profileVersions(db, companyId, p.id);
  const draft = versions.find((v) => v.status === 'DRAFT') ?? null;
  const active = versions.find((v) => v.status === 'ACTIVE') ?? null;
  const history = versions.filter((v) => v.status === 'ARCHIVED' || v.status === 'DISCARDED');
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);
  // the levels a draft line may require: its competency's current scale version (and the line's own level)
  const scaleIds = [...new Set(draft?.items.map((i) => i.competency.scaleId) ?? [])];
  const currentLevels = new Map(await Promise.all(scaleIds.map(async (id) => [id, (await currentScaleVersion(db, id))?.levels ?? []] as const)));
  const diff = draft ? profileDiff(draft.items, active?.items ?? null) : [];
  const issues = draft ? activationIssues(p, draft, active) : [];
  const errors = issues.filter((i) => i.level === 'error');
  const changed = diff.filter((d) => d.kind !== 'SAME');
  const kindText: Record<string, string> = { ADDED: t('added'), REMOVED: t('removed'), LEVEL: t('level changed'), WEIGHT: t('weight changed'), LEVEL_WEIGHT: t('level and weight changed'), SAME: t('unchanged') };
  const lvl = (x: { level: string; weight: string | null } | null) => (x ? `${x.level}${x.weight ? ` · ${t('weight')} ${x.weight}` : ''}` : '—');

  const itemsTable = (v: (typeof versions)[number], edit: boolean) => (
    v.items.length === 0 ? <Empty>{t('No competency in this version.')}</Empty> : (
      <table className="tbl" data-profile-items={v.no}>
        <thead><tr>{edit && <th>{t('Order')}</th>}<th>{t('Code')}</th><th>{t('Competency')}</th><th>{t('Category')}</th><th className="num">{t('Required level')}</th><th className="num">{t('Weight')}</th>{edit && <th className="text-right">{t('Actions')}</th>}</tr></thead>
        <tbody>
          {v.items.map((i, k) => (
            <tr key={i.id} data-profile-item={i.competency.code}>
              {edit && <td className="whitespace-nowrap"><span className="inline-flex gap-1">
                {k > 0 && <ActionButton action={moveItemAction} hidden={{ itemId: i.id, dir: 'up', positionId: p.id }} className="btn btn-sm px-1.5">↑</ActionButton>}
                {k < v.items.length - 1 && <ActionButton action={moveItemAction} hidden={{ itemId: i.id, dir: 'down', positionId: p.id }} className="btn btn-sm px-1.5">↓</ActionButton>}
              </span></td>}
              <td className="font-mono text-xs"><Link href={`/competencies/${i.competencyId}`} className="text-brand-700 hover:underline">{i.competency.code}</Link></td>
              <td>{name(i.competency)}{!i.competency.active && <span className="ml-1 text-xs text-red-700">({t('inactive')})</span>}</td>
              <td className="text-xs">{i.competency.category ? (locale === 'az' ? i.competency.category.labelAz : i.competency.category.labelEn) : '—'}</td>
              <td className="num" data-required-level={i.requiredLevel.score}>{i.requiredLevel.score} <span className="text-xs text-slate-500">{name(i.requiredLevel)} · {i.scaleVersion.scale.code} v{i.scaleVersion.no}</span></td>
              <td className="num">{i.weight ?? '—'}</td>
              {edit && <td className="whitespace-nowrap text-right"><span className="inline-flex gap-1">
                <EditDialog action={updateItemAction} hidden={{ itemId: i.id, positionId: p.id }} title={t('Edit — {name}', { name: i.competency.code })} label={t('Edit')} keepValues>
                  <Field label={t('Required level')}>
                    <select name="levelId" defaultValue={i.requiredLevelId} className="input">
                      {!(currentLevels.get(i.competency.scaleId) ?? []).some((l) => l.id === i.requiredLevelId) && <option value={i.requiredLevelId}>{i.requiredLevel.score} — {name(i.requiredLevel)} ({t('older scale version')})</option>}
                      {(currentLevels.get(i.competency.scaleId) ?? []).map((l) => <option key={l.id} value={l.id}>{l.score} — {name(l)}</option>)}
                    </select>
                  </Field>
                  <Field label={t('Weight (optional)')} hint={t('A positive number. The weights are used only when the assessment model switches weighting on; give every competency a weight, or none.')}><input name="weight" defaultValue={i.weight ?? ''} className="input w-32" inputMode="decimal" /></Field>
                </EditDialog>
                <ConfirmButton action={removeItemAction} hidden={{ itemId: i.id, positionId: p.id }} message={t('Remove {code} from the draft?', { code: i.competency.code })} confirmLabel={t('Remove')}>{t('Remove')}</ConfirmButton>
              </span></td>}
            </tr>
          ))}
        </tbody>
      </table>
    )
  );

  return (
    <>
      <PageHeader title={`${p.pcode} · ${p.titleDetail || p.title}`} subtitle={<span>{positionPath(p) || '—'}{!p.active && <span className="ml-2 text-red-700">({t('inactive position')})</span>} · <Link href="/competencies/profiles" className="text-brand-600 hover:underline">{t('Position profiles')}</Link>{seePosition && <> · <Link href={`/positions/${p.id}`} className="text-brand-600 hover:underline">{t('Position card')}</Link></>}</span>}>
        {!draft && p.active && mayCreate && (
          <ConfirmButton action={createDraftAction} hidden={{ positionId: p.id }} danger={false} className="btn btn-primary" confirmLabel={t('Create the draft')}
            message={active ? t('A new draft version v{n} is created as a copy of the active version v{a}. The active version stays in force until the draft is activated.', { n: (versions[0]?.no ?? 0) + 1, a: active.no }) : t('The first profile of the position is created as draft v{n}.', { n: (versions[0]?.no ?? 0) + 1 })}>
            {active ? t('New draft version') : t('Create a profile')}
          </ConfirmButton>
        )}
      </PageHeader>
      <Notice tone="blue">{t('The profile belongs to the position itself (its stable identity), not to its code or name: a PCODE change or a new structure version keeps it, and a new position does not inherit another position’s profile.')}</Notice>

      {draft && (
        <Card title={<span className="flex items-center gap-2" data-profile-draft={draft.no}>{t('Draft version {n}', { n: draft.no })} <VersionBadge status="DRAFT" />{draft.basedOnId && active && <span className="text-xs font-normal text-slate-500">{t('copy of v{n}', { n: active.no })}</span>}</span>}
          action={mayEdit ? <ConfirmButton action={discardDraftAction} hidden={{ profileId: draft.id, positionId: p.id }} message={t('Discard draft version {n}? It is kept as discarded; the active version does not change.', { n: draft.no })} confirmLabel={t('Discard')}>{t('Discard the draft')}</ConfirmButton> : undefined} pad={false}>
          <div className="space-y-4 p-4">
            {mayEdit && (
              <ActionForm action={setDraftDateAction} hidden={{ profileId: draft.id, positionId: p.id }} className="flex flex-wrap items-end gap-2" inlineMessage>
                <Field label={t('In force from')} hint={active?.effectiveFrom ? t('After {date}, the start of the active version, which then ends the day before.', { date: dayOf(active.effectiveFrom) }) : undefined}>
                  <input type="date" name="effectiveFrom" defaultValue={draft.effectiveFrom ? dayOf(draft.effectiveFrom) : ''} className="input" data-draft-date />
                </Field>
                <SubmitButton className="btn">{t('Save')}</SubmitButton>
              </ActionForm>
            )}
            {mayEdit && <AddToDraft positionId={p.id} />}
          </div>
          {itemsTable(draft, mayEdit)}
          <div className="space-y-3 border-t border-slate-100 p-4">
            <h3 className="text-sm font-semibold text-slate-800">{active ? t('Changes against the active version v{n}', { n: active.no }) : t('Content of the first version')}</h3>
            {changed.length === 0 ? <p className="text-sm text-slate-500" data-profile-diff="0">{t('No change against the active version.')}</p> : (
              <table className="tbl" data-profile-diff={changed.length}>
                <thead><tr><th>{t('Code')}</th><th>{t('Change')}</th><th>{t('Before')}</th><th>{t('After')}</th></tr></thead>
                <tbody>{changed.map((d) => <tr key={d.competencyId} data-diff={d.kind}><td className="font-mono text-xs">{d.code}</td><td>{kindText[d.kind]}</td><td>{lvl(d.before)}</td><td>{lvl(d.after)}</td></tr>)}</tbody>
              </table>
            )}
            {issues.map((i, k) => <p key={k} className={`text-sm ${i.level === 'error' ? 'text-red-700' : 'text-amber-800'}`} data-profile-issue={i.level}>{t(i.text, i.vars)}</p>)}
            {mayApprove && (
              errors.length ? <button type="button" className="btn" disabled>{t('Activate')}</button> : (
                <ConfirmButton action={activateProfileAction} hidden={{ profileId: draft.id, positionId: p.id }} danger={false} className="btn btn-primary" confirmLabel={t('Activate')}
                  message={active ? t('Activate v{n} from {date}? Version v{a} ends on the day before and stays in the history. Changes: {c}.', { n: draft.no, a: active.no, date: dayOf(draft.effectiveFrom!), c: changed.length }) : t('Activate v{n} from {date}?', { n: draft.no, date: dayOf(draft.effectiveFrom!) })}>
                  {t('Activate')}
                </ConfirmButton>
              )
            )}
          </div>
        </Card>
      )}

      <div className="mt-4">
        <Card title={<span className="flex items-center gap-2" data-profile-active={active?.no ?? 0}>{active ? <>{t('Version in force: v{n}', { n: active.no })} <VersionBadge status="ACTIVE" /> <span className="text-xs font-normal text-slate-500">{range(active.effectiveFrom, active.effectiveTo)}</span></> : t('No active profile')}</span>} pad={false}>
          {active ? itemsTable(active, false) : <Empty>{draft ? t('The draft becomes the first profile when it is activated.') : t('The position has no competency profile yet.')}</Empty>}
        </Card>
      </div>

      {history.length > 0 && (
        <div className="mt-4">
          <Card title={t('History')} pad={false}>
            <div className="divide-y divide-slate-100" data-profile-history={history.length}>
              {history.map((v) => (
                <details key={v.id} className="px-4 py-2">
                  <summary className="cursor-pointer text-sm"><span className="font-medium">v{v.no}</span> <VersionBadge status={v.status} /> <span className="text-xs text-slate-500">{v.status === 'ARCHIVED' ? range(v.effectiveFrom, v.effectiveTo) : v.discardedAt ? t('discarded {date} by {name}', { date: fmtDateTime(v.discardedAt), name: v.discardedBy ?? '' }) : ''} · {t('{n} competencies', { n: v.items.length })}</span></summary>
                  <div className="mt-2">{itemsTable(v, false)}</div>
                </details>
              ))}
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
