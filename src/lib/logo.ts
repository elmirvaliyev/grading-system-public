// Which logo to show on which background. Shared by the server pages and the branding preview.

import { luminance } from './color';

export const LOGO_KINDS = ['main', 'light', 'dark'] as const;
export type LogoKind = (typeof LOGO_KINDS)[number];
export type LogoTone = 'dark' | 'light';
export interface LogoFile { name: string; mime: string; url: string }
export type LogoSet = Record<LogoKind, LogoFile | null>;

/** A background counts as dark when white text would be the readable choice on it. */
export const isDarkSurface = (hex: string) => luminance(hex) < 0.4;

export interface LogoChoice { url: string; /** a plate behind the logo, when its own tone would vanish on this background */ plate: 'light' | 'dark' | null }

/**
 * On a dark background: the light logo, else the main logo if it is light, else the main logo on
 * a light plate. On a light background the mirror image. The picture itself is never altered.
 */
export function chooseLogo(urls: Record<LogoKind, string | null>, tone: LogoTone, surface: string): LogoChoice | null {
  const dark = isDarkSurface(surface);
  const fitting = dark ? urls.light : urls.dark;
  if (fitting) return { url: fitting, plate: null };
  if (urls.main) return { url: urls.main, plate: (tone === 'dark') === dark ? (dark ? 'light' : 'dark') : null };
  // only the variant made for the other kind of background exists: show it on a plate of its own kind
  const other = dark ? urls.dark : urls.light;
  return other ? { url: other, plate: dark ? 'light' : 'dark' } : null;
}

export const logoUrls = (set: LogoSet): Record<LogoKind, string | null> => ({ main: set.main?.url ?? null, light: set.light?.url ?? null, dark: set.dark?.url ?? null });
