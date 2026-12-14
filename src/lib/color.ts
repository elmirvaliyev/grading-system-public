// Colour helpers shared by the server (theme variables) and the branding form (live preview).

export const COLOR_KEYS = ['primaryColor', 'secondaryColor', 'accentColor', 'backgroundColor', 'sidebarColor', 'headerColor', 'buttonColor'] as const;
export type ColorKey = (typeof COLOR_KEYS)[number];
export type Colors = Record<ColorKey, string>;

/** The original design of the application. */
export const DEFAULT_COLORS: Colors = {
  primaryColor: '#2a5bd0',
  secondaryColor: '#2a78d6',
  accentColor: '#eb6834',
  backgroundColor: '#f8fafc',
  sidebarColor: '#172a5c',
  headerColor: '#ffffff',
  buttonColor: '#2a5bd0',
};

export const COLOR_LABELS: Record<ColorKey, [string, string]> = {
  primaryColor: ['Primary color', 'Links, active tabs, highlights and grade badges'],
  secondaryColor: ['Secondary color', 'First data series in charts'],
  accentColor: ['Accent color', 'Second data series in charts'],
  backgroundColor: ['Background', 'Page background behind the cards'],
  sidebarColor: ['Sidebar', 'Navigation sidebar and the login page'],
  headerColor: ['Header', 'Top bar'],
  buttonColor: ['Button color', 'Main action buttons'],
};

export const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

/** WCAG relative luminance of a #rrggbb colour. */
export function luminance(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Text colour that stays readable on the given background. White or the app's dark ink when
 * either reaches 4.5:1; on mid-tones, where neither does, pure black or white — one of those two
 * always reaches at least 4.58:1.
 */
export function readableOn(bg: string): string {
  const white = contrast(bg, '#ffffff'), ink = contrast(bg, '#0f172a');
  if (white >= ink && white >= 4.5) return '#ffffff';
  if (ink >= 4.5) return '#0f172a';
  return white >= contrast(bg, '#000000') ? '#ffffff' : '#000000';
}

/** CSS custom properties for a colour set, including the automatically chosen text colours. */
export function themeVariables(c: Colors): Record<string, string> {
  return {
    '--color-primary': c.primaryColor,
    '--color-secondary': c.secondaryColor,
    '--color-accent': c.accentColor,
    '--color-background': c.backgroundColor,
    '--color-sidebar': c.sidebarColor,
    '--color-header': c.headerColor,
    '--color-button': c.buttonColor,
    '--on-primary': readableOn(c.primaryColor),
    '--on-sidebar': readableOn(c.sidebarColor),
    '--on-header': readableOn(c.headerColor),
    '--on-button': readableOn(c.buttonColor),
  };
}

export interface ContrastWarning { key: ColorKey; against: string; ratio: number; message: string }

/**
 * Combinations the automatic text colour cannot fix: coloured text or marks sitting directly on a
 * surface. Each warning names the two colours and the measured ratio.
 */
export function contrastWarnings(c: Colors): ContrastWarning[] {
  const out: ContrastWarning[] = [];
  const check = (key: ColorKey, against: string, min: number, message: string) => {
    const ratio = contrast(c[key], against);
    if (ratio < min) out.push({ key, against, ratio, message });
  };
  check('primaryColor', '#ffffff', 4.5, 'Primary color on white cards: links and active tabs may be hard to read');
  check('primaryColor', c.backgroundColor, 3, 'Primary color on the page background has low contrast');
  check('secondaryColor', '#ffffff', 3, 'Secondary color on white: chart marks may be hard to see');
  check('accentColor', '#ffffff', 3, 'Accent color on white: chart marks may be hard to see');
  if (contrast(c.backgroundColor, '#0f172a') < 7) out.push({ key: 'backgroundColor', against: '#0f172a', ratio: contrast(c.backgroundColor, '#0f172a'), message: 'Background is dark: page text is designed for a light background' });
  return out;
}
