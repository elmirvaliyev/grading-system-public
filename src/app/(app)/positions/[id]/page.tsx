import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db, num, numOrNull } from '@/server/db';
import { allowed, canEdit, requireAccess } from '@/server/auth';
import { COMPETENCY_PROFILES, CORE_POSITIONS, moduleRes } from '@/platform/permissions';
import { mayOpen } from '@/server/dashboard';
import { inScope } from '@/server/scope';
import { getActiveVersion, loadModel } from '@/server/model-repo';
import { attributeMatcher } from '@/core/model-match';
import { getI18n } from '@/i18n/server';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { ActiveBadge, DeleteButton, ToggleActive } from '@/components/manage';
import { Card, GradeBadge, PageHeader, StatusBadge } from '@/components/ui';
import { fmtDate, fmtMoney, fmtScore } from '@/lib/format';
import { savePositionAction } from '@/app/actions/positions';
import { SearchSelect } from '@/components/search-select';
import { UnitChainSelect } from '@/components/unit-chain-select';
import { NewPositionStructure } from '@/components/pcode-preview';
import { isIssued, previewByUnit } from '@/core/position-codes';
import { KEEP_UNLINKED, loadRefs, type RefRow } from '@/core/reference-rules';
import { deletePositionAction, togglePositionAction } from '@/app/actions/manage';

export default async function PositionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { user, scope } = await requireAccess();
  const { t, locale } = await getI18n();
  const isNew = id === 'new';
  // the position is Core HR data; its grading results and evaluation need the grading permission (B1)
  const [seeGrading, mayCreate, mayEdit, mayDelete] = await Promise.all([allowed(moduleRes('grading'), 'VIEW'), allowed(CORE_POSITIONS, 'CREATE', 'core'), allowed(CORE_POSITIONS, 'EDIT', 'core'), allowed(CORE_POSITIONS, 'DELETE', 'core')]);
  if (isNew && !(canEdit(user.role) && mayCreate)) notFound();
  // the competency profile (G1) is a domain of its own: the link is shown only to whom may open that page
  const seeProfile = !isNew && (await mayOpen(user, '/competencies/profiles')) && (await allowed(COMPETENCY_PROFILES, 'VIEW', 'competency'));
  const p = isNew ? null : await db.position.findUnique({
    where: { id: Number(id) || 0 },
    include: { unit1: true, unit2: true, unit3: true, reportsTo: true, orgUnit: true, jobFamilyRef: true, jobCategoryRef: true, assessments: { include: { result: true, modelVersion: true }, orderBy: { modelVersionId: 'desc' } } },
  });
  // a position outside the user's structures does not exist for them, whatever id the URL carries
  if (!isNew && (!p || !inScope(scope, p))) notFound();
  const active = await getActiveVersion();
  // how the active model scores a key: the engine's own index and comparison (B4.2, src/core/model-match.ts)
  const activeModel = active && seeGrading ? await loadModel(active.id) : null;
  // structure choices (B2): existing units of the company, within the user's scope, plus the units
  // the position already sits on (also when inactive or outside the scope, so they are shown as they are)
  const current = { unit1Id: p?.unit1Id ?? null, unit2Id: p?.unit2Id ?? null, unit3Id: p?.unit3Id ?? null };
  const currentIds = [current.unit1Id, current.unit2Id, current.unit3Id].filter((x): x is number => x !== null);
  const unitRows = await db.orgUnit.findMany({
    // (no `{}` inside OR: Prisma drops an empty branch, which would leave only the current chain)
    where: { companyId: user.companyId ?? 1, deletedAt: null, ...(scope ? { id: { in: [...new Set([...scope.unitIds, ...currentIds])] } } : {}) },
    orderBy: [{ level: 'asc' }, { name: 'asc' }, { id: 'asc' }],
    select: { id: true, parentId: true, level: true, name: true, type: true, code: true, active: true },
  });
  const readOnly = !canEdit(user.role) || (isNew ? !mayCreate : !mayEdit);
  // PCODE (B4.5): a new position gets it from the server; the form shows a preview that reserves nothing
  const pcodePreview = isNew && !readOnly ? await previewByUnit(user.companyId ?? 1, unitRows.map((u) => u.id)) : null;
  const issued = p ? await isIssued(db, p.id) : false;
  // job family and category: the company's entries — the active ones, plus the one the position has (B4.1);
  // new entries are added on the Lookups page, never typed in here
  const companyId = p?.companyId ?? user.companyId ?? 1;
  const [allFamilies, allCategories] = await Promise.all([loadRefs(db, 'family', companyId), loadRefs(db, 'category', companyId)]);
  const families = allFamilies.filter((r) => r.active || r.id === p?.jobFamilyId);
  const categories = allCategories.filter((r) => r.active || r.id === p?.jobCategoryId);
  // the hint says what the calculation will do with the entry's KEY: no option (the engine scores 0),
  // or an option whose coefficient is 0; nothing when the active model does not score the attribute
  const refSelect = (name: string, label: string, rows: RefRow[], currentId: number | null | undefined, currentText: string | undefined, attr: 'job_family' | 'position_category') => {
    const match = attributeMatcher(activeModel, attr);
    const hint = (r: RefRow) => { const m = match(r.gradingKey); return m.kind === 'NO_OPTION' ? ` — ${t('no option in the active model, the engine scores this indicator 0')}` : m.kind === 'MATCHED' && m.coefficient === 0 ? ` — ${t('coefficient 0 in the active model')}` : ''; };
    const text = (r: RefRow) => `${(locale === 'en' && r.nameEn) || r.nameAz}${r.active ? '' : ` (${t('inactive')})`}${hint(r)}`;
    return (
      <div>
        <label className="label" htmlFor={name}>{t(label)}</label>
        <select id={name} name={name} defaultValue={currentId ?? (currentText ? KEEP_UNLINKED : '')} disabled={readOnly} className="input" data-ref-select={name}>
          <option value="">{t('— none —')}</option>
          {!currentId && currentText && <option value={KEEP_UNLINKED}>{t('{value} (not linked to the list)', { value: currentText })}</option>}
          {rows.map((r) => <option key={r.id} value={r.id}>{text(r)}</option>)}
        </select>
      </div>
    );
  };

  const field = (name: string, label: string, value: string | number | null | undefined, opts: { list?: string; type?: string; required?: boolean } = {}) => (
    <div>
      <label className="label" htmlFor={name}>{t(label)}</label>
      <input id={name} name={name} defaultValue={value ?? ''} list={opts.list} type={opts.type ?? 'text'} required={opts.required} disabled={readOnly} className="input" />
    </div>
  );

  return (
    <>
      <PageHeader title={isNew ? t('New position') : p!.titleDetail || p!.title} subtitle={isNew ? t('Create the position, then evaluate it') : `Pcode ${p!.pcode}`}>
        <Link href="/positions" className="btn">← {t('Positions')}</Link>
        {seeProfile && <Link href={`/competencies/profiles/${p!.id}`} className="btn" data-position-competency-profile>{t('Competency profile')}</Link>}
        {!isNew && seeGrading && <Link href={`/evaluation/${p!.id}`} className="btn btn-primary">{readOnly ? t('View evaluation') : t('Evaluate')}</Link>}
      </PageHeader>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card title={t('Position details')} className="xl:col-span-2" action={!isNew && <ActiveBadge active={p!.active} />}>
          <ActionForm action={savePositionAction} hidden={{ id: p?.id ?? '' }} keepValues>
            <div className="grid gap-3 md:grid-cols-3">
              {p && (issued
                ? <div><label className="label" htmlFor="pcode">{t('Pcode')}</label><input id="pcode" className="input font-mono" disabled defaultValue={p.pcode} /><p className="mt-1 text-xs text-slate-500" data-pcode-issued>{t('Issued automatically; it does not change with the name or the headcount.')}</p></div>
                : field('pcode', 'Pcode (unique)', p.pcode, { required: true }))}
              {field('title', 'Position title', p?.title, { required: true })}
              {field('titleDetail', 'Detailed title', p?.titleDetail)}
              {field('titleEn', 'Position title (EN)', p?.titleEn)}
              {field('approvedHeadcount', 'Approved headcount', p?.approvedHeadcount, { type: 'number' })}
              {field('externalRef', 'External key', p?.externalRef)}
              <div>
                <label className="label">{t('Reports to (position)')}</label>
                {readOnly ? <input className="input" disabled defaultValue={p?.reportsTo ? `${p.reportsTo.pcode} · ${p.reportsTo.title}` : ''} />
                  : <SearchSelect name="reportsToId" source="positions" initial={p?.reportsTo ? { value: String(p.reportsTo.id), label: `${p.reportsTo.pcode} · ${p.reportsTo.titleDetail || p.reportsTo.title}` } : null} />}
              </div>
              {pcodePreview
                ? <NewPositionStructure units={unitRows} initial={current} preview={pcodePreview.out} general={pcodePreview.general} setupLink={user.role === 'ADMIN'} />
                : <UnitChainSelect units={unitRows} initial={current} disabled={readOnly || issued} />}
              {issued && !readOnly && (['unit1Id', 'unit2Id', 'unit3Id'] as const).map((k) => <input key={k} type="hidden" name={k} value={current[k] ?? ''} />)}
              {issued && !readOnly && <p className="text-xs text-slate-500 md:col-span-3">{t('The structure of a position with an automatic PCODE is fixed: moving it (a new code, the old one kept in the history) is not available yet.')}</p>}
              <p className="text-xs text-slate-500 md:col-span-3" data-structure-hint>{t('Choose existing units only. New units are created on the Organisational Structure page. Structure types feed the hierarchy indicator.')}</p>
              {field('categoryL1', 'Category — level 1', p?.categoryL1)}
              {field('categoryL2', 'Category — level 2', p?.categoryL2)}
              {refSelect('jobCategoryId', 'Position category (scored)', categories, p?.jobCategoryId, p?.positionCategory, 'position_category')}
              {field('jobFamilyGroup', 'Job family group', p?.jobFamilyGroup)}
              {refSelect('jobFamilyId', 'Job family (scored)', families, p?.jobFamilyId, p?.jobFamily, 'job_family')}
              <p className="self-end pb-2 text-xs text-slate-500" data-ref-hint>{t('New job families and categories are added on the Lookups page.')}</p>
              {field('headcount', 'Headcount', p?.headcount ?? 1, { type: 'number', required: true })}
              {field('currentBudget', 'Current monthly budget (all employees)', p ? num(p.currentBudget) : '')}
              <div />
              {field('marketMin', 'Market salary — min', numOrNull(p?.marketMin))}
              {field('marketMax', 'Market salary — max', numOrNull(p?.marketMax))}
              <input type="hidden" name="active" value={p?.active === false ? '' : 'on'} />
            </div>
            {p && (
              <p className="mt-3 text-xs text-slate-500" data-position-core>
                {t('Master data')}: {t('Organisational unit')} <b>{p.orgUnit?.code ?? '—'}</b> · {t('Job family')} <b>{p.jobFamilyRef?.code ?? '—'}</b> · {t('Job category')} <b>{p.jobCategoryRef?.code ?? '—'}</b>
              </p>
            )}
            {!readOnly && (
              <div className="mt-4 flex gap-2">
                <SubmitButton>{t('Save')}</SubmitButton>
                <Link href="/positions" className="btn">{t('Cancel')}</Link>
              </div>
            )}
          </ActionForm>
          {!isNew && !readOnly && (
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
              <ToggleActive action={togglePositionAction} hidden={{ id: p!.id }} active={p!.active} what={p!.pcode}
                effect={t('An inactive position leaves the grading population: grade thresholds follow the highest score, so other positions may change grade. Its history is kept.')} />
              {mayDelete && <DeleteButton action={deletePositionAction} hidden={{ id: p!.id }} what={p!.pcode}
                note={p!.assessments.length ? t('This position has evaluations, so the system will refuse; deactivate it instead.') : undefined} />}
            </div>
          )}
        </Card>

        {!isNew && seeGrading && (
          <Card title={t('Assessment history')} pad={false}>
            {p!.assessments.length === 0 ? <p className="p-4 text-sm text-slate-500">{t('Not evaluated yet.')}</p> : (
              <table className="tbl">
                <thead><tr><th>{t('Model version')}</th><th className="num">{t('Score')}</th><th>{t('Grade')}</th><th className="num">{t('Midpoint')}</th></tr></thead>
                <tbody>
                  {p!.assessments.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <Link href={`/grading/${a.id}`} className="font-medium text-brand-700 hover:underline">{a.modelVersion.name}</Link>
                        <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-500"><StatusBadge status={a.modelVersion.status} />{fmtDate(a.modelVersion.effectiveFrom)} → {fmtDate(a.modelVersion.effectiveTo)}</div>
                      </td>
                      <td className="num">{fmtScore(a.result?.totalScore)}</td>
                      <td><GradeBadge grade={a.result?.grade} /></td>
                      <td className="num">{fmtMoney(a.result?.salaryMid)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
