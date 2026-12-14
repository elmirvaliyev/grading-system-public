import { db } from '@/server/db';
import { getI18n } from '@/i18n/server';
import { SYSTEM_LOOKUPS } from '@/core/lookups';
import { Field } from '@/components/action-form';
import { Badge } from '@/components/ui';
import { fmtDate } from '@/lib/format';
import { CompetencyPositionsField } from '@/components/competency-link';
import type { PositionChoice } from '@/core/competencies';

/** Status of a profile or scale version. */
export async function VersionBadge({ status }: { status: string }) {
  const { t } = await getI18n();
  const map: Record<string, [string, 'green' | 'amber' | 'slate' | 'red']> = { DRAFT: ['Draft', 'amber'], ACTIVE: ['Active', 'green'], ARCHIVED: ['Replaced', 'slate'], DISCARDED: ['Discarded', 'slate'] };
  const [label, tone] = map[status] ?? [status, 'slate'];
  return <Badge tone={tone}>{t(label)}</Badge>;
}

export const range = (from: Date | null, to: Date | null) => (from ? `${fmtDate(from)} — ${to ? fmtDate(to) : '…'}` : '—');

/** Choices of the competency form: active categories (and the record's own) and the scales that can be used. */
export async function competencyChoices(companyId: number, current?: { categoryId: number | null; scaleId: number } | null) {
  const [categories, scales] = await Promise.all([
    db.lookupValue.findMany({ where: { type: { code: SYSTEM_LOOKUPS.COMPETENCY_CATEGORY }, OR: [{ active: true }, ...(current?.categoryId ? [{ id: current.categoryId }] : [])] }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
    db.competencyScale.findMany({ where: { companyId, OR: [{ active: true, versions: { some: { status: 'ACTIVE' } } }, ...(current ? [{ id: current.scaleId }] : [])] }, orderBy: [{ isSystem: 'desc' }, { code: 'asc' }] }),
  ]);
  return { categories, scales };
}

export async function CompetencyFields({ c, choices, scaleFixed, positions }: {
  c?: { code: string; nameAz: string; nameEn: string; descriptionAz: string | null; descriptionEn: string | null; categoryId: number | null; scaleId: number; active: boolean } | null;
  choices: Awaited<ReturnType<typeof competencyChoices>>; scaleFixed?: boolean;
  /** the positions field, for whom may link (profile rights): the current links in an edit */
  positions?: { competencyId?: number; existing?: PositionChoice[]; existingTotal?: number } | null;
}) {
  const { t, locale } = await getI18n();
  return (
    <>
      <Field label={t('Code')} hint={c ? t('The code cannot be changed.') : t('Issued by the system when the competency is saved (SR000001, SR000002, …); it does not change afterwards.')}>
        <input value={c?.code ?? t('Issued automatically')} readOnly aria-readonly className="input bg-slate-50 font-mono text-slate-600" data-competency-code={c?.code ?? 'auto'} />
      </Field>
      <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={c?.nameAz ?? ''} required className="input" /></Field>
      <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={c?.nameEn ?? ''} required className="input" /></Field>
      <Field label={t('Description (AZ)')}><textarea name="descriptionAz" defaultValue={c?.descriptionAz ?? ''} rows={2} className="input" /></Field>
      <Field label={t('Description (EN)')}><textarea name="descriptionEn" defaultValue={c?.descriptionEn ?? ''} rows={2} className="input" /></Field>
      <Field label={t('Category')} hint={t('Values of the "Competency category" lookup list.')}>
        <select name="categoryId" defaultValue={c?.categoryId ?? ''} className="input">
          <option value="">{t('— none —')}</option>
          {choices.categories.map((v) => <option key={v.id} value={v.id}>{locale === 'az' ? v.labelAz : v.labelEn}{v.active ? '' : ` (${t('inactive')})`}</option>)}
        </select>
      </Field>
      <Field label={t('Scale')} hint={scaleFixed ? t('Fixed: the competency is used in a profile. A competency on another scale is a new competency.') : undefined}>
        <select name="scaleId" defaultValue={c?.scaleId ?? choices.scales[0]?.id ?? ''} className="input" required disabled={scaleFixed}>
          {choices.scales.map((s) => <option key={s.id} value={s.id}>{locale === 'az' ? s.nameAz : s.nameEn} ({s.code})</option>)}
        </select>
        {scaleFixed && c && <input type="hidden" name="scaleId" value={c.scaleId} />}
      </Field>
      {c && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={c.active} /> {t('Active')}</label>}
      {positions && <CompetencyPositionsField {...positions} />}
    </>
  );
}

/** The work status of a competency assessment. */
export async function AssessmentBadge({ status }: { status: string }) {
  const { t } = await getI18n();
  const map: Record<string, [string, 'green' | 'amber' | 'slate' | 'red' | 'blue']> = {
    DRAFT: ['Draft', 'amber'], SUBMITTED: ['Submitted', 'blue'], RETURNED: ['Returned for correction', 'red'], COMPLETED: ['Review complete', 'green'], PUBLISHED: ['Published', 'green'], CANCELLED: ['Cancelled', 'slate'],
  };
  const [label, tone] = map[status] ?? [status, 'slate'];
  return <span data-assessment-status={status}><Badge tone={tone}>{t(label)}</Badge></span>;
}

/** The management status of a competency period (apart from the work status of its assessments). */
export async function PeriodBadge({ status }: { status: string }) {
  const { t } = await getI18n();
  const map: Record<string, [string, 'green' | 'amber' | 'slate']> = { DRAFT: ['Draft', 'amber'], ACTIVE: ['Active', 'green'], CLOSED: ['Closed', 'slate'], ARCHIVED: ['Archived', 'slate'] };
  const [label, tone] = map[status] ?? [status, 'slate'];
  return <span data-period-status={status}><Badge tone={tone}>{t(label)}</Badge></span>;
}

/**
 * What the snapshot of an assessment is and is not (G2 limitation, docs/12 §7.3): shown wherever archived results are,
 * so the recorded position and structure are never read as the approved structure of the reference date.
 */
export async function SnapshotNote() {
  const { t } = await getI18n();
  return (
    <p className="mb-3 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600" data-snapshot-note>
      {t('Position, PCODE and structure path are as recorded when each assessment was created — not the approved structure of the reference date. The rater was proposed from the position’s current reports-to link at that time (that link keeps no history). Today’s names, codes, structure and profiles do not change the archive.')}
    </p>
  );
}
