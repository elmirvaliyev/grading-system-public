// The navigation menu, read from the database and filtered for the current user.
// A link is shown only when the user could actually open it; the pages themselves repeat the check.

import { db } from '@/server/db';
import type { Locale } from '@/i18n/core';
import { decide, entityRes, levelsOfRoute, moduleRes, routeResource, type GrantSet } from './permissions';
import { pageAccess } from './pages';

export interface MenuNode { id: number; title: string; icon: string; href: string | null; children: MenuNode[] }
interface Who { id: number; role: string; roleCode: string }


export async function buildMenu(user: Who, grants: GrantSet, locale: Locale): Promise<MenuNode[]> {
  const [items, pages, modules, entities] = await Promise.all([
    db.menuItem.findMany({ where: { active: true, visible: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
    db.page.findMany({ include: { module: true } }),
    db.module.findMany(),
    db.entity.findMany({ include: { module: true } }),
  ]);
  // a Platform Owner is not a member of a company and has no company menu
  if (user.role === 'PLATFORM') return [];
  const isAdmin = user.role === 'ADMIN';
  const pageById = new Map(pages.map((p) => [p.id, p]));
  const moduleById = new Map(modules.map((m) => [m.id, m]));
  const see = (resource: string, parent?: string | null) => decide(grants, isAdmin, resource, 'VIEW', parent);

  const leafVisible = (it: (typeof items)[number]): string | null => {
    const roles = JSON.parse(it.roles) as string[];
    if (roles.length && !isAdmin && !roles.includes(user.roleCode)) return null;
    const mod = it.moduleId ? moduleById.get(it.moduleId) : null;
    if (mod && (!mod.active || !see(moduleRes(mod.code)))) return null;
    if (it.pageId) {
      const page = pageById.get(it.pageId);
      if (!page || page.status !== 'PUBLISHED' || (page.module && !page.module.active)) return null;
      return pageAccess(page, page.module?.code ?? null, user, grants) ? `/p/${page.slug}` : null;
    }
    const route = it.route ?? '';
    if (!route) return null;
    // the same permission-level rule the page itself applies
    const levels = levelsOfRoute(route);
    if (levels && !levels.includes(user.role)) return null;
    const builtIn = routeResource(route);
    if (builtIn && !see(builtIn.resource, builtIn.parent)) return null;
    if (route.startsWith('/e/')) {
      const e = entities.find((x) => x.code === route.slice(3));
      if (!e || !e.active || (e.module && !e.module.active) || !see(entityRes(e.code), e.module?.code)) return null;
    }
    return route;
  };

  const build = (parentId: number | null, depth: number): MenuNode[] => items.filter((i) => i.parentId === parentId).flatMap((it): MenuNode[] => {
    const title = (locale === 'az' ? it.titleAz : it.titleEn) || it.titleEn || it.titleAz;
    if (it.type === 'SECTION') {
      const mod = it.moduleId ? moduleById.get(it.moduleId) : null;
      if (mod && !mod.active) return [];
      const children = depth < 4 ? build(it.id, depth + 1) : [];
      // a section without anything the user may open is not shown at all
      return children.length ? [{ id: it.id, title, icon: it.icon, href: null, children }] : [];
    }
    const href = leafVisible(it);
    return href ? [{ id: it.id, title, icon: it.icon, href, children: [] }] : [];
  });
  return build(null, 0);
}

/** Sidebar preferences kept on the user: collapsed to icons, and which sections are folded (all open by default). */
export interface UiPrefs { collapsed: boolean; closed: number[] }
export function readPrefs(raw: string | null | undefined): UiPrefs {
  try {
    const p = JSON.parse(raw || '{}') as Partial<UiPrefs>;
    return { collapsed: p.collapsed === true, closed: Array.isArray(p.closed) ? p.closed.map(Number).filter(Number.isInteger) : [] };
  } catch {
    return { collapsed: false, closed: [] };
  }
}
