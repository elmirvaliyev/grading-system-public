'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { toggleSectionAction, toggleSidebarAction } from '@/app/actions/platform';
import { useI18n } from '@/i18n/client';
import { ICONS } from '@/platform/icons';
import type { MenuNode } from '@/platform/menu';

export function Icon({ name, className = 'h-4 w-4' }: { name: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={`shrink-0 ${className}`} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={ICONS[name] ?? ICONS.dot} />
    </svg>
  );
}

const flatten = (nodes: MenuNode[]): MenuNode[] => nodes.flatMap((n) => (n.href ? [n] : flatten(n.children)));

/**
 * The navigation: sections fold like an accordion and the whole sidebar collapses to icons.
 * Both states are saved on the user (server actions), so they survive navigation and sign-in.
 * The collapse control is always rendered, in both modes.
 */
export function Sidebar({ menu, collapsed, closed }: { menu: MenuNode[]; collapsed: boolean; closed: number[] }) {
  const path = usePathname();
  const { t } = useI18n();
  const links = flatten(menu);
  // the most specific matching link is the active one (e.g. /admin/users rather than /admin)
  const current = links.map((l) => l.href!).filter((h) => (h === '/' ? path === '/' : path === h || path.startsWith(`${h}/`))).sort((a, b) => b.length - a.length)[0];

  const link = (n: MenuNode, depth: number) => (
    <Link key={n.id} href={n.href!} title={collapsed ? n.title : undefined} aria-label={n.title} data-nav-link
      className={`side-link flex items-center gap-2 ${n.href === current ? 'side-link-active' : ''} ${collapsed ? 'justify-center px-0' : ''}`}
      style={collapsed ? undefined : { paddingLeft: `${0.5 + depth * 0.75}rem` }}>
      <Icon name={n.icon} />
      {!collapsed && <span className="truncate">{n.title}</span>}
    </Link>
  );

  const render = (nodes: MenuNode[], depth: number): React.ReactNode => nodes.map((n) => {
    if (n.href) return link(n, depth);
    const open = !closed.includes(n.id);
    if (collapsed) {
      // icons only: every section's links stay reachable, separated by a thin rule
      return <div key={n.id} className="side-rule mt-2 border-t pt-2" title={n.title}>{render(n.children, depth)}</div>;
    }
    return (
      <div key={n.id} data-section={n.id} data-open={open}>
        <form action={toggleSectionAction}>
          <input type="hidden" name="id" value={n.id} />
          <button className="side-link flex w-full items-center gap-2 text-left" aria-expanded={open} style={{ paddingLeft: `${0.5 + depth * 0.75}rem` }}>
            <Icon name={n.icon} />
            <span className="flex-1 truncate font-medium">{n.title}</span>
            <svg viewBox="0 0 24 24" className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" strokeWidth={2} aria-hidden><path d="M9 6l6 6-6 6" /></svg>
          </button>
        </form>
        {open && <div className="mt-0.5 space-y-0.5">{render(n.children, depth + 1)}</div>}
      </div>
    );
  });

  return (
    <>
      <nav className={`flex-1 space-y-0.5 overflow-y-auto py-3 ${collapsed ? 'px-1.5' : 'px-2'}`} aria-label={t('Main navigation')}>{render(menu, 0)}</nav>
      <form action={toggleSidebarAction} className="side-rule border-t p-2">
        <button className={`side-link flex w-full items-center gap-2 ${collapsed ? 'justify-center px-0' : ''}`} data-sidebar-toggle
          title={collapsed ? t('Expand sidebar') : t('Collapse sidebar')} aria-label={collapsed ? t('Expand sidebar') : t('Collapse sidebar')}>
          <svg viewBox="0 0 24 24" className={`h-4 w-4 shrink-0 ${collapsed ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth={2} aria-hidden><path d="M15 6l-6 6 6 6M20 4v16" /></svg>
          {!collapsed && <span>{t('Collapse sidebar')}</span>}
        </button>
      </form>
    </>
  );
}
