'use client';

// Buttons for the Actions column of management tables.

import { useI18n } from '@/i18n/client';
import type { ActionResult } from '@/app/actions/helpers';
import { saveLabelsAction } from '@/app/actions/manage';
import { ActionButton, ConfirmButton, EditDialog, Field } from './action-form';
import { Badge } from './ui';

type Action = (prev: ActionResult, fd: FormData) => Promise<ActionResult>;

export function ActiveBadge({ active }: { active: boolean }) {
  const { t } = useI18n();
  return active ? <Badge tone="green">{t('Active')}</Badge> : <Badge>{t('Inactive')}</Badge>;
}

/** Activate (one click) / Deactivate (with confirmation and an explanation of the effect). */
export function ToggleActive({ action, hidden, active, what, effect, onDone }: { action: Action; hidden: Record<string, string | number>; active: boolean; what: string; effect?: string; onDone?: () => void }) {
  const { t } = useI18n();
  if (!active) return <ActionButton action={action} hidden={{ ...hidden, active: 'on' }} onDone={onDone}>{t('Activate')}</ActionButton>;
  return (
    <ConfirmButton action={action} hidden={{ ...hidden, active: '' }} danger={false} confirmLabel={t('Deactivate')} onDone={onDone}
      message={`${t('Deactivate "{what}"?', { what })}${effect ? ` ${effect}` : ''}`}>
      {t('Deactivate')}
    </ConfirmButton>
  );
}

export function DeleteButton({ action, hidden, what, note, onDone }: { action: Action; hidden: Record<string, string | number>; what: string; note?: string; onDone?: () => void }) {
  const { t } = useI18n();
  return (
    <ConfirmButton action={action} hidden={hidden} className="btn btn-sm btn-danger" confirmLabel={t('Delete')} onDone={onDone}
      message={`${t('Delete "{what}"? This cannot be undone.', { what })}${note ? ` ${note}` : ''}`}>
      {t('Delete')}
    </ConfirmButton>
  );
}

/** Edits the Azerbaijani and English display names of an item. Allowed in every version. */
export function LabelsDialog({ kind, id, name, nameAz, nameEn, label }: { kind: 'factor' | 'option' | 'parameter' | 'formula'; id: number; name: string; nameAz?: string | null; nameEn?: string | null; label?: string }) {
  const { t } = useI18n();
  return (
    <EditDialog action={saveLabelsAction} hidden={{ kind, id }} title={t('Display names — {name}', { name })} label={label ?? t('Edit names')}>
      <p className="text-xs text-slate-500">{t('Display names are only shown on screen; they are never used in a calculation, so they can be changed in any version. Empty means the canonical name is shown.')}</p>
      <Field label={t('Canonical name')}><input value={name} readOnly disabled className="input" /></Field>
      <Field label={t('Name (AZ)')}><input name="nameAz" defaultValue={nameAz ?? ''} className="input" /></Field>
      <Field label={t('Name (EN)')}><input name="nameEn" defaultValue={nameEn ?? ''} className="input" /></Field>
    </EditDialog>
  );
}
