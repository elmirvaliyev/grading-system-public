'use client';

import { useActionState, useEffect, useMemo, useState } from 'react';
import { resetBrandingAction, saveBrandingAction } from '@/app/actions/branding';
import { useI18n } from '@/i18n/client';
import { COLOR_KEYS, COLOR_LABELS, contrastWarnings, DEFAULT_COLORS, isHex, themeVariables, type ColorKey, type Colors } from '@/lib/color';
import { chooseLogo, LOGO_KINDS, type LogoKind, type LogoSet, type LogoTone } from '@/lib/logo';
import { ConfirmButton, Message, SubmitButton } from './action-form';
import { PLATE } from './brand-logo';

const MAX_KB = 512;
/** [form field, remove flag, title, hint] of each logo slot */
const SLOTS: Record<LogoKind, [string, string, string, string]> = {
  main: ['logo', 'removeLogo', 'Main logo', 'Used everywhere unless a variant below fits the background better.'],
  light: ['logoLight', 'removeLogoLight', 'Light logo (optional)', 'For dark backgrounds, such as a dark sidebar.'],
  dark: ['logoDark', 'removeLogoDark', 'Dark logo (optional)', 'For light backgrounds, such as the login card and a light header.'],
};

/** Average brightness of the visible pixels of an image: is the logo itself dark or light? */
function detectTone(url: string): Promise<LogoTone | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 48; c.height = Math.max(1, Math.round((48 * img.naturalHeight) / Math.max(1, img.naturalWidth)));
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0, c.width, c.height);
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let sum = 0, n = 0;
        for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 40) { sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]; n++; }
        resolve(n ? (sum / n > 150 ? 'light' : 'dark') : null);
      } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function Logo({ urls, tone, surface, className, small = false }: { urls: Record<LogoKind, string | null>; tone: LogoTone; surface: string; className: string; small?: boolean }) {
  const choice = chooseLogo(urls, tone, surface);
  if (!choice) return null;
  // eslint-disable-next-line @next/next/no-img-element
  const img = <img src={choice.url} alt="" className={`brand-logo ${className}`} />;
  return choice.plate ? <span className={`logo-plate ${PLATE[choice.plate]} ${small ? 'logo-plate-sm' : ''}`}>{img}</span> : img;
}

/** Logos, colour pickers with HEX input, and a live preview of the result before saving. */
export function BrandingForm({ colors: saved, logos, logoTone }: { colors: Colors; logos: LogoSet; logoTone: LogoTone }) {
  const { t } = useI18n();
  const [state, formAction] = useActionState(saveBrandingAction, {});
  const [colors, setColors] = useState<Colors>(saved);
  const [text, setText] = useState<Record<string, string>>(saved);
  const [picked, setPicked] = useState<Partial<Record<LogoKind, string>>>({});
  const [notes, setNotes] = useState<Partial<Record<LogoKind, string>>>({});
  const [removed, setRemoved] = useState<Partial<Record<LogoKind, boolean>>>({});
  const [tone, setTone] = useState<LogoTone>(logoTone);
  const stamp = LOGO_KINDS.map((k) => logos[k]?.url ?? '').join('|');

  // after a save or a reset the server sends the stored values
  useEffect(() => { setColors(saved); setText(saved); setRemoved({}); setPicked({}); setNotes({}); setTone(logoTone); }, [saved, stamp, logoTone]);

  const set = (key: ColorKey, value: string) => {
    setText({ ...text, [key]: value });
    if (isHex(value)) setColors({ ...colors, [key]: value.toLowerCase() });
  };
  const invalid = COLOR_KEYS.filter((k) => !isHex(text[k]));
  const warnings = useMemo(() => contrastWarnings(colors), [colors]);
  const vars = themeVariables(colors) as React.CSSProperties;
  const urls = Object.fromEntries(LOGO_KINDS.map((k) => [k, removed[k] ? null : picked[k] ?? logos[k]?.url ?? null])) as Record<LogoKind, string | null>;
  const changed = COLOR_KEYS.some((k) => colors[k] !== saved[k]) || Object.keys(picked).length > 0 || Object.values(removed).some(Boolean) || tone !== logoTone;
  const cancel = () => { setColors(saved); setText(saved); setRemoved({}); setTone(logoTone); };

  const choose = async (kind: LogoKind, f: File | undefined) => {
    if (picked[kind]) URL.revokeObjectURL(picked[kind]!);
    if (!f) { const { [kind]: _p, ...rest } = picked; void _p; setPicked(rest); setNotes({ ...notes, [kind]: '' }); return; }
    const url = URL.createObjectURL(f);
    setRemoved({ ...removed, [kind]: false });
    setPicked({ ...picked, [kind]: url });
    setNotes({ ...notes, [kind]: f.size > MAX_KB * 1024 ? t('This file is larger than {n} KB and will be refused.', { n: MAX_KB }) : `${f.name} · ${Math.ceil(f.size / 1024)} KB` });
    if (kind === 'main') { const found = await detectTone(url); if (found) setTone(found); }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <form action={formAction} className="space-y-4">
        <section className="card p-4" data-logo-section>
          <h2 className="mb-1 text-sm font-semibold text-slate-800">{t('Logo')}</h2>
          <p className="mb-3 text-xs text-slate-500">{t('PNG, JPG or SVG, up to {n} KB each. A logo is never stretched: its proportions are kept. If only one logo is set, it is placed on a contrasting plate wherever its own tone would not be visible.', { n: MAX_KB })}</p>
          <div className="grid gap-3 lg:grid-cols-3">
            {LOGO_KINDS.map((kind) => {
              const [field, removeField, title, hint] = SLOTS[kind];
              const shown = urls[kind];
              // each slot is previewed on the kind of background it is meant for
              const backdrop = kind === 'light' ? '#2f3438' : kind === 'dark' ? '#ffffff' : tone === 'light' ? '#2f3438' : '#ffffff';
              return (
                <div key={kind} className="rounded-md border border-slate-200 p-3" data-logo-slot={kind}>
                  <div className="text-sm font-medium text-slate-800">{t(title)}</div>
                  <p className="mb-2 text-xs text-slate-500">{t(hint)}</p>
                  <div className="mb-2 flex h-20 items-center justify-center rounded-md border border-dashed border-slate-300 p-2" style={{ background: backdrop }}>
                    {shown
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={shown} alt={t(title)} className="brand-logo max-h-16" />
                      : <span className="text-xs text-slate-400">{t('No logo')}</span>}
                  </div>
                  <input type="file" name={field} accept=".png,.jpg,.jpeg,.svg,image/png,image/jpeg,image/svg+xml" className="block w-full text-xs" aria-label={t(title)}
                    onChange={(e) => choose(kind, e.target.files?.[0])} />
                  {notes[kind] && <p className="mt-1 text-xs text-slate-700">{notes[kind]}</p>}
                  {logos[kind] && (
                    <label className="mt-2 flex items-center gap-2 text-xs">
                      <input type="checkbox" name={removeField} checked={!!removed[kind]} onChange={(e) => setRemoved({ ...removed, [kind]: e.target.checked })} /> {t('Remove')} ({logos[kind]!.name})
                    </label>
                  )}
                </div>
              );
            })}
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <label htmlFor="logoTone" className="text-slate-700">{t('The main logo itself is')}</label>
            <select id="logoTone" name="logoTone" value={tone} onChange={(e) => setTone(e.target.value === 'light' ? 'light' : 'dark')} className="input w-auto">
              <option value="dark">{t('dark — made for light backgrounds')}</option>
              <option value="light">{t('light — made for dark backgrounds')}</option>
            </select>
            <span className="text-xs text-slate-500">{t('Detected automatically when you choose a file; change it if the preview looks wrong.')}</span>
          </div>
        </section>

        <section className="card p-4">
          <h2 className="mb-3 text-sm font-semibold text-slate-800">{t('Colors')}</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {COLOR_KEYS.map((k) => (
              <div key={k}>
                <label className="label" htmlFor={`hex-${k}`}>{t(COLOR_LABELS[k][0])}</label>
                <div className="flex items-center gap-2">
                  <input type="color" value={colors[k]} onChange={(e) => set(k, e.target.value)} aria-label={t(COLOR_LABELS[k][0])} className="h-9 w-12 shrink-0 cursor-pointer rounded border border-slate-300 bg-white p-0.5" />
                  <input id={`hex-${k}`} name={k} value={text[k]} onChange={(e) => set(k, e.target.value.trim())} maxLength={7} spellCheck={false}
                    className={`input font-mono ${isHex(text[k]) ? '' : 'border-red-400'}`} placeholder="#RRGGBB" />
                  {colors[k] !== DEFAULT_COLORS[k] && <button type="button" className="btn btn-sm" onClick={() => set(k, DEFAULT_COLORS[k])} title={DEFAULT_COLORS[k]}>{t('Default')}</button>}
                </div>
                <p className="mt-1 text-xs text-slate-500">{t(COLOR_LABELS[k][1])}</p>
              </div>
            ))}
          </div>
          {invalid.length > 0 && <p role="alert" className="mt-3 text-sm text-red-700">{t('Enter colors as #RRGGBB, for example #A22A2C.')}</p>}
        </section>

        <div className="flex flex-wrap items-center gap-2">
          <SubmitButton>{t('Save changes')}</SubmitButton>
          <button type="button" className="btn" disabled={!changed} onClick={cancel}>{t('Cancel')}</button>
        </div>
        <Message state={state} />
      </form>
      {/* its own form, so it sits outside the save form */}
      <div className="xl:col-start-1">
        <ConfirmButton action={resetBrandingAction} hidden={{}} className="btn btn-danger" confirmLabel={t('Reset to default')}
          message={t('Restore the original colors and remove the logo? This applies to everyone immediately.')}>
          {t('Reset to default')}
        </ConfirmButton>
      </div>

      {/* beside the form from the top, not below the reset button */}
      <aside className="space-y-3 xl:col-start-2 xl:row-span-2 xl:row-start-1">
        <section className="card overflow-hidden" aria-label={t('Preview')} data-branding-preview>
          <div className="border-b border-slate-200 px-4 py-2 text-sm font-semibold text-slate-800">{t('Preview')} <span className="font-normal text-slate-500">— {changed ? t('not saved yet') : t('as saved')}</span></div>
          <div style={vars} className="space-y-3 p-3 text-xs">
            <div data-preview="login">
              <div className="mb-1 font-medium text-slate-600">{t('Login page')}</div>
              <div className="flex justify-center rounded-md p-3" style={{ background: 'var(--color-sidebar)' }}>
                <div className="w-40 rounded-lg bg-white p-3 text-slate-900 shadow">
                  <div className="mb-2 flex justify-center"><Logo urls={urls} tone={tone} surface="#ffffff" className="max-h-9" /></div>
                  <div className="mb-1.5 h-2 w-24 rounded bg-slate-200" /><div className="mb-1.5 h-4 rounded border border-slate-200" /><div className="mb-2 h-4 rounded border border-slate-200" />
                  <div className="rounded py-0.5 text-center font-medium" style={{ background: 'var(--color-button)', color: 'var(--on-button)' }}>{t('Sign in')}</div>
                </div>
              </div>
            </div>
            <div data-preview="header">
              <div className="mb-1 font-medium text-slate-600">{t('Header')} <span className="font-normal text-slate-400">— {t('shown when the sidebar is collapsed')}</span></div>
              <div className="flex items-center gap-2 rounded-md border px-3 py-1.5" style={{ background: 'var(--color-header)', color: 'var(--on-header)', borderColor: 'color-mix(in srgb, var(--on-header) 14%, transparent)' }}>
                <Logo urls={urls} tone={tone} surface={colors.headerColor} className="max-h-6" small />
                <span className="font-semibold">{t('Grading System')}</span><span className="ml-auto opacity-70">{t('Active model:')} …</span>
              </div>
            </div>
            <div className="grid grid-cols-[1fr_auto] gap-3">
              <div data-preview="sidebar-expanded">
                <div className="mb-1 font-medium text-slate-600">{t('Expanded sidebar')}</div>
                <div className="flex h-44 overflow-hidden rounded-md border border-slate-200">
                  <div className="flex w-32 shrink-0 flex-col gap-1 p-2" style={{ background: 'var(--color-sidebar)', color: 'var(--on-sidebar)' }}>
                    <div className="mb-1"><Logo urls={urls} tone={tone} surface={colors.sidebarColor} className="max-h-8" /></div>
                    <div className="font-semibold">{t('Grading System')}</div>
                    <div className="rounded px-1.5 py-1" style={{ background: 'color-mix(in srgb, var(--on-sidebar) 15%, transparent)' }}>{t('Dashboard')}</div>
                    <div className="px-1.5 py-1 opacity-80">{t('Positions')}</div>
                  </div>
                  <div className="min-w-0 flex-1 space-y-2 p-2" style={{ background: 'var(--color-background)' }}>
                    <div className="rounded-md border border-slate-200 bg-white p-2">
                      <a className="underline" style={{ color: 'var(--color-primary)' }}>{t('View')}</a>
                      <span className="ml-2 inline-flex h-5 items-center rounded px-1.5 font-semibold" style={{ background: 'var(--color-primary)', color: 'var(--on-primary)' }}>12</span>
                    </div>
                    <div className="flex gap-2">
                      <span className="rounded-md px-2 py-1 font-medium" style={{ background: 'var(--color-button)', color: 'var(--on-button)' }}>{t('Save')}</span>
                    </div>
                    <div className="flex h-12 items-end gap-1 rounded-md border border-slate-200 bg-white p-2">
                      {[40, 70, 55, 90, 30, 60].map((h, i) => <span key={i} className="w-3 rounded-t" style={{ height: `${h}%`, background: i % 2 ? 'var(--color-accent)' : 'var(--color-secondary)' }} />)}
                    </div>
                  </div>
                </div>
              </div>
              <div data-preview="sidebar-collapsed">
                <div className="mb-1 font-medium text-slate-600">{t('Collapsed sidebar')}</div>
                <div className="flex h-44 w-12 flex-col items-center gap-2 rounded-md p-1.5" style={{ background: 'var(--color-sidebar)', color: 'var(--on-sidebar)' }}>
                  <Logo urls={urls} tone={tone} surface={colors.sidebarColor} className="max-h-6" small />
                  {[0, 1, 2, 3].map((i) => <span key={i} className="h-3.5 w-3.5 rounded-sm" style={{ background: 'color-mix(in srgb, var(--on-sidebar) 55%, transparent)' }} />)}
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="card p-4 text-sm" aria-live="polite">
          <h2 className="mb-2 text-sm font-semibold text-slate-800">{t('Readability')}</h2>
          <p className="text-xs text-slate-500">{t('Text on the sidebar, header and buttons switches between dark and light automatically to stay readable.')}</p>
          {warnings.length === 0 ? <p className="mt-2 text-emerald-700">{t('No contrast problems found.')}</p> : (
            <ul className="mt-2 space-y-1.5">
              {warnings.map((w) => (
                <li key={w.key + w.against} className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
                  {t(w.message)} — {t('contrast {ratio}:1', { ratio: w.ratio.toFixed(1) })}
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
}
