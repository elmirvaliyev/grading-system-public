import Link from 'next/link';
import { requireUser } from '@/server/auth';
import { getBranding } from '@/server/branding';
import { getI18n } from '@/i18n/server';
import { BrandingForm } from '@/components/branding-form';
import { PageHeader } from '@/components/ui';
import { fmtDateTime } from '@/lib/format';

export default async function BrandingPage() {
  await requireUser('ADMIN');
  const { t } = await getI18n();
  const b = await getBranding();
  return (
    <>
      <PageHeader title={t('Branding / Appearance')} subtitle={b.updatedAt
        ? t('Logo and colors of the system · last changed {at} by {user}', { at: fmtDateTime(b.updatedAt), user: b.updatedBy ?? '—' })
        : t('Logo and colors of the system · default theme')}>
        <Link href="/admin" className="btn">← {t('Admin Panel')}</Link>
      </PageHeader>
      <BrandingForm colors={b.colors} logos={b.logos} logoTone={b.logoTone} />
    </>
  );
}
