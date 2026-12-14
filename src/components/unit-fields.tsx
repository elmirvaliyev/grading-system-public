'use client';

// The fields of the organisational unit form (structure page). The parent list and the type list are
// handed over ONCE for the whole page (UnitFieldsProvider) instead of once per row: with a form per
// unit, repeating them made the page payload grow with units × units (measured: scripts/perf-check.ts).
// The form is still rendered on the server with its current values; in a dialog not opened yet the parent list
// holds only the current parent, the full list comes when it opens (DialogOpened, src/components/action-form.tsx).

import { createContext, useContext } from 'react';
import { useI18n } from '@/i18n/client';
import { DialogOpened, Field } from './action-form';

export interface ParentOption { id: number; level: number; label: string }
/** A unit type of the company (B4.1: chosen from the list, never typed in). */
export interface TypeOption { id: number; code: string; nameAz: string; nameEn: string | null; active: boolean }
export interface UnitFieldValues { id: number; code: string | null; name: string; nameEn: string | null; type: string; unitTypeId: number | null; level: number; parentId: number | null; active: boolean; positions: number }

/** Posted for a unit whose type text has no type entry yet (legacy data): keep it (src/core/reference-rules.ts). */
const KEEP_UNLINKED = '__keep';

const Options = createContext<{ types: TypeOption[]; parents: ParentOption[] }>({ types: [], parents: [] });

export function UnitFieldsProvider({ types, parents, children }: { types: TypeOption[]; parents: ParentOption[]; children: React.ReactNode }) {
  return <Options.Provider value={{ types, parents }}>{children}</Options.Provider>;
}

export function UnitFields({ unit: u }: { unit?: UnitFieldValues }) {
  const { t, locale } = useI18n();
  const { types, parents } = useContext(Options);
  const opened = useContext(DialogOpened);
  // the active types, plus the one the unit has (also when it was deactivated since)
  // not opened yet: the current type only (the list and the hints come when the dialog opens)
  const offered = types.filter((x) => (x.active || x.id === u?.unitTypeId) && (opened || x.id === u?.unitTypeId));
  const typeLabel = (x: TypeOption) => `${(locale === 'en' && x.nameEn) || x.nameAz}${x.code !== x.nameAz ? ` · ${x.code}` : ''}${x.active ? '' : ` (${t('inactive')})`}`;
  return (
    <>
      <div className="grid grid-cols-[8rem_minmax(0,1fr)] gap-3">
        <Field label={t('Code')} hint={u || !opened ? undefined : t('Empty: assigned automatically')}><input name="code" defaultValue={u?.code ?? ''} className="input font-mono" /></Field>
        <Field label={t('Name')}><input name="name" defaultValue={u?.name ?? ''} required className="input" /></Field>
      </div>
      <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={u?.nameEn ?? ''} className="input" /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={t('Type')} hint={opened ? t('The type feeds the hierarchy indicator. New types are added on the Lookups page.') : undefined}>
          <select name="unitTypeId" defaultValue={u ? u.unitTypeId ?? (u.type ? KEEP_UNLINKED : '') : ''} required className="input" data-unit-type>
            <option value="">{t('— choose —')}</option>
            {u && u.unitTypeId === null && u.type && <option value={KEEP_UNLINKED}>{t('{value} (not linked to the list)', { value: u.type })}</option>}
            {offered.map((x) => <option key={x.id} value={x.id}>{typeLabel(x)}</option>)}
          </select>
        </Field>
        <Field label={t('Level')}><select name="level" defaultValue={u?.level ?? 1} className="input"><option value="1">1</option><option value="2">2</option><option value="3">3</option></select></Field>
      </div>
      <Field label={t('Parent unit')} hint={opened ? t('Required for levels 2 and 3.') : undefined}>
        <select name="parentId" defaultValue={u?.parentId ?? ''} className="input">
          <option value="">{t('(none)')}</option>
          {parents.filter((p) => p.id !== u?.id && (opened || p.id === u?.parentId)).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </Field>
      {(u?.active ?? true) && <input type="hidden" name="active" value="on" />}
      {opened && u && u.positions > 0 && <p className="text-xs text-amber-800">{t('{n} position(s) belong to this unit. If the methodology of the active evaluation period reads its name or type, saving shows the effect on the results and asks for an approval.', { n: u.positions })}</p>}
    </>
  );
}
