import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { allowed, requireAccess } from '@/server/auth';
import { COMPETENCY_LIBRARY, COMPETENCY_PROFILES } from '@/platform/permissions';
import { positionWhere } from '@/server/scope';
import { currentScaleVersion, linkablePositions, linkedPositions, positionChoices, positionPath } from '@/core/competencies';
import { getI18n } from '@/i18n/server';
import { EditDialog } from '@/components/action-form';
import { ActiveBadge } from '@/components/manage';
import { Pager } from '@/components/pager';
import { Card, Empty, Notice, PageHeader } from '@/components/ui';
import { LinkPositions } from '@/components/competency-link';
import { saveCompetencyAction } from '@/app/actions/competencies';
import { CompetencyFields, competencyChoices, VersionBadge } from '../_parts';

export const dynamic = 'force-dynamic';
const PAGE = 50;

/** One competency: its details, the positions whose active or draft profile holds it, and linking it to positions. */
export default async function CompetencyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ page?: string; link?: string }> }) {
  const { id } = await params;
  const { page = '1', link = '' } = await searchParams;
  const { user, scope } = await requireAccess('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const companyId = user.companyId ?? 1;
  const c = await db.competency.findFirst({ where: { id: Number(id) || 0, companyId }, include: { category: true, scale: true } });
  if (!c) notFound();
  const [mayEdit, mayLink, seeProfiles] = await Promise.all([allowed(COMPETENCY_LIBRARY, 'EDIT', 'competency'), allowed(COMPETENCY_PROFILES, 'EDIT', 'competency'), allowed(COMPETENCY_PROFILES, 'VIEW', 'competency')]);
  const used = await db.positionCompetencyItem.count({ where: { competencyId: c.id } });
  const scaleVersion = await currentScaleVersion(db, c.scaleId);
  const choices = mayEdit ? await competencyChoices(companyId, c) : null;
  const mayChoose = mayLink && seeProfiles;
  // the edit form shows the current links (deactivated positions too, marked); a first part of them, the list below has all
  const [existing, existingTotal] = mayEdit && mayChoose ? await Promise.all([positionChoices(db, linkedPositions(companyId, scope, c.id), c.id, { take: 100 }), db.position.count({ where: linkedPositions(companyId, scope, c.id) })]) : [[], 0];
  // positions chosen in the competency form (?link=1.2.3): read again on the server — only active, in scope, not linked yet
  const asked = [...new Set(link.split('.').map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 200);
  const initial = mayChoose && asked.length ? (await positionChoices(db, linkablePositions(companyId, scope, { id: { in: asked } }), c.id)).filter((p) => !p.inDraft && !p.inActive) : [];

  // the positions (within the user's scope) whose active or draft profile holds the competency, paged in the database
  const where = { competencyId: c.id, profile: { status: { in: ['ACTIVE', 'DRAFT'] }, position: positionWhere(scope) } };
  const total = seeProfiles ? await db.positionCompetencyItem.count({ where }) : 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const lines = seeProfiles ? await db.positionCompetencyItem.findMany({
    where, orderBy: [{ profile: { position: { pcode: 'asc' } } }, { profile: { no: 'asc' } }], skip: (current - 1) * PAGE, take: PAGE,
    include: { requiredLevel: true, scaleVersion: true, profile: { include: { position: { include: { unit1: true, unit2: true, unit3: true } } } } },
  }) : [];
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);
  const desc = locale === 'en' ? c.descriptionEn ?? c.descriptionAz : c.descriptionAz ?? c.descriptionEn;

  return (
    <>
      <PageHeader title={`${c.code} · ${name(c)}`} subtitle={<Link href="/competencies" className="text-brand-600 hover:underline">← {t('Competency library')}</Link>}>
        {choices && (
          <EditDialog action={saveCompetencyAction} hidden={{ id: c.id }} title={t('Edit — {name}', { name: c.code })} label={t('Edit')} className="btn" wide keepValues>
            <CompetencyFields c={c} choices={choices} scaleFixed={used > 0} positions={mayChoose ? { competencyId: c.id, existing, existingTotal } : null} />
          </EditDialog>
        )}
      </PageHeader>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title={t('Details')}>
          <dl className="space-y-2 text-sm" data-competency-details>
            <div><dt className="text-xs text-slate-500">{t('Status')}</dt><dd><ActiveBadge active={c.active} /></dd></div>
            <div><dt className="text-xs text-slate-500">{t('Category')}</dt><dd>{c.category ? (locale === 'az' ? c.category.labelAz : c.category.labelEn) : '—'}</dd></div>
            <div><dt className="text-xs text-slate-500">{t('Scale')}</dt><dd>{name(c.scale)} <span className="font-mono text-xs text-slate-500">{c.scale.code}{scaleVersion ? ` · v${scaleVersion.no}` : ''}</span></dd></div>
            <div><dt className="text-xs text-slate-500">{t('Description')}</dt><dd className="whitespace-pre-line text-slate-700">{desc || '—'}</dd></div>
          </dl>
        </Card>
        <Card title={t('Levels of the scale')} className="lg:col-span-2" pad={false}>
          {!scaleVersion ? <Empty>{t('The scale has no active version.')}</Empty> : (
            <table className="tbl" data-scale-levels>
              <thead><tr><th className="num">{t('Score')}</th><th>{t('Level')}</th><th>{t('Explanation')}</th></tr></thead>
              <tbody>{scaleVersion.levels.map((l) => <tr key={l.id}><td className="num">{l.score}</td><td className="font-medium">{name(l)}</td><td className="text-xs text-slate-600">{(locale === 'en' ? l.descriptionEn : l.descriptionAz) || '—'}</td></tr>)}</tbody>
            </table>
          )}
        </Card>
      </div>

      {mayChoose && (
        <div className="mt-4 scroll-mt-4" id="link">
          <Card title={t('Link to positions')}>
            {asked.length > initial.length && <div className="mb-3"><Notice>{t('{n} of the chosen positions were left out: inactive, already linked or outside your access.', { n: asked.length - initial.length })}</Notice></div>}
            {!c.active ? <Notice>{t('The competency is inactive: it is not linked to new positions. Existing profiles keep it.')}</Notice>
              : !scaleVersion ? <Notice>{t('The scale of the competency has no active version.')}</Notice>
              : <LinkPositions key={link} competencyId={c.id} initial={initial} fromSave={asked.length > 0} levels={scaleVersion.levels.map((l) => ({ id: l.id, score: l.score, nameAz: l.nameAz, nameEn: l.nameEn }))} />}
          </Card>
        </div>
      )}

      {seeProfiles && (
        <div className="mt-4">
          <Card title={t('Positions with this competency ({n})', { n: total })} pad={false}>
            {lines.length === 0 ? <Empty>{t('No position profile holds this competency yet.')}</Empty> : (
              <table className="tbl" data-competency-positions={total}>
                <thead><tr><th>PCODE</th><th>{t('Position')}</th><th>{t('Structure')}</th><th>{t('Profile')}</th><th className="num">{t('Required level')}</th><th className="num">{t('Weight')}</th></tr></thead>
                <tbody>
                  {lines.map((l) => (
                    <tr key={l.id} data-competency-line={l.profile.position.pcode}>
                      <td className="whitespace-nowrap font-mono text-xs">{l.profile.position.pcode}</td>
                      <td><Link href={`/competencies/profiles/${l.profile.positionId}`} className="text-brand-700 hover:underline">{l.profile.position.titleDetail || l.profile.position.title}</Link>{!l.profile.position.active && <span className="ml-1 text-xs text-slate-500">({t('inactive')})</span>}</td>
                      <td className="text-xs text-slate-500">{positionPath(l.profile.position) || t('Directly under the company')}</td>
                      <td className="whitespace-nowrap">v{l.profile.no} <VersionBadge status={l.profile.status} /></td>
                      <td className="num" data-required-level>{l.requiredLevel.score} <span className="text-xs text-slate-500">{name(l.requiredLevel)}</span></td>
                      <td className="num">{l.weight ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Pager current={current} pages={pages} link={(p) => `/competencies/${c.id}?page=${p}`} />
        </div>
      )}
    </>
  );
}
