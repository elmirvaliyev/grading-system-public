import Link from 'next/link';
import { requirePlatform } from '@/server/auth';
import { getI18n } from '@/i18n/server';
import { LanguageSwitch } from '@/components/language-switch';
import { logoutAction } from '../actions/auth';

export const dynamic = 'force-dynamic';

/**
 * Platform Administration: companies, licences and licensed accounts. Only a Platform Owner gets
 * in (checked here and again in every page and action); no company data is shown in this area.
 */
export default async function PlatformLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePlatform();
  const { t } = await getI18n();
  const link = 'rounded-md px-2.5 py-1.5 text-sm font-medium hover:bg-white/10';
  return (
    <div className="min-h-screen">
      <header className="app-sidebar flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-3" data-platform-area>
        <Link href="/platform" className="mr-4">
          <div className="text-sm font-semibold">{t('Platform Administration')}</div>
          <div className="side-muted text-xs">{t('Companies, licenses and licensed users')}</div>
        </Link>
        <nav className="flex flex-wrap gap-1" aria-label={t('Platform Administration')}>
          <Link href="/platform" className={link}>{t('Companies')}</Link>
          <Link href="/platform/users" className={link}>{t('Users')}</Link>
          <Link href="/platform/audit" className={link}>{t('License log')}</Link>
          <Link href="/platform/account" className={link}>{t('My account')}</Link>
        </nav>
        <div className="ml-auto flex items-center gap-3 text-xs">
          <span><span className="font-medium">{user.name}</span> <span className="side-muted">· {t('Platform Owner')}</span></span>
          <LanguageSwitch />
          <form action={logoutAction}><button className="underline-offset-2 hover:underline">{t('Sign out')}</button></form>
        </div>
      </header>
      <main className="mx-auto max-w-[1400px] px-6 py-6">{children}</main>
    </div>
  );
}
