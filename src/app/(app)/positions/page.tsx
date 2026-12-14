import Link from 'next/link';
import type { Prisma } from '@prisma/client';
import { db, num } from '@/server/db';
import { allowed, canEdit as mayEdit, requireAccess } from '@/server/auth';
import { CORE_POSITIONS, moduleRes } from '@/platform/permissions';
import { positionWhere } from '@/server/scope';
import { getContext, periodOf } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { ActiveBadge, DeleteButton, ToggleActive } from '@/components/manage';
import { Badge, Card, Empty, GradeBadge, PageHeader } from '@/components/ui';
import { fmtInt, fmtMoney, fmtScore } from '@/lib/format';
import { deletePositionAction, togglePositionAction } from '@/app/actions/manage';

const PAGE_SIZE = 50;

export default async function PositionsPage({ searchParams }: { searchParams: Promise<{ q?: string; unit?: string; show?: string; page?: string }> }) {
  const { user, scope } = await requireAccess();
  const { t, locale } = await getI18n();
  const { q = '', unit = '', show = '', page = '1' } = await searchParams;
  const ctx = await getContext();
  const pv = periodOf(ctx);
  // the filter, the counts and the page are queried in the database: only one page of positions is loaded
  // (each row carries its action dialogs) — scripts/perf-check.ts
  const needle = q.trim().slice(0, 100);
  const has = (text: string) => ({ contains: text, mode: 'insensitive' as const });
  const where: Prisma.PositionWhereInput = { AND: [
    positionWhere(scope),
    show === 'inactive' ? { active: false } : show === 'all' ? {} : { active: true },
    unit ? { unit1: { name: unit } } : {},
    needle ? { OR: [
      { pcode: has(needle) }, { title: has(needle) }, { titleDetail: has(needle) }, { jobFamily: has(needle) }, { positionCategory: has(needle) },
      { jobFamilyRef: { OR: [{ nameAz: has(needle) }, { nameEn: has(needle) }] } }, { jobCategoryRef: { OR: [{ nameAz: has(needle) }, { nameEn: has(needle) }] } },
    ] } : {},
  ] };
  const [total, activeTotal, unitRows] = await Promise.all([
    db.position.count({ where }),
    db.position.count({ where: { AND: [positionWhere(scope), { active: true }] } }),
    // the Structure 1 names of the user's positions, for the filter
    db.orgUnit.findMany({ where: { positions1: { some: positionWhere(scope) } }, select: { name: true } }),
  ]);
  const units = [...new Set(unitRows.map((u) => u.name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'az'));
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const pageRows = await db.position.findMany({ where, include: { unit1: true, unit2: true, unit3: true, jobFamilyRef: { select: { nameAz: true, nameEn: true } }, jobCategoryRef: { select: { nameAz: true, nameEn: true } }, _count: { select: { assessments: true } } }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }], skip: (current - 1) * PAGE_SIZE, take: PAGE_SIZE });
  // grading results are shown only with the grading permission; seeing positions does not include them (B1).
  // Only the active period (never a closed one), only the positions of this page
  const seeGrading = await allowed(moduleRes('grading'), 'VIEW');
  const results = new Map((seeGrading && pv ? await db.assessment.findMany({ where: { periodId: pv.id, status: 'COMPLETED', position: { active: true }, positionId: { in: pageRows.map((p) => p.id) } }, select: { positionId: true, result: { select: { totalScore: true, grade: true } } } }) : [])
    .map((a) => [a.positionId, { total: a.result ? num(a.result.totalScore) : null, grade: a.result?.grade ?? null }]));
  // the display name of the entry (B4.2); the text column holds the grading key
  const shown = (ref: { nameAz: string; nameEn: string | null } | null, key: string) => (ref ? (locale === 'en' && ref.nameEn) || ref.nameAz : key);
  const link = (p: number) => `/positions?${new URLSearchParams({ ...(q ? { q } : {}), ...(unit ? { unit } : {}), ...(show ? { show } : {}), page: String(p) })}`;
  const canEdit = mayEdit(user.role) && (await allowed(CORE_POSITIONS, 'EDIT', 'core'));
  const canCreate = mayEdit(user.role) && (await allowed(CORE_POSITIONS, 'CREATE', 'core'));
  const canDelete = mayEdit(user.role) && (await allowed(CORE_POSITIONS, 'DELETE', 'core'));

  return (
    <>
      <PageHeader title={t('Positions')} subtitle={t('{n} of {m} active positions · headcount is kept per position', { n: total, m: activeTotal })}>
        {canCreate && <Link href="/positions/new" className="btn btn-primary">{t('Add')}</Link>}
      </PageHeader>
      <form className="mb-3 flex flex-wrap items-end gap-2">
        <div><label className="label">{t('Search')}</label><input name="q" defaultValue={q} placeholder={t('Pcode, title, job family…')} className="input w-64" /></div>
        <div>
          <label className="label">{t('Structure')}</label>
          <select name="unit" defaultValue={unit} className="input w-72"><option value="">{t('All structures')}</option>{units.map((u) => <option key={u}>{u}</option>)}</select>
        </div>
        <div>
          <label className="label">{t('Status')}</label>
          <select name="show" defaultValue={show} className="input"><option value="">{t('Active')}</option><option value="inactive">{t('Inactive')}</option><option value="all">{t('All')}</option></select>
        </div>
        <button className="btn">{t('Filter')}</button>
        {(q || unit || show) && <Link href="/positions" className="btn">{t('Clear')}</Link>}
      </form>
      <Card pad={false}>
        {total === 0 ? <Empty>{t('No positions match the filter.')}</Empty> : (
          <table className="tbl">
            <thead>
              <tr><th>{t('Pcode')}</th><th>{t('Position')}</th><th>{t('Structure')}</th><th>{t('Category')}</th><th>{t('Job family')}</th><th className="num">{t('Headcount')}</th><th className="num">{t('Current budget')}</th>{seeGrading && <><th className="num">{t('Score')}</th><th>{t('Grade')}</th></>}<th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr>
            </thead>
            <tbody>
              {pageRows.map((p) => {
                const r = results.get(p.id);
                return (
                  <tr key={p.id}>
                    <td className="whitespace-nowrap font-mono text-xs">{p.pcode}</td>
                    <td className="font-medium">{p.titleDetail || p.title}</td>
                    <td className="text-xs text-slate-600">{[p.unit1?.name, p.unit2?.name, p.unit3?.name].filter(Boolean).filter((n, i, a) => a.indexOf(n) === i).join(' › ')}</td>
                    <td className="text-xs">{shown(p.jobCategoryRef, p.positionCategory)}</td>
                    <td className="text-xs">{shown(p.jobFamilyRef, p.jobFamily)}</td>
                    <td className="num">{fmtInt(p.headcount)}</td>
                    <td className="num">{fmtMoney(num(p.currentBudget))}</td>
                    {seeGrading && <>
                      <td className="num">{r ? fmtScore(r.total) : <Badge tone="amber">{t('Not evaluated')}</Badge>}</td>
                      <td><GradeBadge grade={r?.grade} /></td>
                    </>}
                    <td><ActiveBadge active={p.active} /></td>
                    <td className="whitespace-nowrap text-right">
                      <span className="inline-flex gap-1">
                        <Link href={`/positions/${p.id}`} className="btn btn-sm">{canEdit ? t('Edit') : t('View')}</Link>
                        {canEdit && <ToggleActive action={togglePositionAction} hidden={{ id: p.id }} active={p.active} what={p.pcode}
                          effect={t('An inactive position leaves the grading population: grade thresholds follow the highest score, so other positions may change grade. Its history is kept.')} />}
                        {canDelete && <DeleteButton action={deletePositionAction} hidden={{ id: p.id }} what={p.pcode}
                          note={p._count.assessments ? t('This position has evaluations, so the system will refuse; deactivate it instead.') : undefined} />}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
      {pages > 1 && (
        <div className="mt-3 flex items-center gap-2 text-sm" data-pager>
          {current > 1 && <Link className="btn btn-sm" href={link(current - 1)}>← {t('Previous')}</Link>}
          <span className="text-slate-600">{t('Page {p} of {n}', { p: current, n: pages })}</span>
          {current < pages && <Link className="btn btn-sm" href={link(current + 1)}>{t('Next')} →</Link>}
        </div>
      )}
    </>
  );
}
