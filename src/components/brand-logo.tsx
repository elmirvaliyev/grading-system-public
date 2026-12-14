import { chooseLogo, type LogoKind, type LogoTone } from '@/lib/logo';

// written out in full so the stylesheet keeps both classes
export const PLATE = { light: 'logo-plate-light', dark: 'logo-plate-dark' } as const;

/**
 * The logo for a given background colour. Its proportions are always kept (object-contain); when
 * the only available logo would not be visible on that background it gets a plate behind it.
 */
export function BrandLogo({ urls, tone, surface, alt, className = 'max-h-12', plateClassName = '' }: {
  urls: Record<LogoKind, string | null>; tone: LogoTone; surface: string; alt: string; className?: string; plateClassName?: string;
}) {
  const choice = chooseLogo(urls, tone, surface);
  if (!choice) return null;
  // eslint-disable-next-line @next/next/no-img-element
  const img = <img src={choice.url} alt={alt} className={`brand-logo ${className}`} data-brand-logo />;
  return choice.plate ? <span className={`logo-plate ${PLATE[choice.plate]} ${plateClassName}`} data-logo-plate={choice.plate}>{img}</span> : img;
}
