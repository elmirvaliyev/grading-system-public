import Link from 'next/link';
import { getI18n } from '@/i18n/server';

/** The page links under a list that is shown one page at a time (`link(p)` keeps the list's filters). */
export async function Pager({ current, pages, link }: { current: number; pages: number; link: (p: number) => string }) {
  if (pages <= 1) return null;
  const { t } = await getI18n();
  return (
    <div className="mt-3 flex items-center gap-2 text-sm" data-pager data-pages={pages}>
      {current > 1 && <Link className="btn btn-sm" href={link(current - 1)}>← {t('Previous')}</Link>}
      <span className="text-slate-600">{t('Page {p} of {n}', { p: current, n: pages })}</span>
      {current < pages && <Link className="btn btn-sm" href={link(current + 1)}>{t('Next')} →</Link>}
    </div>
  );
}

/** One page of a list already filtered: the page number is kept inside 1..pages. */
export function pageOf<T>(rows: T[], wanted: string | undefined, size: number) {
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(Math.max(1, Number(wanted) || 1), pages);
  return { pages, current, rows: rows.slice((current - 1) * size, current * size) };
}
