import Link from 'next/link';
import type { Prisma } from '@prisma/client';
import { db } from '@/server/db';
import { allowed, requireUser } from '@/server/auth';
import { COMPETENCY_LIBRARY, COMPETENCY_PROFILES, COMPETENCY_SCALES } from '@/platform/permissions';
import { SYSTEM_LOOKUPS } from '@/core/lookups';
import { getI18n } from '@/i18n/server';
import { EditDialog } from '@/components/action-form';
import { ActiveBadge } from '@/components/manage';
import { Pager } from '@/components/pager';
import { Card, Empty, PageHeader } from '@/components/ui';
import { saveCompetencyAction } from '@/app/actions/competencies';
import { CompetencyFields, competencyChoices } from './_parts';

export const dynamic = 'force-dynamic';
const PAGE = 50;

/** The competency library (stage G1): search, category and status filters, paged in the database. */
export default async function CompetencyLibrary({ searchParams }: { searchParams: Promise<{ q?: string; category?: string; status?: string; page?: string }> }) {
  const user = await requireUser('ADMIN', 'HR');
  const { t, locale } = await getI18n();
  const { q = '', category = '', status = 'active', page = '1' } = await searchParams;
  const companyId = user.companyId ?? 1;
  const [mayCreate, maySeeScales, mayLinkEdit, mayLinkView] = await Promise.all([allowed(COMPETENCY_LIBRARY, 'CREATE', 'competency'), allowed(COMPETENCY_SCALES, 'VIEW', 'competency'), allowed(COMPETENCY_PROFILES, 'EDIT', 'competency'), allowed(COMPETENCY_PROFILES, 'VIEW', 'competency')]);
  const mayLink = mayLinkEdit && mayLinkView; // the positions field of the form (linking itself is confirmed on the competency page)
  const like = { contains: q.trim(), mode: 'insensitive' as const };
  const where: Prisma.CompetencyWhereInput = {
    companyId,
    ...(status === 'active' ? { active: true } : status === 'inactive' ? { active: false } : {}),
    ...(category ? { categoryId: Number(category) || -1 } : {}),
    ...(q.trim() ? { OR: [{ code: like }, { nameAz: like }, { nameEn: like }, { descriptionAz: like }, { descriptionEn: like }] } : {}),
  };
  const total = await db.competency.count({ where });
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const rows = await db.competency.findMany({ where, orderBy: { code: 'asc' }, skip: (current - 1) * PAGE, take: PAGE, include: { category: true, scale: true } });
  // how many positions use each competency of this page: in the active profile, and in a draft
  const usage = rows.length ? await db.positionCompetencyItem.findMany({ where: { competencyId: { in: rows.map((r) => r.id) }, profile: { status: { in: ['ACTIVE', 'DRAFT'] } } }, select: { competencyId: true, profile: { select: { status: true } } } }) : [];
  const count = (id: number, s: string) => usage.filter((u) => u.competencyId === id && u.profile.status === s).length;
  const [choices, categories] = await Promise.all([mayCreate ? competencyChoices(companyId) : null, db.lookupValue.findMany({ where: { type: { code: SYSTEM_LOOKUPS.COMPETENCY_CATEGORY } }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] })]);
  const link = (p: number) => `/competencies?${new URLSearchParams({ ...(q ? { q } : {}), ...(category ? { category } : {}), status, page: String(p) })}`;
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);

  return (
    <>
      <PageHeader title={t('Competency library')} subtitle={t('Competencies of the company with their category and rating scale. A competency is linked to positions through their competency profiles.')}>
        {maySeeScales && <Link className="btn" href="/competencies/scales">{t('Rating scales')}</Link>}
        <Link className="btn" href="/competencies/profiles">{t('Position profiles')}</Link>
        {choices && (
          <EditDialog action={saveCompetencyAction} title={t('New competency')} label={t('New competency')} className="btn btn-primary" wide keepValues>
            {choices.scales.length ? <CompetencyFields choices={choices} positions={mayLink ? {} : null} /> : <p className="text-sm text-slate-600">{t('No scale with an active version: prepare a rating scale first.')}</p>}
          </EditDialog>
        )}
      </PageHeader>
      <form className="mb-3 flex flex-wrap items-end gap-2" data-competency-filter>
        <label className="block"><span className="label">{t('Search')}</span><input name="q" defaultValue={q} className="input w-64" placeholder={t('Code, name or description')} /></label>
        <label className="block"><span className="label">{t('Category')}</span>
          <select name="category" defaultValue={category} className="input"><option value="">{t('All')}</option>{categories.map((c) => <option key={c.id} value={c.id}>{locale === 'az' ? c.labelAz : c.labelEn}</option>)}</select></label>
        <label className="block"><span className="label">{t('Status')}</span>
          <select name="status" defaultValue={status} className="input"><option value="active">{t('Active')}</option><option value="inactive">{t('Inactive')}</option><option value="all">{t('All')}</option></select></label>
        <button className="btn">{t('Filter')}</button>
      </form>
      <Card title={t('{n} competencies', { n: total })} pad={false}>
        {rows.length === 0 ? <Empty>{q || category || status !== 'active' ? t('Nothing found.') : t('No competencies yet.')}</Empty> : (
          <table className="tbl" data-competencies={total}>
            <thead><tr><th>{t('Code')}</th><th>{t('Name')}</th><th>{t('Category')}</th><th>{t('Scale')}</th><th className="num">{t('Positions (active profile)')}</th><th className="num">{t('In drafts')}</th><th>{t('Status')}</th></tr></thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id} data-competency={c.code}>
                  <td className="whitespace-nowrap font-mono text-xs"><Link href={`/competencies/${c.id}`} className="text-brand-700 hover:underline">{c.code}</Link></td>
                  <td><Link href={`/competencies/${c.id}`} className="font-medium text-brand-700 hover:underline">{name(c)}</Link>{(locale === 'en' ? c.descriptionEn : c.descriptionAz) && <span className="block text-xs text-slate-500">{locale === 'en' ? c.descriptionEn : c.descriptionAz}</span>}</td>
                  <td className="text-xs">{c.category ? (locale === 'az' ? c.category.labelAz : c.category.labelEn) : '—'}</td>
                  <td className="text-xs">{name(c.scale)}</td>
                  <td className="num">{count(c.id, 'ACTIVE')}</td><td className="num">{count(c.id, 'DRAFT')}</td>
                  <td><ActiveBadge active={c.active} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Pager current={current} pages={pages} link={link} />
    </>
  );
}
