'use client';

// Structure of a position: three dependent selects (level 1 → level 2 → level 3) over EXISTING units.
// A level shows only the units below the one chosen above; changing a level clears the levels below
// it that no longer fit. Level 3 may sit directly under level 1 when there is no level 2.
// Inactive units are offered only where the position already sits on them. The server checks the
// chain again (src/core/position-rules.ts): this component is only a convenience.

import { useEffect, useState } from 'react';
import { useI18n } from '@/i18n/client';

export interface ChainOption { id: number; parentId: number | null; level: number; name: string; type: string; code: string | null; active: boolean }
export type Chain = { unit1Id: number | null; unit2Id: number | null; unit3Id: number | null };

export function UnitChainSelect({ units, initial, disabled, onChange }: { units: ChainOption[]; initial: Chain; disabled?: boolean; onChange?: (chain: Chain) => void }) {
  const { t } = useI18n();
  const [chain, setChain] = useState<Chain>(initial);
  // e.g. the PCODE preview follows the chosen structure
  useEffect(() => { onChange?.(chain); }, [chain, onChange]);
  // an inactive unit stays selectable only on the level where the position already has it
  const offered = (u: ChainOption, level: 1 | 2 | 3) => u.active || initial[`unit${level}Id` as keyof Chain] === u.id;
  const children = (level: 1 | 2 | 3, parentId: number | null) => units.filter((u) => u.level === level && u.parentId === parentId && offered(u, level));
  const level1 = children(1, null);
  const level2 = chain.unit1Id === null ? [] : children(2, chain.unit1Id);
  const level3 = chain.unit1Id === null ? [] : children(3, chain.unit2Id ?? chain.unit1Id);
  // names may repeat: the code (and the type, which grading reads) tell the units apart
  const label = (u: ChainOption) => `${u.name || `(${t('no name')})`} · ${u.type || '—'}${u.code ? ` · ${u.code}` : ''}${u.active ? '' : ` (${t('inactive')})`}`;

  const set = (level: 1 | 2 | 3, raw: string) => {
    const id = raw === '' ? null : Number(raw);
    setChain((c) => {
      if (level === 1) return { unit1Id: id, unit2Id: null, unit3Id: null };
      if (level === 2) {
        // level 3 stays only if it still sits directly below the new parent
        const keep3 = c.unit3Id !== null && units.find((u) => u.id === c.unit3Id)?.parentId === (id ?? c.unit1Id);
        return { ...c, unit2Id: id, unit3Id: keep3 ? c.unit3Id : null };
      }
      return { ...c, unit3Id: id };
    });
  };

  const select = (level: 1 | 2 | 3, options: ChainOption[], label1: string) => {
    const value = chain[`unit${level}Id` as keyof Chain];
    return (
      <div>
        <label className="label" htmlFor={`unit${level}Id`}>{t(label1)}{level === 1 && <span className="text-red-600"> *</span>}</label>
        <select id={`unit${level}Id`} name={`unit${level}Id`} value={value ?? ''} onChange={(e) => set(level, e.target.value)} disabled={disabled || (level > 1 && chain.unit1Id === null)} required={level === 1} className="input" data-unit-level={level}>
          <option value="">{level === 1 ? t('— choose —') : t('— none —')}</option>
          {options.map((u) => <option key={u.id} value={u.id}>{label(u)}</option>)}
        </select>
      </div>
    );
  };

  return (
    <>
      {select(1, level1, 'Structure 1')}
      {select(2, level2, 'Structure 2')}
      {select(3, level3, 'Structure 3')}
    </>
  );
}
