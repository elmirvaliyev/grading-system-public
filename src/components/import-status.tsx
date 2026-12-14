'use client';

import { useI18n } from '@/i18n/client';
import { Badge } from './ui';

export function ImportStatus({ status }: { status: string }) {
  const { t } = useI18n();
  if (status === 'COMPLETED') return <Badge tone="green">{t('Completed')}</Badge>;
  if (status === 'CANCELLED') return <Badge tone="slate">{t('Cancelled')}</Badge>;
  return <Badge tone="amber">{t('Waiting for confirmation')}</Badge>;
}

export function RowAction({ action }: { action: string }) {
  const { t } = useI18n();
  if (action === 'create') return <Badge tone="green">{t('Create')}</Badge>;
  if (action === 'update') return <Badge tone="blue">{t('Update')}</Badge>;
  if (action === 'skip') return <Badge tone="slate">{t('Skip')}</Badge>;
  return <Badge tone="red">{t('Error')}</Badge>;
}
