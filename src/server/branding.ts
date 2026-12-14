// System branding: logo and colours, stored in the database (table SystemBranding, one row).
// Nothing here takes part in a calculation.

import { cache } from 'react';
import { db } from './db';
import { audit, type AuditEntry, type AuditUser } from './audit';
import { RuleError } from './model-repo';
import { COLOR_KEYS, DEFAULT_COLORS, isHex, themeVariables, type Colors } from '@/lib/color';
import { LOGO_KINDS, type LogoKind, type LogoSet, type LogoTone } from '@/lib/logo';

export const MAX_LOGO_BYTES = 512 * 1024;
const ID = 1;

export interface Branding {
  colors: Colors;
  /** null when no logo is set; the version changes whenever the logo does (cache busting) */
  logo: { name: string; mime: string; url: string } | null;
  /** the main logo and its optional variants for dark and for light backgrounds */
  logos: LogoSet;
  /** whether the main logo itself is dark (made for light backgrounds) or light */
  logoTone: LogoTone;
  isDefault: boolean;
  updatedBy: string | null;
  updatedAt: Date | null;
}

const pick = (row: Record<string, unknown> | null): Colors =>
  Object.fromEntries(COLOR_KEYS.map((k) => [k, row && isHex(row[k]) ? (row[k] as string).toLowerCase() : DEFAULT_COLORS[k]])) as Colors;

/**
 * The branding for rendering, read once per request (the root layout and the app layout both need it).
 * React's cache lives for one request only; writes call getBranding() directly.
 */
export const brandingForRequest = cache((): Promise<Branding> => getBranding());

export async function getBranding(): Promise<Branding> {
  // the image itself is not loaded here; it is served by /api/branding/logo
  const row = await db.systemBranding.findUnique({
    where: { id: ID },
    select: {
      primaryColor: true, secondaryColor: true, accentColor: true, backgroundColor: true, sidebarColor: true, headerColor: true, buttonColor: true,
      logoName: true, logoMime: true, logoTone: true, logoLightName: true, logoLightMime: true, logoDarkName: true, logoDarkMime: true, updatedBy: true, updatedAt: true,
    },
  });
  const colors = pick(row);
  const v = row?.updatedAt.getTime() ?? 0;
  const one = (kind: LogoKind, name?: string | null, mime?: string | null) => (name && mime ? { name, mime, url: `/api/branding/logo?kind=${kind}&v=${v}` } : null);
  const logos: LogoSet = { main: one('main', row?.logoName, row?.logoMime), light: one('light', row?.logoLightName, row?.logoLightMime), dark: one('dark', row?.logoDarkName, row?.logoDarkMime) };
  const any = logos.main || logos.light || logos.dark;
  return { colors, logo: logos.main, logos, logoTone: row?.logoTone === 'light' ? 'light' : 'dark', isDefault: !any && COLOR_KEYS.every((k) => colors[k] === DEFAULT_COLORS[k]), updatedBy: row?.updatedBy ?? null, updatedAt: row?.updatedAt ?? null };
}

/** `:root{…}` rule with the saved colours; values are validated hex codes, never free text. */
export function themeCss(colors: Colors): string {
  return `:root{${Object.entries(themeVariables(colors)).map(([k, v]) => `${k}:${v}`).join(';')}}`;
}

/** Columns of each logo slot. */
const SLOT: Record<LogoKind, { name: string; mime: string; data: string; label: string }> = {
  main: { name: 'logoName', mime: 'logoMime', data: 'logoData', label: 'Logo' },
  light: { name: 'logoLightName', mime: 'logoLightMime', data: 'logoLightData', label: 'Light logo' },
  dark: { name: 'logoDarkName', mime: 'logoDarkMime', data: 'logoDarkData', label: 'Dark logo' },
};

export async function getLogoFile(kind: LogoKind = 'main'): Promise<{ mime: string; bytes: Buffer } | null> {
  const s = SLOT[kind];
  const row = (await db.systemBranding.findUnique({ where: { id: ID } })) as Record<string, unknown> | null;
  const mime = row?.[s.mime], data = row?.[s.data];
  return typeof mime === 'string' && typeof data === 'string' ? { mime, bytes: Buffer.from(data, 'base64') } : null;
}

/**
 * Accepts PNG, JPEG and SVG. The type is decided from the file content, not from the name or the
 * browser. An SVG must not contain anything that could run or load: scripts, event handlers,
 * embedded documents or external references.
 */
export function validateLogo(name: string, bytes: Buffer): { mime: string } {
  if (!bytes.length) throw new RuleError('The logo file is empty.');
  if (bytes.length > MAX_LOGO_BYTES) throw new RuleError(`The logo is larger than {limit} KB.`.replace('{limit}', String(MAX_LOGO_BYTES / 1024)));
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: 'image/jpeg' };
  const text = bytes.toString('utf8').replace(/^﻿/, '');
  if (/^\s*(<\?xml[^>]*\?>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(text)) {
    const unsafe = /<\s*(script|foreignObject|iframe|embed|object|audio|video|link|meta|style)\b|\son\w+\s*=|javascript:|<!ENTITY|(href|src)\s*=\s*["']\s*(?!#|data:image\/(png|jpeg);)/i;
    if (unsafe.test(text)) throw new RuleError('This SVG contains scripts, styles or external references and cannot be used as a logo. Use a plain SVG, or PNG / JPG.');
    return { mime: 'image/svg+xml' };
  }
  void name;
  throw new RuleError('Unsupported logo format. Use PNG, JPG or SVG.');
}

export interface BrandingInput {
  colors: Partial<Record<string, string>>;
  logo?: { name: string; bytes: Buffer } | null;
  removeLogo?: boolean;
  /** the optional variants; `logo` / `removeLogo` above are the main logo */
  variants?: Partial<Record<'light' | 'dark', { file?: { name: string; bytes: Buffer } | null; remove?: boolean }>>;
  logoTone?: LogoTone;
}

export async function saveBranding(input: BrandingInput, user: AuditUser): Promise<Branding> {
  const before = await db.systemBranding.findUnique({ where: { id: ID } });
  const old = pick(before as Record<string, unknown> | null);
  const colors = {} as Colors;
  for (const k of COLOR_KEYS) {
    const v = input.colors[k] ?? old[k];
    if (!isHex(v)) throw new RuleError(`"{value}" is not a valid color. Use the form #RRGGBB.`.replace('{value}', String(v)));
    colors[k] = v.toLowerCase();
  }
  const entries: AuditEntry[] = COLOR_KEYS.filter((k) => old[k] !== colors[k])
    .map((k) => ({ action: 'UPDATE', entity: 'Branding', entityLabel: 'Appearance', field: k, oldValue: old[k], newValue: colors[k] }));

  const logo: Record<string, string | null> = {};
  const was = before as Record<string, string | null> | null;
  for (const kind of LOGO_KINDS) {
    const s = SLOT[kind];
    const file = kind === 'main' ? input.logo : input.variants?.[kind]?.file;
    const remove = kind === 'main' ? input.removeLogo : input.variants?.[kind]?.remove;
    if (file) {
      const { mime } = validateLogo(file.name, file.bytes);
      const name = file.name.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'logo';
      Object.assign(logo, { [s.name]: name, [s.mime]: mime, [s.data]: file.bytes.toString('base64') });
      // the audit entry names the file; the image itself is never written to the log
      entries.push({ action: was?.[s.name] ? 'UPDATE' : 'CREATE', entity: 'Branding', entityLabel: s.label, field: 'logo', oldValue: was?.[s.name] ?? null, newValue: `${name} (${Math.ceil(file.bytes.length / 1024)} KB, ${mime})` });
    } else if (remove && was?.[s.name]) {
      Object.assign(logo, { [s.name]: null, [s.mime]: null, [s.data]: null });
      entries.push({ action: 'DELETE', entity: 'Branding', entityLabel: s.label, field: 'logo', oldValue: was[s.name], newValue: null });
    }
  }
  const oldTone: LogoTone = before?.logoTone === 'light' ? 'light' : 'dark';
  const tone = input.logoTone ?? oldTone;
  if (tone !== oldTone) entries.push({ action: 'UPDATE', entity: 'Branding', entityLabel: 'Logo', field: 'logoTone', oldValue: oldTone, newValue: tone });
  if (entries.length) {
    const data = { ...colors, ...logo, logoTone: tone, updatedBy: user.name };
    await db.systemBranding.upsert({ where: { id: ID }, create: { id: ID, ...data }, update: data });
    await audit(user, entries);
  }
  return getBranding();
}

/** Restores the original colours and removes the logo. */
export async function resetBranding(user: AuditUser): Promise<Branding> {
  return saveBranding({ colors: DEFAULT_COLORS, removeLogo: true, variants: { light: { remove: true }, dark: { remove: true } }, logoTone: 'dark' }, user);
}
