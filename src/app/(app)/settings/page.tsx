import Link from 'next/link';
import { requireUser } from '@/server/auth';
import { getContext } from '@/server/views';
import { getI18n } from '@/i18n/server';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { LanguageSwitch } from '@/components/language-switch';
import { Card, PageHeader } from '@/components/ui';
import { changePasswordAction } from '@/app/actions/auth';
import { saveSettingsAction } from '@/app/actions/admin';

export default async function SettingsPage() {
  const user = await requireUser();
  const { t } = await getI18n();
  const { organisation, currency } = await getContext();

  return (
    <>
      <PageHeader title={t('Settings')} subtitle={t('Signed in as {name} ({email})', { name: user.name, email: user.email })} />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title={t('Language')}>
          <p className="mb-3 text-sm text-slate-600">{t('The language is saved to your profile and used on every device you sign in from.')}</p>
          <LanguageSwitch />
        </Card>
        <Card title={t('Change my password')}>
          <ActionForm action={changePasswordAction} className="max-w-sm space-y-3">
            <div><label className="label">{t('Current password')}</label><input name="current" type="password" required className="input" autoComplete="current-password" /></div>
            <div><label className="label">{t('New password (min. 8 characters)')}</label><input name="next" type="password" required minLength={8} className="input" autoComplete="new-password" /></div>
            <SubmitButton>{t('Change password')}</SubmitButton>
          </ActionForm>
        </Card>
        {user.role === 'ADMIN' && (
          <Card title={t('System')}>
            <ActionForm action={saveSettingsAction} className="max-w-sm space-y-3">
              <div><label className="label">{t('Organisation name')}</label><input name="organisation" defaultValue={organisation} className="input" /></div>
              <div><label className="label">{t('Currency label')}</label><input name="currency" defaultValue={currency} className="input" /></div>
              <SubmitButton>{t('Save')}</SubmitButton>
            </ActionForm>
          </Card>
        )}
        {user.role === 'ADMIN' && (
          <Card title={t('Users & Roles')}>
            <p className="mb-3 text-sm text-slate-600">{t('Users, roles and permissions are managed on their own page.')}</p>
            <Link href="/admin/users" className="btn">{t('Open Users & Roles')}</Link>
          </Card>
        )}
      </div>
    </>
  );
}
