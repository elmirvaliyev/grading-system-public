import { redirect } from 'next/navigation';
import { getSession } from '@/server/auth';
import { getBranding } from '@/server/branding';
import { getI18n } from '@/i18n/server';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { LanguageSwitch } from '@/components/language-switch';
import { BrandLogo } from '@/components/brand-logo';
import { logoUrls } from '@/lib/logo';
import { loginAction } from '../actions/auth';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  if (await getSession()) redirect('/');
  const [{ t }, branding] = await Promise.all([getI18n(), getBranding()]);
  return (
    <div className="app-sidebar flex min-h-screen items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-xl bg-white p-7 text-slate-900 shadow-xl">
        {/* the card is white, so the logo for light backgrounds is used */}
        <div className="mb-4 flex justify-center"><BrandLogo urls={logoUrls(branding.logos)} tone={branding.logoTone} surface="#ffffff" alt={t('Logo')} className="max-h-16" /></div>
        <div className="flex items-start justify-between gap-3">
          <h1 className="text-lg font-semibold text-slate-900">{t('Grading Management System')}</h1>
          <LanguageSwitch />
        </div>
        <p className="mb-5 mt-1 text-sm text-slate-500">{t('Sign in to continue')}</p>
        <ActionForm action={loginAction} className="space-y-4">
          <div>
            <label className="label" htmlFor="email">{t('E-mail')}</label>
            <input id="email" name="email" type="email" required autoFocus className="input" autoComplete="username" />
          </div>
          <div>
            <label className="label" htmlFor="password">{t('Password')}</label>
            <input id="password" name="password" type="password" required className="input" autoComplete="current-password" />
          </div>
          <SubmitButton className="btn btn-primary w-full">{t('Sign in')}</SubmitButton>
        </ActionForm>
      </div>
    </div>
  );
}
