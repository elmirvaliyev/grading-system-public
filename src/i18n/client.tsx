'use client';

import { createContext, useContext, useMemo } from 'react';
import { makeT, makeTm, type Dict, type Locale, type T } from './core';

const Ctx = createContext<{ locale: Locale; t: T; tm: (m: string) => string }>({ locale: 'en', t: (k) => k, tm: (m) => m });

export function I18nProvider({ locale, dict, children }: { locale: Locale; dict: Dict; children: React.ReactNode }) {
  const value = useMemo(() => ({ locale, t: makeT(locale, dict), tm: makeTm(locale, dict) }), [locale, dict]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const useI18n = () => useContext(Ctx);
