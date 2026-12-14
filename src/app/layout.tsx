import type { Metadata } from 'next';
import './globals.css';
import { getLocale } from '@/i18n/server';
import { I18nProvider } from '@/i18n/client';
import { az } from '@/i18n/az';
import { brandingForRequest, themeCss } from '@/server/branding';

export const metadata: Metadata = { title: 'Grading Management System', description: 'Job evaluation, grading and salary structure' };
export const dynamic = 'force-dynamic';

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [locale, branding] = await Promise.all([getLocale(), brandingForRequest()]);
  return (
    <html lang={locale}>
      <head>
        {/* the saved branding overrides the default theme variables of globals.css */}
        <style id="theme" dangerouslySetInnerHTML={{ __html: themeCss(branding.colors) }} />
      </head>
      <body>
        <I18nProvider locale={locale} dict={locale === 'az' ? az : {}}>{children}</I18nProvider>
      </body>
    </html>
  );
}
