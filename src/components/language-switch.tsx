'use client';

import { setLocaleAction } from '@/app/actions/locale';
import { useI18n } from '@/i18n/client';
import { LOCALES } from '@/i18n/core';

/** AZ | EN. Saved to the user's profile (or a cookie on the login page). Uses the text colour of its surroundings. */
export function LanguageSwitch() {
  const { locale } = useI18n();
  return (
    <form action={setLocaleAction} className="flex items-center gap-0.5 text-xs" aria-label="Language">
      {LOCALES.map((l, i) => (
        <span key={l} className="flex items-center">
          {i > 0 && <span className="px-1 opacity-40">|</span>}
          <button name="locale" value={l} aria-pressed={locale === l}
            className={`rounded px-1.5 py-0.5 font-semibold uppercase ${locale === l ? 'underline decoration-2 underline-offset-4' : 'opacity-60 hover:opacity-100'}`}>
            {l}
          </button>
        </span>
      ))}
    </form>
  );
}
