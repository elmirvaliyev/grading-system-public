import { requirePlatform } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { Card, PageHeader } from '@/components/ui';
import { changePasswordAction } from '@/app/actions/auth';

export const dynamic = 'force-dynamic';

export default async function PlatformAccountPage() {
  const user = await requirePlatform();
  const { t } = await getI18n();
  return (
    <>
      <PageHeader title={t('My account')} subtitle={`${user.name} · ${user.email} · ${t('Platform Owner')}`} />
      <Card title={t('Change my password')} className="max-w-md">
        <ActionForm action={changePasswordAction} className="space-y-3">
          <div><label className="label" htmlFor="current">{t('Current password')}</label><input id="current" name="current" type="password" required className="input" autoComplete="current-password" /></div>
          <div><label className="label" htmlFor="next">{t('New password (min. 8 characters)')}</label><input id="next" name="next" type="password" required minLength={8} className="input" autoComplete="new-password" /></div>
          <SubmitButton>{t('Change password')}</SubmitButton>
        </ActionForm>
      </Card>
    </>
  );
}
