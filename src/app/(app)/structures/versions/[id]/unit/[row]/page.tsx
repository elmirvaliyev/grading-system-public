import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { loadRefs } from '@/core/reference-rules';
import { MAX_LEVEL } from '@/core/structure-drafts';
import { ActionForm, Field, SubmitButton } from '@/components/action-form';
import { Card, Notice, PageHeader } from '@/components/ui';
import { saveUnitRowAction } from '@/app/actions/structure-versions';

export const dynamic = 'force-dynamic';

/** A unit of a structure draft: new, or the continuation of an existing unit (chosen here, never by its name). */
export default async function DraftUnitPage({ params }: { params: Promise<{ id: string; row: string }> }) {
  const user = await requireUser('ADMIN');
  const { t } = await getI18n();
  const companyId = user.companyId ?? 1;
  const { id, row } = await params;
  const v = await db.structureVersion.findFirst({ where: { id: Number(id) || 0, companyId, status: 'DRAFT' } });
  if (!v) notFound();
  const u = row === 'new' ? null : await db.unitVersion.findFirst({ where: { id: Number(row) || 0, versionId: v.id } });
  if (row !== 'new' && !u) notFound();
  const heads = await db.curationHead.findMany({ where: { companyId, active: true }, orderBy: { code: 'asc' }, include: { employee: { select: { fullName: true } } } });
  const [rows, types, segments, live] = await Promise.all([
    db.unitVersion.findMany({ where: { versionId: v.id }, orderBy: [{ level: 'asc' }, { name: 'asc' }] }),
    loadRefs(db, 'unitType', companyId),
    db.codeSegment.findMany({ where: { scheme: { companyId } }, orderBy: { position: 'asc' } }),
    // existing units that no draft row continues yet (one existing unit is continued once)
    db.orgUnit.findMany({ where: { companyId, deletedAt: null, unitVersions: { none: { versionId: v.id } } }, orderBy: [{ level: 'asc' }, { name: 'asc' }], include: { parent: true } }),
  ]);
  // a parent: any unit of the draft above level 3, not this one or below it
  const below = new Set<number>();
  if (u) { const add = (pid: number) => { below.add(pid); rows.filter((r) => r.parentRowId === pid).forEach((r) => add(r.id)); }; add(u.id); }
  const path = (r: (typeof rows)[number]) => { const out: string[] = []; for (let x: (typeof rows)[number] | undefined = r; x; x = rows.find((y) => y.id === x!.parentRowId)) out.unshift(x.name); return out.join(' › '); };
  const parents = rows.filter((r) => r.level < MAX_LEVEL && !below.has(r.id));

  return (
    <>
      <PageHeader title={u ? t('Edit draft unit') : t('Add unit to the draft')} subtitle={v.name}>
        <Link href={`/structures/versions/${v.id}`} className="btn">← {t('Back to the draft')}</Link>
      </PageHeader>
      <Notice tone="blue">{t('Saved in the draft only: the active structure does not change. The coding level is the place in the company code scheme, not the grading type.')}</Notice>
      <Card>
        <ActionForm action={saveUnitRowAction} hidden={{ versionId: v.id, ...(u ? { id: u.id } : {}) }} keepValues className="max-w-2xl space-y-3">
          <Field label={t('Name')}><input name="name" required defaultValue={u?.name ?? ''} className="input" /></Field>
          <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={u?.nameEn ?? ''} className="input" /></Field>
          <Field label={t('Parent unit')} hint={t('Empty = a top unit (an independent unit or a department; no curation is made up).')}>
            <select name="parentRowId" defaultValue={u?.parentRowId ?? ''} className="input">
              <option value="">{t('— top unit —')}</option>
              {parents.map((p) => <option key={p.id} value={p.id}>{path(p)}{p.code ? ` (${p.code})` : ''}</option>)}
            </select>
          </Field>
          <Field label={t('Organisational unit type')}>
            <select name="unitTypeId" required defaultValue={u?.unitTypeId ?? ''} className="input">
              <option value="">{t('— choose —')}</option>
              {types.filter((x) => x.active || x.id === u?.unitTypeId).map((x) => <option key={x.id} value={x.id}>{x.nameAz}{x.active ? '' : ` (${t('inactive')})`}</option>)}
            </select>
          </Field>
          <Field label={t('Coding level')} hint={t('Optional. The code of the level is given in a later step.')}>
            <select name="segmentId" defaultValue={u?.segmentId ?? ''} className="input">
              <option value="">{t('— not set —')}</option>
              {segments.filter((s) => s.active || s.id === u?.segmentId).map((s) => <option key={s.id} value={s.id}>{s.nameAz} ({s.code})</option>)}
            </select>
          </Field>
          <Field label={t('Curation')} hint={t('For the KK of the codes on the effective date. "Inherited" = its parent unit, or the curation assignment of an existing unit on that date; a new unit at the top must have a decision.')}>
            <select name="curation" defaultValue={u?.noCuration ? 'NONE' : u?.curationHeadId ? String(u.curationHeadId) : 'INHERIT'} className="input">
              <option value="INHERIT">{t('— inherited —')}</option>
              <option value="NONE">{t('No curation (KK 00)')}</option>
              {heads.map((h) => <option key={h.id} value={h.id}>{h.code} · {h.employee.fullName}</option>)}
            </select>
          </Field>
          <Field label={t('External key')} hint={t('The key of this unit in an import file (e.g. the Visio shape ID).')}><input name="externalRef" defaultValue={u?.externalRef ?? ''} className="input" /></Field>
          {(!u || u.orgUnitId === null) ? (
            <Field label={t('Continues an existing unit')} hint={t('Only when this unit IS an existing one in the new structure. Never matched by its name; same names are told apart by path and code.')}>
              <select name="orgUnitId" defaultValue="" className="input">
                <option value="">{t('— no, a new unit —')}</option>
                {live.map((l) => <option key={l.id} value={l.id}>{l.code ?? `#${l.id}`} · {l.parent ? `${l.parent.name} › ` : ''}{l.name}</option>)}
              </select>
            </Field>
          ) : <p className="text-sm text-slate-600">{t('Continues the existing unit {code}.', { code: u.code ?? `#${u.orgUnitId}` })}</p>}
          <SubmitButton>{t('Save in the draft')}</SubmitButton>
        </ActionForm>
      </Card>
    </>
  );
}
