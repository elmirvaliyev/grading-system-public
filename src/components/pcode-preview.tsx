'use client';

// The structure of a NEW position with the preview of the PCODE it would get (roadmap B4.5). The code is
// issued only by the server when the position is saved; the preview reserves nothing and may differ when
// someone else saves a position in the same structure meanwhile. Where no code can be issued (no scheme,
// not switched on, a unit on the path without a coding level) the reason is shown here and the server
// refuses the save with the same reason.

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useI18n } from '@/i18n/client';
import { UnitChainSelect, type Chain, type ChainOption } from './unit-chain-select';

export type PcodePreview = Record<number, { ok: true; code: string } | { ok: false; reason: string }>;
const formatPcode = (c: string) => [0, 2, 4, 6, 8].map((i) => c.slice(i, i + 2)).concat(c.slice(10)).join(' | ');

export function NewPositionStructure({ units, initial, preview, general, setupLink }: { units: ChainOption[]; initial: Chain; preview: PcodePreview; general: string | null; setupLink: boolean }) {
  const { t, tm } = useI18n();
  const [home, setHome] = useState<number | null>(initial.unit3Id ?? initial.unit2Id ?? initial.unit1Id);
  const onChange = useCallback((c: Chain) => setHome(c.unit3Id ?? c.unit2Id ?? c.unit1Id), []);
  const p = home !== null ? preview[home] : undefined;
  return (
    <>
      <div className="md:col-span-3" data-pcode-preview>
        <span className="label">{t('Pcode')}</span>
        <div className="rounded border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
          <b>{t('Issued automatically when the position is saved')}</b>
          {general ? <p className="mt-1 text-amber-800" data-pcode-unavailable>{tm(general)}</p>
            : home === null ? <p className="mt-1 text-slate-500">{t('Choose the structure to see the code it would get.')}</p>
              : p?.ok ? <p className="mt-1"><span className="font-mono" data-pcode-next={p.code}>{formatPcode(p.code)}</span> <span className="text-xs text-slate-500">{t('preview — not reserved; the final code is shown after saving')}</span></p>
                : <p className="mt-1 text-amber-800" data-pcode-unavailable>{tm(p?.reason ?? '')}</p>}
          {(general || (p && !p.ok)) && (setupLink
            ? <p className="mt-1 text-xs"><Link href="/structures/coding" className="underline">{t('Structure coding')}</Link> — {t('what is missing and how it is prepared')}</p>
            : <p className="mt-1 text-xs text-slate-500">{t('Ask the administrator to prepare the structure coding.')}</p>)}
        </div>
      </div>
      <UnitChainSelect units={units} initial={initial} onChange={onChange} />
    </>
  );
}
