// Roadmap phase A — navigation: Organisational Structure, Positions and Employees are their own
// Core HR menu entries. Fresh installations get it from the defaults; existing menus are moved by
// ensurePlatformDefaults without losing data or administrator changes. Routes and permissions are
// unchanged (Structure and Positions still need VIEW on the grading module).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let P: typeof import('@/platform/permissions');
let M: typeof import('@/platform/menu');
let D: typeof import('@/platform/defaults');
let viewer: { id: number; role: string; roleCode: string };
const admin = { id: 0, role: 'ADMIN', roleCode: 'ADMIN' };
type Node = Awaited<ReturnType<typeof import('@/platform/menu').buildMenu>>[number];
const section = (menu: Node[], title: string) => menu.find((n) => n.title === title);
const links = (n: Node | undefined) => (n?.children ?? []).map((c) => c.href);
// the structure archive (docs/11 step F) follows the structure
const CORE_ORDER = ['/structures', '/structures/archive', '/positions', '/core/employees', '/core/data-quality'];

beforeAll(async () => {
  testDb = await useTestDatabase('navigation');
  db = (await import('@/server/db')).db;
  [P, M, D] = await Promise.all([import('@/platform/permissions'), import('@/platform/menu'), import('@/platform/defaults')]);
  const v = await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } });
  viewer = { id: v.id, role: 'VIEWER', roleCode: 'VIEWER' };
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('Core HR navigation (phase A)', () => {
  it('a new installation shows Structure, Positions, Employees and Data quality under Core HR, not under Grading', async () => {
    const menu = await M.buildMenu(admin, await P.loadGrants(admin), 'en');
    expect(links(section(menu, 'Core HR'))).toEqual(CORE_ORDER);
    const grading = links(section(menu, 'Grading'));
    expect(grading).toEqual(expect.arrayContaining(['/evaluation', '/grading', '/grade-structure', '/salary-structure', '/budget', '/what-if']));
    expect(grading).not.toContain('/positions');
    expect(grading).not.toContain('/structures');
    const az = await M.buildMenu(admin, await P.loadGrants(admin), 'az');
    expect(section(az, 'Əsas HR')?.children.map((c) => c.title)).toEqual(['Təşkilati struktur', 'Struktur arxivi', 'Vəzifələr', 'İşçilər', 'Məlumat keyfiyyəti']);
    expect(await db.menuItem.count({ where: { route: { in: ['/positions', '/structures'] } } })).toBe(2); // no second copy
  });

  it('an existing menu in the old layout is moved without losing data; running it again changes nothing', async () => {
    const grading = await db.menuItem.findFirstOrThrow({ where: { parentId: null, type: 'SECTION', module: { code: 'grading' } } });
    const core = await db.menuItem.findFirstOrThrow({ where: { route: '/core/employees' } });
    // rebuild the layout of a database configured before phase A
    await db.menuItem.update({ where: { id: core.parentId! }, data: { titleAz: 'Əsas HR məlumatları' } });
    await db.menuItem.updateMany({ where: { route: { in: ['/positions', '/structures'] } }, data: { parentId: grading.id } });
    const before = await db.menuItem.count();
    expect(await D.ensurePlatformDefaults()).toEqual(['menu: Core HR title', 'menu: 2 link(s) moved from Grading to Core HR']);
    expect(await db.menuItem.count()).toBe(before);
    const menu = await M.buildMenu(admin, await P.loadGrants(admin), 'az');
    expect(links(section(menu, 'Əsas HR'))).toEqual(CORE_ORDER);
    expect(await D.ensurePlatformDefaults()).toEqual([]);
  });

  it('a link or title an administrator changed is left as it is', async () => {
    const custom = await db.menuItem.create({ data: { type: 'SECTION', titleAz: 'Mənim bölməm', titleEn: 'My section', sortOrder: 60 } });
    const positions = await db.menuItem.findFirstOrThrow({ where: { route: '/positions' } });
    const core = await db.menuItem.findUniqueOrThrow({ where: { id: positions.parentId! } });
    await db.menuItem.update({ where: { id: positions.id }, data: { parentId: custom.id } });
    await db.menuItem.update({ where: { id: core.id }, data: { titleAz: 'HR məlumatları' } });
    expect(await D.ensurePlatformDefaults()).toEqual([]);
    expect((await db.menuItem.findUniqueOrThrow({ where: { id: positions.id } })).parentId).toBe(custom.id);
    expect((await db.menuItem.findUniqueOrThrow({ where: { id: core.id } })).titleAz).toBe('HR məlumatları');
    // restore
    await db.menuItem.update({ where: { id: positions.id }, data: { parentId: core.id } });
    await db.menuItem.update({ where: { id: core.id }, data: { titleAz: 'Əsas HR' } });
    await db.menuItem.delete({ where: { id: custom.id } });
  });

  it('the menu follows the route rule: Structure and Positions have their own resources (B1), grading stays separate', async () => {
    expect(P.routeResource('/positions')).toEqual({ resource: 'core:positions', parent: 'core' });
    expect(P.routeResource('/positions/12')).toEqual({ resource: 'core:positions', parent: 'core' });
    expect(P.routeResource('/structures')).toEqual({ resource: 'core:structure', parent: 'core' });
    expect(P.routeResource('/evaluation/3')).toEqual({ resource: 'module:grading', parent: null });
    expect(P.levelsOfRoute('/positions')).toBeNull();
    // a viewer without the grading module keeps the whole Core HR section, but no Grading section
    await P.setGrants('USER', String(viewer.id), P.moduleRes('grading'), { VIEW: 'deny' });
    const menu = await M.buildMenu(viewer, await P.loadGrants(viewer), 'en');
    expect(links(section(menu, 'Core HR'))).toEqual(CORE_ORDER);
    expect(section(menu, 'Grading')).toBeUndefined();
    // without the positions resource, Positions disappears from the menu (and the page refuses it)
    await P.setGrants('USER', String(viewer.id), P.moduleRes('grading'), { VIEW: 'inherit' });
    await P.setGrants('USER', String(viewer.id), 'core:positions', { VIEW: 'deny' });
    const noPositions = await M.buildMenu(viewer, await P.loadGrants(viewer), 'en');
    expect(links(section(noPositions, 'Core HR'))).toEqual(['/structures', '/structures/archive', '/core/employees', '/core/data-quality']);
    expect(await P.can(viewer, 'core:positions', 'VIEW', 'core')).toBe(false);
    await P.setGrants('USER', String(viewer.id), 'core:positions', { VIEW: 'inherit' });
  });
});
