import Link from 'next/link';
import { notFound } from 'next/navigation';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { businessToday } from '@/core/business-day';
import { loadModel, modelProblems } from '@/server/model-repo';
import { getGradeStructure } from '@/server/views';
import { latestEvaluatedPeriod } from '@/server/periods';
import { getI18n } from '@/i18n/server';
import { localized } from '@/i18n/core';
import { buildGradeTable, compileModel, REQUIRED_FORMULAS } from '@/engine/engine';
import { referencedNames } from '@/engine/expression';
import { POSITION_ATTRIBUTES } from '@/engine/types';
import { ActionForm, ConfirmButton, EditDialog, Field, SubmitButton } from '@/components/action-form';
import { ActiveBadge, DeleteButton, LabelsDialog, ToggleActive } from '@/components/manage';
import { GradeTableEditor, GradeNamesEditor } from '@/components/grade-table-editor';
import { Badge, Card, Notice, PageHeader, StatusBadge, Tabs } from '@/components/ui';
import { fmtCoef, fmtDate, fmtMoney, fmtPct, fmtScore } from '@/lib/format';
import * as A from '@/app/actions/admin';
import * as M from '@/app/actions/manage';

const TABS: [string, string][] = [
  ['overview', 'Overview'], ['factors', 'Factors & indicators'], ['options', 'Scoring options'], ['parameters', 'Calculation parameters'],
  ['formulas', 'Formulas'], ['grades', 'Grade configuration'], ['salary', 'Salary structure'],
];
const SOURCES: [string, string][] = [['ANSWER', 'Answer chosen by the evaluator'], ['ATTRIBUTE', 'Position attribute lookup'], ['FORMULA', 'Rule (formula)']];

export default async function ModelPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; f?: string }> }) {
  const me = await requireUser('ADMIN');
  const today = await businessToday(me.companyId ?? 1); // the form proposes the company's business day
  const { t, locale } = await getI18n();
  const { id } = await params;
  const { tab = 'overview', f: selected } = await searchParams;
  const version = await db.modelVersion.findUnique({ where: { id: Number(id) || 0 } });
  if (!version) notFound();
  const editable = version.status === 'DRAFT';
  const model = await loadModel(version.id);
  const rows = await db.factor.findMany({ where: { modelVersionId: version.id }, include: { options: { orderBy: { sortOrder: 'asc' } } } });
  const base = `/admin/models/${version.id}`;
  const hidden = { versionId: version.id };
  const problems = modelProblems(model);
  const totalPoint = Number(model.parameters.find((p) => p.code === 'total_point')?.value ?? 0);
  const sourceLabel = (s: string | null) => t(SOURCES.find(([k]) => k === (s ?? 'ANSWER'))![1]);

  // factor tree in display order with depth and computed points
  type Row = (typeof rows)[number];
  const tree: { f: Row; depth: number; points: number; weight: number }[] = [];
  const walk = (parent: string | null, depth: number, parentPoints: number) => {
    rows.filter((x) => x.parentCode === parent).sort((a, b) => a.sortOrder - b.sortOrder).forEach((x) => {
      const weight = Number(x.weight), points = parentPoints * weight;
      tree.push({ f: x, depth, points, weight });
      walk(x.code, depth + 1, points);
    });
  };
  walk(null, 0, totalPoint);
  const name = (x: { name: string; nameAz?: string | null; nameEn?: string | null }) => localized(x, locale);
  const groups = rows.filter((x) => x.kind === 'GROUP');
  const weightSum = (code: string) => rows.filter((x) => x.parentCode === code && x.active).reduce((s, x) => s + Number(x.weight), 0);
  const offBalance = groups.filter((g) => g.active && rows.some((x) => x.parentCode === g.code && x.active) && Math.abs(weightSum(g.code) - 1) > 1e-9);
  const indicators = tree.filter((x) => x.f.kind === 'INDICATOR');

  const nameFields = (az?: string | null, en?: string | null) => (
    <div className="grid grid-cols-2 gap-3">
      <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={az ?? ''} className="input" /></Field>
      <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={en ?? ''} className="input" /></Field>
    </div>
  );

  return (
    <>
      <PageHeader title={version.name} subtitle={<span className="flex items-center gap-2"><StatusBadge status={version.status} />v{version.versionNo} · {t('effective {from} → {to}', { from: fmtDate(version.effectiveFrom), to: fmtDate(version.effectiveTo) })}</span>}>
        <Link href="/admin" className="btn">← {t('Model versions')}</Link>
        <Link href={`/what-if?s=${version.id}`} className="btn">{t('Simulate in What-If')}</Link>
      </PageHeader>
      {!editable && (
        <Notice>
          {t('This version is {status} and its rules are read-only, so results calculated with it stay reproducible. Display names (AZ/EN) can still be edited. To change rules, create a draft copy, edit and test it, then activate it.', { status: t(version.status === 'ACTIVE' ? 'active' : 'archived') })}{' '}
          <Link href="/admin" className="underline">{t('Create a draft copy')}</Link>
        </Notice>
      )}
      {problems.length > 0 && <Notice tone="red"><b>{t('This model cannot be activated yet:')}</b> {problems.join('; ')}</Notice>}
      {offBalance.length > 0 && <Notice>{t('Weights do not add up to 100% in: {list}. The model still calculates, but the maximum score will not equal {total}.', { list: offBalance.map((g) => `${name(g)} (${fmtPct(weightSum(g.code), 2)})`).join(', '), total: totalPoint })}</Notice>}
      <Tabs tabs={TABS} current={tab} basePath={base} />

      {tab === 'overview' && <Overview />}
      {tab === 'factors' && <Factors />}
      {tab === 'options' && <Options />}
      {tab === 'parameters' && <Parameters />}
      {tab === 'formulas' && <Formulas />}
      {tab === 'grades' && <Grades />}
      {tab === 'salary' && <Salary />}
    </>
  );

  async function Overview() {
    const assessments = await db.assessment.count({ where: { modelVersionId: version!.id } });
    return (
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title={t('Version')} action={editable && (
          <EditDialog action={A.updateVersionAction} hidden={hidden} title={t('Edit version')} label={t('Edit')}>
            <Field label={t('Name')}><input name="name" defaultValue={version!.name} required className="input" /></Field>
            <Field label={t('Grade determination')}>
              <select name="gradeMethod" defaultValue={version!.gradeMethod} className="input"><option value="FORMULA">{t('Formula (thresholds follow the population)')}</option><option value="FIXED">{t('Fixed boundaries table')}</option></select>
            </Field>
            <Field label={t('Salary ranges')}>
              <select name="salaryMethod" defaultValue={version!.salaryMethod} className="input"><option value="FORMULA">{t('Formula')}</option><option value="MANUAL">{t('Manual table')}</option></select>
            </Field>
            <Field label={t('Notes')}><textarea name="notes" defaultValue={version!.notes ?? ''} rows={3} className="input" /></Field>
          </EditDialog>
        )}>
          <dl className="grid grid-cols-[12rem_1fr] gap-y-1.5 text-sm text-slate-700">
            <dt className="text-slate-500">{t('Name')}</dt><dd className="font-medium">{version!.name}</dd>
            <dt className="text-slate-500">{t('Grade determination')}</dt><dd>{version!.gradeMethod === 'FORMULA' ? t('Formula (thresholds follow the population)') : t('Fixed boundaries table')}</dd>
            <dt className="text-slate-500">{t('Salary ranges')}</dt><dd>{version!.salaryMethod === 'FORMULA' ? t('Formula') : t('Manual table')}</dd>
            <dt className="text-slate-500">{t('Notes')}</dt><dd className="whitespace-pre-wrap">{version!.notes || '—'}</dd>
            <dt className="text-slate-500">{t('Created')}</dt><dd>{fmtDate(version!.createdAt)} · {version!.createdBy ?? '—'}</dd>
            <dt className="text-slate-500">{t('Activated')}</dt><dd>{fmtDate(version!.activatedAt)}</dd>
            <dt className="text-slate-500">{t('Assessments stored')}</dt><dd>{assessments}</dd>
            <dt className="text-slate-500">{t('Indicators / options')}</dt><dd>{indicators.length} / {rows.reduce((s, r) => s + r.options.length, 0)}</dd>
          </dl>
        </Card>
        <Card title={t('Lifecycle')}>
          {version!.status === 'DRAFT' && (
            <>
              <p className="mb-3 text-sm text-slate-600">{t('Activating makes this the model for all new calculations from the effective date. The current active version is closed the day before and archived; every position is re-evaluated under this version as a new assessment. Historical results are not changed.')}</p>
              <EditDialog action={A.activateVersionAction} hidden={hidden} title={t('Activate version')} label={t('Activate')} className="btn btn-primary" submitLabel={t('Activate')}>
                <p className="text-sm text-slate-700">{t('Activate "{name}" and re-evaluate all positions under it?', { name: version!.name })}</p>
                <Field label={t('Effective from')}><input type="date" name="effectiveFrom" required defaultValue={today} className="input" /></Field>
              </EditDialog>
              <div className="mt-4 border-t border-slate-100 pt-3">
                <DeleteButton action={A.deleteDraftAction} hidden={hidden} what={version!.name} />
              </div>
            </>
          )}
          {version!.status === 'ACTIVE' && (
            <>
              <p className="mb-3 text-sm text-slate-600">{t('This is the active model. It is replaced automatically when another version is activated. Deactivating it without a replacement leaves the system with no active model: results stay visible, but evaluations cannot be saved.')}</p>
              <ConfirmButton action={A.deactivateVersionAction} hidden={hidden} className="btn btn-danger" confirmLabel={t('Deactivate')} message={t('Deactivate the active model? Evaluations cannot be saved until another version is activated.')}>{t('Deactivate')}</ConfirmButton>
            </>
          )}
          {version!.status === 'ARCHIVED' && <p className="text-sm text-slate-600">{t('Archived versions keep their rules and results for reference and cannot be deleted. To reuse these rules, create a draft copy from the version list.')}</p>}
        </Card>
      </div>
    );
  }

  function Factors() {
    return (
      <Card pad={false} title={t('Factors & indicators')} action={editable && (
        <EditDialog action={A.saveFactorAction} hidden={{ ...hidden, active: 'on', sourceType: 'ANSWER' }} title={t('Add a factor or indicator')} label={t('Add')} className="btn btn-primary btn-sm" wide>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('Type')}><select name="kind" className="input"><option value="INDICATOR">{t('Indicator')}</option><option value="GROUP">{t('Group')}</option></select></Field>
            <Field label={t('Code (a–z, 0–9, _)')}><input name="code" required className="input font-mono" placeholder="leadership_experience" /></Field>
            <Field label={t('Canonical name')}><input name="name" required className="input" /></Field>
            <Field label={t('Parent group')}><select name="parentCode" className="input">{groups.map((g) => <option key={g.code} value={g.code}>{name(g)}</option>)}</select></Field>
            <Field label={t('Weight')} hint={t('Share of the parent group, e.g. 0.35 or 35%.')}><input name="weight" required className="input num" placeholder="0.10" /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('Calc order')}><input name="calcOrder" defaultValue={9} required className="input num" /></Field>
              <Field label={t('Display order')}><input name="sortOrder" defaultValue={tree.length + 1} required className="input num" /></Field>
            </div>
          </div>
          {nameFields()}
          <p className="text-xs text-slate-500">{t('A new indicator starts as “answer chosen by the evaluator”; add its scoring options afterwards and rebalance the sibling weights.')}</p>
        </EditDialog>
      )}>
        <p className="px-4 pt-3 text-xs text-slate-500">{t('Weight is the share of the parent group. Max points = parent points × weight. Calc order is the order in which siblings are added up; display order is the order on screen.')}</p>
        <table className="tbl mt-2">
          <thead><tr><th>{t('Factor / indicator')}</th><th>{t('Code')}</th><th className="num">{t('Weight')}</th><th className="num">{t('Max points')}</th><th>{t('Value comes from')}</th><th className="num">{t('Calc order')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {tree.map(({ f, depth, points, weight }) => (
              <tr key={f.id} className={f.kind === 'GROUP' ? 'bg-slate-50' : ''}>
                <td style={{ paddingLeft: `${0.75 + depth * 1.1}rem` }}>
                  <span className={f.kind === 'GROUP' ? 'font-semibold' : ''}>{name(f)}</span>
                  {name(f) !== f.name && <div className="text-xs text-slate-400">{f.name}</div>}
                </td>
                <td className="font-mono text-xs">{f.code}</td>
                <td className="num">{fmtPct(weight, 2)}</td>
                <td className="num">{fmtScore(points)}</td>
                <td className="text-xs text-slate-600">{f.kind === 'GROUP' ? t('Sum of its parts') : sourceLabel(f.sourceType)}{f.attributeKey ? ` · ${f.attributeKey}` : ''}</td>
                <td className="num">{f.calcOrder}</td>
                <td><ActiveBadge active={f.active} /></td>
                <td className="whitespace-nowrap text-right">
                  <span className="inline-flex flex-wrap justify-end gap-1">
                    {f.kind === 'INDICATOR' && <Link href={`${base}?tab=options&f=${f.code}`} className="btn btn-sm">{t('View')} ({f.options.length})</Link>}
                    {editable ? (
                      <>
                        <EditDialog action={A.saveFactorAction} hidden={{ ...hidden, id: f.id, kind: f.kind }} title={t('Edit — {name}', { name: name(f) })} label={t('Edit')} wide>
                          <div className="grid grid-cols-2 gap-3">
                            <Field label={t('Canonical name')}><input name="name" defaultValue={f.name} required className="input" /></Field>
                            <Field label={t('Parent group')}>
                              <select name="parentCode" defaultValue={f.parentCode ?? ''} className="input" disabled={f.parentCode === null}>
                                {f.parentCode === null && <option value="">{t('(root)')}</option>}
                                {groups.filter((g) => g.code !== f.code).map((g) => <option key={g.code} value={g.code}>{name(g)}</option>)}
                              </select>
                            </Field>
                            <Field label={t('Weight')}><input name="weight" defaultValue={f.weight} required className="input num" /></Field>
                            <div className="grid grid-cols-2 gap-3">
                              <Field label={t('Calc order')}><input name="calcOrder" defaultValue={f.calcOrder} required className="input num" /></Field>
                              <Field label={t('Display order')}><input name="sortOrder" defaultValue={f.sortOrder} required className="input num" /></Field>
                            </div>
                          </div>
                          {nameFields(f.nameAz, f.nameEn)}
                          {f.kind === 'INDICATOR' && (
                            <>
                              <div className="grid grid-cols-2 gap-3">
                                <Field label={t('Value comes from')}><select name="sourceType" defaultValue={f.sourceType ?? 'ANSWER'} className="input">{SOURCES.map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}</select></Field>
                                <Field label={t('Position attribute')}><select name="attributeKey" defaultValue={f.attributeKey ?? ''} className="input"><option value="">—</option>{POSITION_ATTRIBUTES.map((a) => <option key={a}>{a}</option>)}</select></Field>
                              </div>
                              <Field label={t('Rule formula (only for “Rule”)')} hint={t('May use position attributes, parameters, IF/AND/OR/MIN/MAX and COEF("option label").')}>
                                <textarea name="formula" defaultValue={f.formula ?? ''} rows={3} className="input font-mono text-xs" />
                              </Field>
                            </>
                          )}
                          <Field label={t('Description')}><input name="description" defaultValue={f.description ?? ''} className="input" /></Field>
                          {f.active && <input type="hidden" name="active" value="on" />}
                        </EditDialog>
                        <ToggleActive action={M.toggleRuleItemAction} hidden={{ ...hidden, kind: 'factor', id: f.id }} active={f.active} what={name(f)} effect={t('An inactive factor scores nothing; sibling weights are not rebalanced.')} />
                        {f.parentCode !== null && <DeleteButton action={A.deleteFactorAction} hidden={{ ...hidden, id: f.id }} what={name(f)} />}
                      </>
                    ) : <LabelsDialog kind="factor" id={f.id} name={f.name} nameAz={f.nameAz} nameEn={f.nameEn} />}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    );
  }

  function Options() {
    const current = indicators.find((x) => x.f.code === selected) ?? indicators[0];
    if (!current) return <Notice>{t('This model has no indicators.')}</Notice>;
    const f = current.f;
    const hasGroups = f.options.some((o) => o.groupCode) || f.sourceType === 'ATTRIBUTE';
    const optionFields = (o?: (typeof f.options)[number]) => (
      <>
        <Field label={t('Canonical label')} hint={t('Stored answers are matched on this label, so renaming it does not re-map existing answers.')}><input name="label" defaultValue={o?.label ?? ''} required className="input" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('Label (AZ)')}><input name="labelAz" defaultValue={o?.labelAz ?? ''} className="input" /></Field>
          <Field label={t('Label (EN)')}><input name="labelEn" defaultValue={o?.labelEn ?? ''} className="input" /></Field>
          <Field label={t('Coefficient')} hint={t('0…1: share of the indicator points the option earns.')}><input name="coefficient" defaultValue={o?.coefficient ?? ''} required className="input num" /></Field>
          <Field label={t('Order')}><input name="sortOrder" defaultValue={o?.sortOrder ?? f.options.length + 1} required className="input num" /></Field>
          {hasGroups && <Field label={t('Group')}><input name="groupCode" defaultValue={o?.groupCode ?? ''} className="input" /></Field>}
        </div>
        <Field label={t('Description')}><input name="description" defaultValue={o?.description ?? ''} className="input" /></Field>
        {(o?.active ?? true) && <input type="hidden" name="active" value="on" />}
      </>
    );
    return (
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <Card pad={false}>
          <ul className="max-h-[70vh] overflow-y-auto py-1 text-sm">
            {indicators.map(({ f: x }) => (
              <li key={x.code}><Link href={`${base}?tab=options&f=${x.code}`} className={`flex justify-between gap-2 px-3 py-1.5 ${x.code === f.code ? 'bg-brand-50 font-medium text-brand-700' : 'text-slate-700 hover:bg-slate-50'}`}>
                <span className="truncate">{name(x)}</span><span className="text-xs tabular-nums text-slate-400">{x.options.length}</span></Link></li>
            ))}
          </ul>
        </Card>
        <Card pad={false} title={<>{name(f)} <span className="ml-2 text-xs font-normal text-slate-500">{sourceLabel(f.sourceType)} · {t('weight')} {fmtPct(current.weight, 2)} · {t('max {points} points', { points: fmtScore(current.points) })}</span></>}
          action={editable && (
            <EditDialog action={A.saveOptionAction} hidden={{ ...hidden, factorId: f.id }} title={t('Add option — {name}', { name: name(f) })} label={t('Add')} className="btn btn-primary btn-sm">{optionFields()}</EditDialog>
          )}>
          <table className="tbl">
            <thead><tr><th>{t('Label')}</th><th className="num">{t('Coefficient')}</th><th className="num">{t('Points')}</th>{hasGroups && <th>{t('Group')}</th>}<th className="num">{t('Order')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {f.options.map((o) => (
                <tr key={o.id}>
                  <td>{localized(o, locale)}{localized(o, locale) !== o.label && <div className="text-xs text-slate-400">{o.label}</div>}{o.description && <div className="max-w-md truncate text-xs text-slate-500" title={o.description}>{o.description}</div>}</td>
                  <td className="num">{fmtCoef(Number(o.coefficient))}</td>
                  <td className="num">{fmtCoef(Number(o.coefficient) * current.points)}</td>
                  {hasGroups && <td>{o.groupCode}</td>}
                  <td className="num">{o.sortOrder}</td>
                  <td><ActiveBadge active={o.active} /></td>
                  <td className="whitespace-nowrap text-right">
                    <span className="inline-flex gap-1">
                      {editable ? (
                        <>
                          <EditDialog action={A.saveOptionAction} hidden={{ ...hidden, factorId: f.id, id: o.id }} title={t('Edit option — {name}', { name: o.label })} label={t('Edit')}>{optionFields(o)}</EditDialog>
                          <ToggleActive action={M.toggleRuleItemAction} hidden={{ ...hidden, kind: 'option', id: o.id }} active={o.active} what={o.label} effect={t('An inactive option cannot be chosen, and answers that use it score 0.')} />
                          <DeleteButton action={A.deleteOptionAction} hidden={{ ...hidden, id: o.id }} what={o.label} />
                        </>
                      ) : <LabelsDialog kind="option" id={o.id} name={o.label} nameAz={o.labelAz} nameEn={o.labelEn} />}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    );
  }

  async function Parameters() {
    const params = await db.parameter.findMany({ where: { modelVersionId: version!.id }, orderBy: { id: 'asc' } });
    const usedBy = (code: string) => [
      ...model.formulas.filter((x) => referencedNames(x.expression).includes(code)).map((x) => x.code),
      ...model.factors.filter((x) => x.formula && referencedNames(x.formula).includes(code)).map((x) => x.code),
      ...(code === 'total_point' ? [t('factor tree')] : []),
    ];
    const fields = (p?: (typeof params)[number]) => (
      <>
        {!p && <Field label={t('Code')}><input name="code" required className="input font-mono" /></Field>}
        <Field label={t('Canonical name')}><input name="name" defaultValue={p?.name ?? ''} required className="input" /></Field>
        {nameFields(p?.nameAz, p?.nameEn)}
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('Value')} hint={t('Percent values can be typed as 0.03 or 3%.')}><input name="value" defaultValue={p?.value ?? ''} required className="input num" /></Field>
          <Field label={t('Type')}><select name="type" defaultValue={p?.type ?? 'number'} className="input"><option value="number">{t('Number')}</option><option value="percent">{t('Percent')}</option><option value="integer">{t('Integer')}</option><option value="text">{t('Text')}</option></select></Field>
        </div>
        <Field label={t('Used by')}><input name="usedBy" defaultValue={p?.usedBy ?? ''} className="input" /></Field>
        <Field label={t('Description')}><input name="description" defaultValue={p?.description ?? ''} className="input" /></Field>
        {(p?.active ?? true) && <input type="hidden" name="active" value="on" />}
      </>
    );
    return (
      <Card pad={false} title={t('Calculation parameters')} action={editable && <EditDialog action={A.saveParameterAction} hidden={hidden} title={t('Add a parameter')} label={t('Add')} className="btn btn-primary btn-sm">{fields()}</EditDialog>}>
        <table className="tbl">
          <thead><tr><th>{t('Parameter name')}</th><th>{t('Code')}</th><th className="num">{t('Current value')}</th><th>{t('Type')}</th><th>{t('Used by')}</th><th>{t('Description')}</th><th>{t('Effective from')}</th><th>{t('Effective to')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
          <tbody>
            {params.map((p) => {
              const refs = usedBy(p.code);
              return (
                <tr key={p.id}>
                  <td className="font-medium">{localized(p, locale)}</td>
                  <td className="font-mono text-xs">{p.code}</td>
                  <td className="num">{p.type === 'percent' ? fmtPct(p.value, 4) : p.value}</td>
                  <td className="text-xs">{t(p.type === 'percent' ? 'Percent' : p.type === 'integer' ? 'Integer' : p.type === 'text' ? 'Text' : 'Number')}</td>
                  <td className="text-xs text-slate-600">{refs.length ? refs.join(', ') : p.usedBy ?? '—'}</td>
                  <td className="max-w-xs text-xs text-slate-600">{p.description}</td>
                  <td className="whitespace-nowrap text-xs">{fmtDate(version!.effectiveFrom)}</td>
                  <td className="whitespace-nowrap text-xs">{fmtDate(version!.effectiveTo)}</td>
                  <td><ActiveBadge active={p.active} /></td>
                  <td className="whitespace-nowrap text-right">
                    <span className="inline-flex gap-1">
                      {editable ? (
                        <>
                          <EditDialog action={A.saveParameterAction} hidden={{ ...hidden, id: p.id }} title={t('Edit — {name}', { name: localized(p, locale) })} label={t('Edit')}>{fields(p)}</EditDialog>
                          <ToggleActive action={M.toggleRuleItemAction} hidden={{ ...hidden, kind: 'parameter', id: p.id }} active={p.active} what={localized(p, locale)} />
                          <DeleteButton action={M.deleteParameterAction} hidden={{ ...hidden, id: p.id }} what={localized(p, locale)} note={refs.length ? t('It is used by {list}, so the system will refuse.', { list: refs.join(', ') }) : undefined} />
                        </>
                      ) : <LabelsDialog kind="parameter" id={p.id} name={p.name} nameAz={p.nameAz} nameEn={p.nameEn} />}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="px-4 py-2 text-xs text-slate-500">{t('Parameters belong to the model version and take its effective dates.')}</p>
      </Card>
    );
  }

  async function Formulas() {
    const formulas = await db.formula.findMany({ where: { modelVersionId: version!.id }, orderBy: { sortOrder: 'asc' } });
    const required = (c: string) => (REQUIRED_FORMULAS as readonly string[]).includes(c);
    const fields = (x?: (typeof formulas)[number]) => (
      <>
        <div className="grid grid-cols-[6rem_1fr] gap-3">
          <Field label={t('Order')}><input name="sortOrder" defaultValue={x?.sortOrder ?? formulas.length + 1} required className="input num" /></Field>
          {x ? <Field label={t('Canonical name')}><input name="name" defaultValue={x.name} required className="input" /></Field>
            : <Field label={t('Code')}><input name="code" required className="input font-mono" /></Field>}
        </div>
        {!x && <Field label={t('Canonical name')}><input name="name" required className="input" /></Field>}
        {nameFields(x?.nameAz, x?.nameEn)}
        <Field label={t('Expression')}><textarea name="expression" defaultValue={x?.expression ?? ''} rows={3} required className="input font-mono text-xs" spellCheck={false} /></Field>
        <Field label={t('Description')}><input name="description" defaultValue={x?.description ?? ''} className="input" /></Field>
      </>
    );
    return (
      <>
        <Notice tone="blue">{t('These formulas build the grade and salary table, evaluated for every grade from 0 upward in the order shown. Each may use g (the grade), max_score (highest score in the population), any parameter, any column above it, and prev_<column> (the same column of the grade below). Functions: IF, AND, OR, NOT, MIN, MAX, SUM, ABS, ROUND. Anything else is rejected — no code can be executed.')}</Notice>
        <Card pad={false} title={t('Formulas')} action={editable && <EditDialog action={A.saveFormulaAction} hidden={hidden} title={t('Add a column')} label={t('Add')} className="btn btn-primary btn-sm" wide>{fields()}</EditDialog>}>
          <table className="tbl">
            <thead><tr><th className="num">{t('Order')}</th><th>{t('Column')}</th><th>{t('Expression')}</th><th>{t('Description')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {formulas.map((x) => (
                <tr key={x.id}>
                  <td className="num">{x.sortOrder}</td>
                  <td><div className="font-medium">{localized(x, locale)}</div><div className="font-mono text-xs text-slate-500">{x.code}{required(x.code) && <span className="ml-1 text-brand-700">({t('required')})</span>}</div></td>
                  <td className="font-mono text-xs">{x.expression}</td>
                  <td className="max-w-xs text-xs text-slate-600">{x.description}</td>
                  <td className="whitespace-nowrap text-right">
                    <span className="inline-flex gap-1">
                      {editable ? (
                        <>
                          <EditDialog action={A.saveFormulaAction} hidden={{ ...hidden, id: x.id }} title={t('Edit — {name}', { name: x.code })} label={t('Edit')} wide>{fields(x)}</EditDialog>
                          {!required(x.code) && <DeleteButton action={A.deleteFormulaAction} hidden={{ ...hidden, id: x.id }} what={x.code} />}
                        </>
                      ) : <LabelsDialog kind="formula" id={x.id} name={x.name} nameAz={x.nameAz} nameEn={x.nameEn} />}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </>
    );
  }

  /** The table this version would produce for the currently evaluated population. */
  async function preview() {
    // the population of the active period, else of the most recent closed one (as the freeze-table action)
    const period = await latestEvaluatedPeriod();
    const basis = period?.modelVersionId ? await db.modelVersion.findUnique({ where: { id: period.modelVersionId } }) : null;
    if (!period || !basis) return null;
    const bp = { ...period, modelVersionId: basis.id };
    const { maxScore } = await getGradeStructure(bp, null);
    try {
      return { maxScore, basis: basis.name, table: buildGradeTable(compileModel(model), maxScore) };
    } catch {
      return null;
    }
  }

  async function Grades() {
    const p = await preview();
    const labels = await db.gradeLabel.findMany({ where: { modelVersionId: version!.id } });
    const grades = [...new Set([...(p?.table.map((g) => g.grade) ?? []), ...model.gradeBoundaries.map((b) => b.grade), ...labels.map((l) => l.grade)])].sort((a, b) => b - a);
    return (
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title={t('Method')}>
          <p className="text-sm text-slate-700">
            {model.gradeMethod === 'FORMULA'
              ? t('This version determines grades by formula: {expr}. Thresholds move with the highest score in the population.', { expr: model.formulas.find((x) => x.code === 'score_min')?.expression ?? '' })
              : t('This version uses the fixed boundaries table: a position gets the highest grade whose minimum score does not exceed its score.')}
          </p>
          <p className="mt-2 text-xs text-slate-500">{t('Switch the method on the Overview tab. Fixed boundaries make grades independent of other positions.')}</p>
          {editable && (
            <div className="mt-4 border-t border-slate-100 pt-3">
              <p className="mb-2 text-sm text-slate-600">{t('Copy the thresholds the formula produces now into the fixed table and switch this draft to fixed boundaries.')}</p>
              <ConfirmButton action={A.freezeTableAction} hidden={{ ...hidden, what: 'grades' }} danger={false} message={t('Replace the fixed boundary table with the current calculated thresholds?')}>{t('Freeze current thresholds')}</ConfirmButton>
            </div>
          )}
          {p && (
            <div className="mt-4">
              <div className="mb-1 text-xs font-medium text-slate-500">{t('Thresholds this version produces now (highest score {max}, population of {basis})', { max: fmtScore(p.maxScore), basis: p.basis })}</div>
              <div className="max-h-72 overflow-y-auto rounded border border-slate-200">
                <table className="tbl"><thead><tr><th>{t('Grade')}</th><th className="num">{t('Minimum score')}</th></tr></thead>
                  <tbody>{[...p.table].sort((a, b) => b.grade - a.grade).map((g) => <tr key={g.grade}><td>{g.grade}</td><td className="num">{fmtCoef(g.scoreMin)}</td></tr>)}</tbody></table>
              </div>
            </div>
          )}
        </Card>
        <div className="space-y-4">
          <Card title={<>{t('Fixed grade boundaries')} {model.gradeMethod === 'FIXED' ? <Badge tone="green">{t('in use')}</Badge> : <Badge>{t('not in use — method is Formula')}</Badge>}</>}>
            <GradeTableEditor action={A.saveBoundariesAction} versionId={version!.id} editable={editable} fields={[{ key: 'minScore', label: 'Minimum score' }]}
              rows={model.gradeBoundaries.map((b) => ({ grade: b.grade, values: [b.minScore] }))} />
            <p className="mt-3 text-xs text-slate-500">{t('The maximum score of a grade is the minimum of the next grade. Changes apply after this version is activated; test them first in What-If.')}</p>
          </Card>
          <Card title={t('Grade names')}>
            <p className="mb-3 text-xs text-slate-500">{t('Optional display names per grade, in both languages. They are not used in any calculation and can be edited in every version.')}</p>
            <GradeNamesEditor versionId={version!.id} rows={grades.map((g) => { const l = labels.find((x) => x.grade === g); return { grade: g, nameAz: l?.nameAz ?? '', nameEn: l?.nameEn ?? '' }; })} />
          </Card>
        </div>
      </div>
    );
  }

  async function Salary() {
    const p = await preview();
    return (
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title={t('Method')}>
          <p className="text-sm text-slate-700">{model.salaryMethod === 'FORMULA' ? t('This version takes salary ranges from the salary formulas. Edit them under Formulas, and the minimum wage, inflation and step rate under Calculation parameters.') : t('This version takes salary ranges from the manual table.')}</p>
          {editable && (
            <div className="mt-4 border-t border-slate-100 pt-3">
              <ConfirmButton action={A.freezeTableAction} hidden={{ ...hidden, what: 'salary' }} danger={false} message={t('Replace the manual salary table with the ranges the formulas produce now?')}>{t('Copy calculated ranges into the manual table')}</ConfirmButton>
            </div>
          )}
          {p && (
            <div className="mt-4">
              <div className="mb-1 text-xs font-medium text-slate-500">{t('Ranges this version produces now')}</div>
              <div className="max-h-80 overflow-y-auto rounded border border-slate-200">
                <table className="tbl"><thead><tr><th>{t('Grade')}</th><th className="num">{t('Minimum')}</th><th className="num">{t('Midpoint')}</th><th className="num">{t('Maximum')}</th></tr></thead>
                  <tbody>{[...p.table].sort((a, b) => b.grade - a.grade).map((g) => <tr key={g.grade}><td>{g.grade}</td><td className="num">{fmtMoney(g.salaryMin)}</td><td className="num">{fmtMoney(g.salaryMid)}</td><td className="num">{fmtMoney(g.salaryMax)}</td></tr>)}</tbody></table>
              </div>
            </div>
          )}
        </Card>
        <Card title={<>{t('Manual salary table')} {model.salaryMethod === 'MANUAL' ? <Badge tone="green">{t('in use')}</Badge> : <Badge>{t('not in use — method is Formula')}</Badge>}</>}>
          <GradeTableEditor action={A.saveSalaryRangesAction} versionId={version!.id} editable={editable}
            fields={[{ key: 'min', label: 'Minimum' }, { key: 'mid', label: 'Midpoint' }, { key: 'max', label: 'Maximum' }]}
            rows={model.salaryRanges.map((s) => ({ grade: s.grade, values: [s.min, s.mid, s.max] }))} />
        </Card>
      </div>
    );
  }
}
