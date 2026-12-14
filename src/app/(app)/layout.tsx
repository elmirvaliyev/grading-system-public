import Link from 'next/link';
import { getGrants, requireAccess } from '@/server/auth';
import { getContext, scopeLabel } from '@/server/views';
import { brandingForRequest } from '@/server/branding';
import { getI18n } from '@/i18n/server';
import { db } from '@/server/db';
import { localized } from '@/i18n/core';
import { buildMenu, readPrefs } from '@/platform/menu';
import { Sidebar } from '@/components/sidebar';
import { BrandLogo } from '@/components/brand-logo';
import { logoUrls } from '@/lib/logo';
import { LanguageSwitch } from '@/components/language-switch';
import { StatusBadge } from '@/components/ui';
import { NavProgress } from '@/components/nav-progress';
import { Suspense } from 'react';
import { logoutAction } from '../actions/auth';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const { user, scope } = await requireAccess();
  const [{ versions, organisation, period }, { t, locale }, role, branding, grants] = await Promise.all([getContext(), getI18n(), db.role.findUnique({ where: { code: user.roleCode } }), brandingForRequest(), getGrants()]);
  const menu = await buildMenu(user, grants, locale);
  const prefs = readPrefs(user.prefs);
  const logos = logoUrls(branding.logos);
  const anyLogo = !!(logos.main || logos.light || logos.dark);
  const active = versions.find((v) => v.status === 'ACTIVE');
  const scopeText = scopeLabel(scope, t('+ child units'));
  const roleName = role ? localized({ name: role.code, nameAz: role.nameAz, nameEn: role.nameEn }, locale) : user.role;
  return (
    <div className="flex min-h-screen max-md:flex-col">
      {/* useSearchParams needs a Suspense boundary of its own; it holds nothing of the page */}
      <Suspense fallback={null}><NavProgress /></Suspense>
      <aside className={`app-sidebar sticky top-0 flex h-screen shrink-0 flex-col max-md:static max-md:h-auto ${prefs.collapsed ? 'w-14 max-md:w-full' : 'w-60 max-md:w-full'}`} data-sidebar={prefs.collapsed ? 'collapsed' : 'expanded'}>
        <Link href="/" className={`side-rule border-b py-4 ${prefs.collapsed ? 'px-2' : 'px-5'}`} title={organisation || t('Grading System')}>
          {anyLogo && (
            <div className={prefs.collapsed ? '' : 'mb-2'}>
              <BrandLogo urls={logos} tone={branding.logoTone} surface={branding.colors.sidebarColor} alt={organisation || t('Logo')}
                className={prefs.collapsed ? 'max-h-8' : 'max-h-12'} plateClassName={prefs.collapsed ? 'logo-plate-sm' : ''} />
            </div>
          )}
          {!prefs.collapsed && (
            <>
              <div className="text-sm font-semibold">{organisation || t('Grading System')}</div>
              <div className="side-muted text-xs">{t('HR platform')}</div>
            </>
          )}
        </Link>
        <Sidebar menu={menu} collapsed={prefs.collapsed} closed={prefs.closed} />
        {!prefs.collapsed && (
          <div className="side-rule border-t px-4 py-3 text-xs">
            <div className="font-medium">{user.name}</div>
            <div className="side-muted">{roleName}</div>
            <form action={logoutAction}><button className="side-muted mt-2 underline-offset-2 hover:underline">{t('Sign out')}</button></form>
          </div>
        )}
      </aside>
      <div className="min-w-0 flex-1">
        <header className="app-header flex flex-wrap items-center justify-end gap-3 border-b px-4 py-2 text-xs md:px-6">
          {prefs.collapsed && anyLogo && (
            <span className="mr-auto flex items-center gap-2" data-header-logo>
              <BrandLogo urls={logos} tone={branding.logoTone} surface={branding.colors.headerColor} alt={organisation || t('Logo')} className="max-h-7" plateClassName="logo-plate-sm" />
              <span className="text-sm font-semibold">{organisation || t('Grading System')}</span>
            </span>
          )}
          {scopeText !== null && (
            <span className="mr-auto rounded-md border border-amber-300 bg-amber-50 px-2 py-1 font-medium text-amber-900" data-scope>
              {t('Access scope:')} {scopeText}
            </span>
          )}
          {/* two different things: the methodology in force, and whether an evaluation period is running */}
          {active
            ? <span className="flex items-center gap-2" data-header-model><span className="head-muted">{t('Active model:')}</span><span className="font-medium">{active.name}</span><StatusBadge status="ACTIVE" /></span>
            : <span className="font-medium">{t('No active grading model — evaluations cannot be saved until an administrator activates a version.')}</span>}
          <span className="flex items-center gap-2" data-header-period={period?.status === 'ACTIVE' ? 'active' : 'none'}>
            <span className="head-muted">{t('Active evaluation period:')}</span>
            {period?.status === 'ACTIVE' ? <span className="font-medium">{period.name}</span> : <span className="head-muted italic">{t('none')}</span>}
          </span>
          <LanguageSwitch />
          {prefs.collapsed && (
            <form action={logoutAction} className="flex items-center gap-2"><span className="head-muted">{user.name}</span><button className="underline-offset-2 hover:underline">{t('Sign out')}</button></form>
          )}
        </header>
        <main className="mx-auto max-w-[1400px] px-4 py-6 md:px-6">{children}</main>
      </div>
    </div>
  );
}
