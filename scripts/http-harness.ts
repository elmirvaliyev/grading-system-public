// Posts the application's real forms over HTTP (the no-JavaScript path of server actions).
// Used by the isolated checks only; they run against a copy of the database.

import { db } from '@/server/db';
import { abortTest, assertTarget, baseUrl, targetVerified } from './target';

export const BASE = baseUrl();
export { assertTarget };
export const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Kept for the older scripts: the full check is assertTarget(). */
export function requireIsolation() { baseUrl(); }

let failed = 0;
export const check = (ok: boolean, msg: string) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };
export const failures = () => failed;

export const get = async (page: string, cookie: string) => decode(await (await fetch(BASE + page, { headers: { cookie }, redirect: 'manual' })).text());
export const status = async (page: string, cookie: string) => (await fetch(BASE + page, { headers: { cookie }, redirect: 'manual' })).status;

type Fields = Record<string, string | string[] | File>;
interface Options { cookie?: string; button?: string; htmlCookie?: string; omit?: string[] }

/** Finds the first form containing every marker and posts it; `fields` override its inputs, `omit` leaves inputs out. */
export async function submit(page: string, markers: string | string[], fields: Fields, { cookie = '', button, htmlCookie = cookie, omit = [] }: Options = {}) {
  // nothing is posted to a server whose identity has not been verified in this run
  if (!targetVerified()) abortTest('a form submission was attempted before the target application was verified (call assertTarget() first).');
  const html = await (await fetch(BASE + page, { headers: { cookie: htmlCookie } })).text();
  return submitHtml(html, page, markers, fields, { cookie, button, omit });
}

/** The page's HTML as it is now, to post one of its forms later (a replay after the screen no longer offers it). */
export const pageHtml = async (page: string, cookie: string) => (await fetch(BASE + page, { headers: { cookie } })).text();

/** Posts a form of HTML fetched earlier (see submit). */
export async function submitHtml(html: string, page: string, markers: string | string[], fields: Fields, { cookie = '', button, omit = [] }: Omit<Options, 'htmlCookie'> = {}) {
  if (!targetVerified()) abortTest('a form submission was attempted before the target application was verified (call assertTarget() first).');
  const list = Array.isArray(markers) ? markers : [markers];
  const form = [...html.matchAll(/<form[\s\S]*?<\/form>/g)].map((m) => m[0]).find((f) => list.every((mk) => f.includes(mk)));
  if (!form) throw new Error(`No form containing ${list.join(' + ')} on ${page}`);
  const fd = new FormData();
  const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  const skip = (name: string) => decode(name) in fields || omit.includes(decode(name));
  for (const [tag] of form.matchAll(/<input[^>]*>/g)) {
    const name = attr(tag, 'name'), type = attr(tag, 'type') ?? 'text';
    if (!name || skip(name) || /\sdisabled/.test(tag) || type === 'file') continue;
    if ((type === 'checkbox' || type === 'radio') && !/\schecked/.test(tag)) continue;
    fd.append(decode(name), decode(attr(tag, 'value') ?? (type === 'checkbox' ? 'on' : '')));
  }
  for (const [, open, inner] of form.matchAll(/<select([^>]*)>([\s\S]*?)<\/select>/g)) {
    const name = attr(open, 'name');
    if (!name || skip(name) || /\sdisabled/.test(open)) continue;
    const chosen = /<option[^>]*\sselected[^>]*>/.exec(inner)?.[0] ?? /<option[^>]*>/.exec(inner)?.[0] ?? '';
    fd.append(decode(name), decode(attr(chosen, 'value') ?? ''));
  }
  for (const [, open, inner] of form.matchAll(/<textarea([^>]*)>([\s\S]*?)<\/textarea>/g)) {
    const name = attr(open, 'name');
    if (name && !skip(name)) fd.append(decode(name), decode(inner));
  }
  if (button) {
    const btn = [...form.matchAll(/<button[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]).find((b) => b.includes(button));
    const name = btn && attr(btn, 'name');
    if (!name) throw new Error(`No button "${button}"`);
    fd.append(decode(name), '');
  }
  for (const [k, v] of Object.entries(fields)) (Array.isArray(v) ? v : [v]).forEach((x) => (x instanceof File ? fd.append(k, x, x.name) : fd.append(k, x)));
  const res = await fetch(BASE + page, { method: 'POST', body: fd, headers: { cookie }, redirect: 'manual' });
  return { res, body: decode(await res.text()) };
}

export async function signIn(email: string, password: string) {
  const { res } = await submit('/login', 'name="email"', { email, password });
  return /grading_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '')?.[0] ?? '';
}

export async function finish(label: string) {
  console.log(failed ? `\n${failed} check(s) failed` : `\nAll ${label} checks passed`);
  await db.$disconnect();
  process.exit(failed ? 1 : 0);
}
