import Link from 'next/link';
import { db } from '@/server/db';
import { requireUser } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { typeWhere } from '@/core/lookups';
import { ActionButton, EditDialog, Field } from '@/components/action-form';
import { ActiveBadge, DeleteButton } from '@/components/manage';
import { Badge, Card, Empty, PageHeader, Tabs } from '@/components/ui';
import { createJobRefAction, createLookupTypeAction, deleteListItemAction, moveListItemAction, saveJobRefAction, saveLookupValueAction, saveUnitTypeAction, updateLookupTypeAction } from '@/app/actions/core';

export const dynamic = 'force-dynamic';

/**
 * Central reference lists (Admin Panel). Records store the id of a value, so labels can be renamed and
 * values deactivated without touching history. Codes are fixed once created.
 */
export default async function LookupsPage({ searchParams }: { searchParams: Promise<{ list?: string; tab?: string }> }) {
  const user = await requireUser('ADMIN');
  const { t, locale } = await getI18n();
  const { list = '', tab = 'lists' } = await searchParams;
  const companyId = user.companyId ?? 1;
  const types = await db.lookupType.findMany({ where: typeWhere(companyId), orderBy: [{ isSystem: 'desc' }, { code: 'asc' }], include: { _count: { select: { values: true } } } });
  const selected = types.find((x) => String(x.id) === list) ?? types[0];
  const values = selected ? await db.lookupValue.findMany({ where: { typeId: selected.id }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], include: { parentValue: true } }) : [];
  const parentValues = selected?.parentTypeId ? await db.lookupValue.findMany({ where: { typeId: selected.parentTypeId, active: true }, orderBy: { sortOrder: 'asc' } }) : [];
  const unitTypes = await db.organisationalUnitType.findMany({ where: { companyId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], include: { _count: { select: { units: true } } } });
  const name = (x: { nameAz: string; nameEn: string }) => (locale === 'az' ? x.nameAz : x.nameEn);
  const jobRefs = tab === 'job-families'
    ? (await db.jobFamily.findMany({ where: { companyId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], include: { _count: { select: { positions: true } } } })).map((r) => ({ ...r, kind: 'family' as const }))
    : tab === 'job-categories'
      ? (await db.jobCategory.findMany({ where: { companyId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], include: { _count: { select: { positions: true } } } })).map((r) => ({ ...r, groupName: '', kind: 'category' as const }))
      : [];

  // B4.1: order (up/down, audited), AZ/EN description and safe deletion, the same for the four lists
  type Kind = 'family' | 'category' | 'unitType' | 'value';
  const orderCell = (kind: Kind, id: number, i: number, n: number) => (
    <td className="whitespace-nowrap" data-order>
      <span className="inline-flex gap-1">
        {i > 0 && <ActionButton action={moveListItemAction} hidden={{ kind, id, dir: 'up' }} className="btn btn-sm px-1.5">↑</ActionButton>}
        {i < n - 1 && <ActionButton action={moveListItemAction} hidden={{ kind, id, dir: 'down' }} className="btn btn-sm px-1.5">↓</ActionButton>}
      </span>
    </td>
  );
  const remove = (kind: Kind, id: number, what: string) => (
    <DeleteButton action={deleteListItemAction} hidden={{ kind, id }} what={what}
      note={t('Only an entry that nothing uses can be deleted: no record, no grading model and no stored result. Otherwise the reason is shown and the entry can be deactivated instead.')} />
  );
  const descFields = (d?: { descriptionAz: string | null; descriptionEn: string | null }) => (
    <>
      <Field label={t('Description (AZ)')}><textarea name="descriptionAz" defaultValue={d?.descriptionAz ?? ''} rows={2} className="input" /></Field>
      <Field label={t('Description (EN)')}><textarea name="descriptionEn" defaultValue={d?.descriptionEn ?? ''} rows={2} className="input" /></Field>
    </>
  );
  const descOf = (d: { descriptionAz: string | null; descriptionEn: string | null }) => { const x = (locale === 'en' && d.descriptionEn) || d.descriptionAz; return x ? <span className="block text-xs text-slate-500" data-description>{x}</span> : null; };

  const valueFields = (v?: (typeof values)[number]) => (
    <>
      <Field label={t('Code')} hint={v ? t('The code cannot be changed: records and imports refer to it.') : t('Letters, digits and "_"; fixed once saved.')}>
        <input name="code" defaultValue={v?.code ?? ''} disabled={!!v} required={!v} className="input font-mono" />
      </Field>
      <Field label={t('Label (AZ)')}><input name="labelAz" defaultValue={v?.labelAz ?? ''} required className="input" /></Field>
      <Field label={t('Label (EN)')}><input name="labelEn" defaultValue={v?.labelEn ?? ''} required className="input" /></Field>
      {parentValues.length > 0 && (
        <Field label={t('Parent value')}>
          <select name="parentValueId" defaultValue={v?.parentValueId ?? ''} className="input"><option value="">—</option>{parentValues.map((p) => <option key={p.id} value={p.id}>{locale === 'az' ? p.labelAz : p.labelEn}</option>)}</select>
        </Field>
      )}
      {descFields(v)}
      <Field label={t('Metadata (JSON, optional)')}><input name="metadataJson" defaultValue={v?.metadataJson ?? ''} className="input font-mono text-xs" /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={v ? v.active : true} disabled={v?.isSystem} /> {t('Active')}{v?.isSystem && <input type="hidden" name="active" value="on" />}</label>
    </>
  );

  return (
    <>
      <PageHeader title={t('Lookups')} subtitle={t('Reference lists shared by every module. Inactive values are no longer offered but still shown on existing records.')}>
        <a className="btn" href="/api/core/export?kind=lookups">{t('Export')}</a>
        <Link className="btn" href="/import">{t('Import values')}</Link>
      </PageHeader>
      <Tabs tabs={[['lists', 'Lookup lists'], ['unit-types', 'Organisational unit types'], ['job-families', 'Job families'], ['job-categories', 'Job categories']]} current={tab} basePath="/admin/lookups" />

      {tab === 'job-families' || tab === 'job-categories' ? (
        <Card title={tab === 'job-families' ? t('Job families') : t('Job categories')} pad={false} action={
          <EditDialog action={createJobRefAction} hidden={{ kind: tab === 'job-families' ? 'family' : 'category' }} title={tab === 'job-families' ? t('New job family') : t('New job category')} label={t('Add')} className="btn btn-sm btn-primary" keepValues>
            <Field label={t('Name (AZ)')}><input name="nameAz" required className="input" /></Field>
            <Field label={t('Name (EN)')}><input name="nameEn" className="input" /></Field>
            <Field label={t('Grading key')} hint={t('The fixed text the grading model matches; empty = the Azerbaijani name. It cannot be changed after saving. A new key scores only once a model version has an option for it.')}><input name="gradingKey" className="input font-mono" /></Field>
            {tab === 'job-families' && <Field label={t('Job family group')}><input name="groupName" className="input" /></Field>}
            {descFields()}
          </EditDialog>}>
          <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">{t('Positions choose from this list; forms and position imports never add entries. The grading key is the fixed text the grading model matches; the Azerbaijani and English names are display names and can be renamed without changing any result.')}</p>
          {jobRefs.length === 0 ? <Empty>{t('No entries yet.')}</Empty> : (
            <table className="tbl" data-job-refs>
              <thead><tr><th>{t('Order')}</th><th>{t('Code')}</th><th>{t('Grading key')}</th><th>{t('Name (AZ)')}</th><th>{t('Name (EN)')}</th>{tab === 'job-families' && <th>{t('Job family group')}</th>}<th className="num">{t('Positions')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
              <tbody>
                {jobRefs.map((r, i) => (
                  <tr key={r.id}>
                    {orderCell(r.kind, r.id, i, jobRefs.length)}
                    <td className="font-mono text-xs">{r.code}</td><td className="font-mono text-xs" data-grading-key>{r.gradingKey}</td><td>{r.nameAz}{descOf(r)}</td><td>{r.nameEn ?? '—'}</td>{tab === 'job-families' && <td className="text-xs">{r.groupName}</td>}
                    <td className="num">{r._count.positions}</td><td><ActiveBadge active={r.active} /></td>
                    <td className="whitespace-nowrap text-right"><span className="inline-flex gap-1">
                      <EditDialog action={saveJobRefAction} hidden={{ id: r.id, kind: r.kind }} title={t('Edit — {name}', { name: r.code })} label={t('Edit')} keepValues>
                        <Field label={t('Grading key')} hint={t('Fixed: the grading model matches this text. Renaming the display names below changes no result.')}><input defaultValue={r.gradingKey} disabled className="input font-mono" /></Field>
                        <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={r.nameAz} required className="input" /></Field>
                        <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={r.nameEn ?? ''} className="input" /></Field>
                        {descFields(r)}
                        <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={r.active} /> {t('Active')}</label>
                      </EditDialog>
                      {remove(r.kind, r.id, r.nameAz)}
                    </span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      ) : tab === 'unit-types' ? (
        <Card title={t('Organisational unit types')} pad={false} action={
          <EditDialog action={saveUnitTypeAction} title={t('New unit type')} label={t('Add')} className="btn btn-sm btn-primary">
            <Field label={t('Code')} hint={t('The exact type text used by the grading hierarchy rule (e.g. Departament).')}><input name="code" required className="input" /></Field>
            <Field label={t('Name (AZ)')}><input name="nameAz" required className="input" /></Field>
            <Field label={t('Name (EN)')}><input name="nameEn" required className="input" /></Field>
            {descFields()}
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked /> {t('Active')}</label>
          </EditDialog>}>
          <Notice />
          <table className="tbl" data-unit-types>
            <thead><tr><th>{t('Order')}</th><th>{t('Code')}</th><th>{t('Name (AZ)')}</th><th>{t('Name (EN)')}</th><th className="num">{t('Units')}</th><th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
            <tbody>
              {unitTypes.map((u, i) => (
                <tr key={u.id}>
                  {orderCell('unitType', u.id, i, unitTypes.length)}
                  <td className="font-mono text-xs">{u.code || '—'}</td><td>{u.nameAz}{descOf(u)}</td><td>{u.nameEn}</td><td className="num">{u._count.units}</td><td><ActiveBadge active={u.active} /></td>
                  <td className="whitespace-nowrap text-right"><span className="inline-flex gap-1">
                    <EditDialog action={saveUnitTypeAction} hidden={{ id: u.id }} title={t('Edit unit type')} label={t('Edit')} keepValues>
                      <Field label={t('Code')} hint={t('The code cannot be changed: the grading hierarchy rule reads it.')}><input defaultValue={u.code} disabled className="input font-mono" /></Field>
                      <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={u.nameAz} required className="input" /></Field>
                      <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={u.nameEn} required className="input" /></Field>
                      {descFields(u)}
                      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={u.active} /> {t('Active')}</label>
                    </EditDialog>
                    {remove('unitType', u.id, u.nameAz)}
                  </span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <Card title={t('Lookup lists')} pad={false} action={
            <EditDialog action={createLookupTypeAction} title={t('New lookup list')} label={t('Add')} className="btn btn-sm btn-primary">
              <Field label={t('Code')} hint={t('Letters, digits and "_"; fixed once saved.')}><input name="code" required className="input font-mono" /></Field>
              <Field label={t('Name (AZ)')}><input name="nameAz" required className="input" /></Field>
              <Field label={t('Name (EN)')}><input name="nameEn" required className="input" /></Field>
              <Field label={t('Parent list (optional)')} hint={t('Values of this list can then point to a value of the parent list, e.g. city → country.')}>
                <select name="parentTypeId" className="input"><option value="">—</option>{types.map((x) => <option key={x.id} value={x.id}>{x.code}</option>)}</select>
              </Field>
            </EditDialog>}>
            <ul className="divide-y divide-slate-100 text-sm" data-lookup-lists>
              {types.map((x) => (
                <li key={x.id}>
                  <Link href={`/admin/lookups?list=${x.id}`} className={`flex items-center justify-between px-4 py-2 hover:bg-slate-50 ${x.id === selected?.id ? 'bg-slate-100 font-medium' : ''}`}>
                    <span>{name(x)}<span className="block font-mono text-xs text-slate-500">{x.code}</span></span>
                    <span className="flex items-center gap-1">{x.isSystem && <Badge tone="blue">{t('System')}</Badge>}{!x.active && <Badge>{t('Inactive')}</Badge>}<span className="text-xs text-slate-500">{x._count.values}</span></span>
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
          {!selected ? <Empty>{t('No lookup lists yet.')}</Empty> : (
            <Card title={<>{name(selected)} <span className="font-mono text-xs text-slate-500">{selected.code}</span></>} pad={false} action={
              <span className="flex gap-1">
                <EditDialog action={updateLookupTypeAction} hidden={{ id: selected.id }} title={t('Edit lookup list')} label={t('Edit list')}>
                  <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={selected.nameAz} required className="input" /></Field>
                  <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={selected.nameEn} required className="input" /></Field>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="active" defaultChecked={selected.active} disabled={selected.isSystem} /> {t('Active')}{selected.isSystem && <input type="hidden" name="active" value="on" />}</label>
                </EditDialog>
                <EditDialog action={saveLookupValueAction} hidden={{ typeId: selected.id }} title={t('New value')} label={t('Add value')} className="btn btn-sm btn-primary">{valueFields()}</EditDialog>
              </span>}>
              {values.length === 0 ? <Empty>{t('This list has no values yet.')}</Empty> : (
                <table className="tbl" data-lookup-values>
                  <thead><tr><th>{t('Order')}</th><th>{t('Code')}</th><th>{t('Label (AZ)')}</th><th>{t('Label (EN)')}</th>{selected.parentTypeId && <th>{t('Parent value')}</th>}<th>{t('Status')}</th><th className="text-right">{t('Actions')}</th></tr></thead>
                  <tbody>
                    {values.map((v, i) => (
                      <tr key={v.id}>
                        {orderCell('value', v.id, i, values.length)}
                        <td className="font-mono text-xs">{v.code}{v.isSystem && <Badge tone="blue">{t('System')}</Badge>}</td>
                        <td>{v.labelAz}{descOf(v)}</td><td>{v.labelEn}</td>
                        {selected.parentTypeId && <td className="text-xs">{v.parentValue ? (locale === 'az' ? v.parentValue.labelAz : v.parentValue.labelEn) : '—'}</td>}
                        <td><ActiveBadge active={v.active} /></td>
                        <td className="whitespace-nowrap text-right"><span className="inline-flex gap-1"><EditDialog action={saveLookupValueAction} hidden={{ typeId: selected.id, id: v.id }} title={t('Edit value')} label={t('Edit')} keepValues>{valueFields(v)}</EditDialog>{!v.isSystem && remove('value', v.id, v.labelAz)}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>
          )}
        </div>
      )}
    </>
  );

  function Notice() {
    return <p className="border-b border-slate-100 px-4 py-2 text-xs text-slate-500">{t('The unit type code is the text the grading hierarchy rule reads; it is therefore fixed. Names are for display only and do not affect any score.')}</p>;
  }
}
