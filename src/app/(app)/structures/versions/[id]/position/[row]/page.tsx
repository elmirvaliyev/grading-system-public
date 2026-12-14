import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { loadRefs } from '@/core/reference-rules';
import { ActionForm, Field, SubmitButton } from '@/components/action-form';
import { Card, Notice, PageHeader } from '@/components/ui';
import { savePositionRowAction } from '@/app/actions/structure-versions';

export const dynamic = 'force-dynamic';

/** A position of a structure draft: new (its code is given in a later step) or the continuation of an existing one. */
export default async function DraftPositionPage({ params }: { params: Promise<{ id: string; row: string }> }) {
  const user = await requireUser('ADMIN');
  const { t } = await getI18n();
  const companyId = user.companyId ?? 1;
  const { id, row } = await params;
  const v = await db.structureVersion.findFirst({ where: { id: Number(id) || 0, companyId, status: 'DRAFT' } });
  if (!v) notFound();
  const p = row === 'new' ? null : await db.positionVersion.findFirst({ where: { id: Number(row) || 0, versionId: v.id } });
  if (row !== 'new' && !p) notFound();
  const [units, positions, families, categories, live] = await Promise.all([
    db.unitVersion.findMany({ where: { versionId: v.id }, orderBy: [{ level: 'asc' }, { name: 'asc' }] }),
    db.positionVersion.findMany({ where: { versionId: v.id, ...(p ? { id: { not: p.id } } : {}) }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }], select: { id: true, title: true, pcode: true } }),
    loadRefs(db, 'family', companyId), loadRefs(db, 'category', companyId),
    p?.positionId != null ? Promise.resolve([]) : db.position.findMany({ where: { companyId, deletedAt: null, positionVersions: { none: { versionId: v.id } } }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }], select: { id: true, pcode: true, title: true } }),
  ]);
  const path = (r: (typeof units)[number]) => { const out: string[] = []; for (let x: (typeof units)[number] | undefined = r; x; x = units.find((y) => y.id === x!.parentRowId)) out.unshift(x.name); return out.join(' › '); };

  return (
    <>
      <PageHeader title={p ? t('Edit draft position') : t('Add position to the draft')} subtitle={v.name}>
        <Link href={`/structures/versions/${v.id}?tab=positions`} className="btn">← {t('Back to the draft')}</Link>
      </PageHeader>
      <Notice tone="blue">{t('Saved in the draft only: no position, Pcode or assignment changes in the active structure. A new position gets its Pcode in a later step.')}</Notice>
      <Card>
        <ActionForm action={savePositionRowAction} hidden={{ versionId: v.id, ...(p ? { id: p.id } : {}) }} keepValues className="max-w-2xl space-y-3">
          <Field label={t('Position title')}><input name="title" required defaultValue={p?.title ?? ''} className="input" /></Field>
          <Field label={t('Position title (EN)')}><input name="titleEn" defaultValue={p?.titleEn ?? ''} className="input" /></Field>
          <Field label={t('Detailed title')}><input name="titleDetail" defaultValue={p?.titleDetail ?? ''} className="input" /></Field>
          <Field label={t('Unit')}>
            <select name="unitRowId" required defaultValue={p?.unitRowId ?? ''} className="input">
              <option value="">{t('— choose —')}</option>
              {units.map((u) => <option key={u.id} value={u.id}>{path(u)}{u.code ? ` (${u.code})` : ''}</option>)}
            </select>
          </Field>
          <Field label={t('Reports to')} hint={t('The position it reports to — apart from the structure parent.')}>
            <select name="reportsToRowId" defaultValue={p?.reportsToRowId ?? ''} className="input">
              <option value="">{t('— none —')}</option>
              {positions.map((x) => <option key={x.id} value={x.id}>{x.pcode ? `${x.pcode} · ` : ''}{x.title}</option>)}
            </select>
          </Field>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label={t('Headcount')}><input name="headcount" inputMode="numeric" defaultValue={p?.headcount ?? 0} className="input" /></Field>
            <Field label={t('Approved headcount')}><input name="approvedHeadcount" inputMode="numeric" defaultValue={p?.approvedHeadcount ?? ''} className="input" /></Field>
          </div>
          <Field label={t('Job family')}>
            <select name="jobFamilyId" defaultValue={p?.jobFamilyId ?? ''} className="input"><option value="">{t('— none —')}</option>{families.filter((f) => f.active || f.id === p?.jobFamilyId).map((f) => <option key={f.id} value={f.id}>{f.nameAz}</option>)}</select>
          </Field>
          <Field label={t('Position category')}>
            <select name="jobCategoryId" defaultValue={p?.jobCategoryId ?? ''} className="input"><option value="">{t('— none —')}</option>{categories.filter((c) => c.active || c.id === p?.jobCategoryId).map((c) => <option key={c.id} value={c.id}>{c.nameAz}</option>)}</select>
          </Field>
          <Field label={t('External key')}><input name="externalRef" defaultValue={p?.externalRef ?? ''} className="input" /></Field>
          {p?.positionId != null ? <p className="text-sm text-slate-600">{t('Continues the existing position {code}.', { code: p.pcode ?? `#${p.positionId}` })}</p> : (
            <Field label={t('Continues an existing position')} hint={t('Only when this position IS an existing one in the new structure. Never matched by its title.')}>
              <select name="positionId" defaultValue="" className="input">
                <option value="">{t('— no, a new position —')}</option>
                {live.map((l) => <option key={l.id} value={l.id}>{l.pcode} · {l.title}</option>)}
              </select>
            </Field>
          )}
          <SubmitButton>{t('Save in the draft')}</SubmitButton>
        </ActionForm>
      </Card>
    </>
  );
}
