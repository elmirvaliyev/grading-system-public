// Translation core, usable on server and client.
// Keys are the English texts themselves, so English needs no dictionary and a missing Azerbaijani
// entry falls back to English. Placeholders use {name}.

export type Locale = 'en' | 'az';
export const LOCALES: Locale[] = ['az', 'en'];
export const DEFAULT_LOCALE: Locale = 'en';
export type Dict = Record<string, string>;
export type Params = Record<string, string | number | null | undefined>;
export type T = (key: string, params?: Params) => string;

export const isLocale = (v: unknown): v is Locale => v === 'en' || v === 'az';

function fill(text: string, params?: Params) {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k] ?? '') : m));
}

export function makeT(locale: Locale, dict: Dict): T {
  return (key, params) => fill(locale === 'az' ? dict[key] ?? key : key, params);
}

const escape = (s: string) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
const compiled = new WeakMap<Dict, { re: RegExp; names: string[]; key: string }[]>();

function templates(dict: Dict) {
  let list = compiled.get(dict);
  if (!list) {
    list = Object.keys(dict).filter((k) => /\{\w+\}/.test(k)).map((key) => {
      const names: string[] = [];
      const re = new RegExp('^' + key.split(/(\{\w+\})/).map((part) => {
        const m = /^\{(\w+)\}$/.exec(part);
        if (m) { names.push(m[1]); return '([\\s\\S]+?)'; }
        return escape(part);
      }).join('') + '$');
      return { re, names, key };
    }).sort((a, b) => b.key.replace(/\{\w+\}/g, '').length - a.key.replace(/\{\w+\}/g, '').length);
    compiled.set(dict, list);
  }
  return list;
}

/**
 * Translates a message that was produced in English somewhere else (server errors, notes):
 * exact match first, then "{placeholder}" templates, then lists joined by "; ".
 */
export function makeTm(locale: Locale, dict: Dict): (message: string) => string {
  const tm = (msg: string, depth = 0): string => {
    if (locale === 'en' || !msg || depth > 4) return msg;
    if (dict[msg]) return dict[msg];
    for (const { re, names, key } of templates(dict)) {
      const m = re.exec(msg);
      if (!m) continue;
      const params: Params = {};
      names.forEach((n, i) => { params[n] = tm(m[i + 1], depth + 1); });
      return fill(dict[key], params);
    }
    if (msg.includes('; ')) return msg.split('; ').map((p) => tm(p, depth + 1)).join('; ');
    return msg;
  };
  return (msg) => tm(msg);
}

/** Display name of an admin-managed item: the language-specific field, else the canonical one. */
export function localized(item: { name?: string | null; nameAz?: string | null; nameEn?: string | null; label?: string | null; labelAz?: string | null; labelEn?: string | null }, locale: Locale): string {
  const base = item.name ?? item.label ?? '';
  const az = item.nameAz ?? item.labelAz, en = item.nameEn ?? item.labelEn;
  return (locale === 'az' ? az : en) || base;
}
