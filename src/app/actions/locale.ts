'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { db } from '@/server/db';
import { getSession } from '@/server/auth';
import { isLocale } from '@/i18n/core';
import { LOCALE_COOKIE } from '@/i18n/server';

/** Saves the language on the user's profile so it follows them to every session and device. */
export async function setLocaleAction(fd: FormData) {
  const locale = fd.get('locale');
  if (!isLocale(locale)) return;
  (await cookies()).set(LOCALE_COOKIE, locale, { path: '/', sameSite: 'lax', maxAge: 60 * 60 * 24 * 365 });
  const user = await getSession();
  if (user) await db.user.update({ where: { id: user.id }, data: { locale } });
  revalidatePath('/', 'layout');
}
