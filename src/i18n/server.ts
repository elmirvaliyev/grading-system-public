import { cache } from 'react';
import { cookies } from 'next/headers';
import { getSession } from '@/server/auth';
import { az } from './az';
import { DEFAULT_LOCALE, isLocale, makeT, makeTm, type Locale } from './core';

export const LOCALE_COOKIE = 'grading_lang';

/** The signed-in user's saved language, else the language cookie (login page), else English. */
export const getLocale = cache(async (): Promise<Locale> => {
  const user = await getSession();
  if (user && isLocale(user.locale)) return user.locale;
  const c = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(c) ? c : DEFAULT_LOCALE;
});

export async function getI18n() {
  const locale = await getLocale();
  return { locale, t: makeT(locale, az), tm: makeTm(locale, az) };
}
