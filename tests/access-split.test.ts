// Roadmap B1 — Organisational Structure and Positions get rights of their own, split from grading.
// Proves on throw-away databases that nobody gains or loses anything (every role, every user, every
// action; role level, role grants, user grants and inheritance together), for a new installation
// and for the update of an existing one; that the split runs once and leaves later administrator
// changes alone; and that seeing positions does not give access to grading.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let P: typeof import('@/platform/permissions');
let D: typeof import('@/platform/defaults');
let M: typeof import('@/platform/menu');

type Subject = { id: number; role: string; roleCode: string; label: string };
const RES = ['core:structure', 'core:positions'];

/** Every subject's effective right per action: on the grading module (before) or on the new resources (after). */
async function matrix(subjects: Subject[], side: 'grading' | 'core') {
  const out: Record<string, boolean> = {};
  for (const s of subjects) {
    const g = await P.loadGrants(s);
    for (const a of P.ACTIONS) {
      if (side === 'grading') { for (const r of RES) out[`${s.label}|${r}|${a}`] = P.decide(g, s.role === 'ADMIN', P.moduleRes('grading'), a); }
      else for (const r of RES) out[`${s.label}|${r}|${a}`] = P.decide(g, s.role === 'ADMIN', r, a, 'core');
    }
  }
  return out;
}
async function subjects(): Promise<Subject[]> {
  const roles = await db.role.findMany();
  const users = await db.user.findMany({ where: { platformOwner: false } });
  const level = new Map(roles.map((r) => [r.code, r.permission]));
  // role subjects have no user grants (id 0); user subjects carry their own grants
  return [...roles.map((r) => ({ id: 0, role: r.permission, roleCode: r.code, label: `role:${r.code}` })),
    ...users.map((u) => ({ id: u.id, role: level.get(u.role) ?? 'VIEWER', roleCode: u.role, label: `user:${u.email}` }))];
}

beforeAll(async () => {
  testDb = await useTestDatabase('access_split');
  db = (await import('@/server/db')).db;
  [P, D, M] = await Promise.all([import('@/platform/permissions'), import('@/platform/defaults'), import('@/platform/menu')]);
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('new installation', () => {
  it('the split ran at setup: every role and user has on Structure / Positions exactly their grading rights', async () => {
    expect(await db.systemSetting.findUnique({ where: { key: D.CORE_ACCESS_MARKER } })).not.toBeNull();
    const s = await subjects();
    expect(await matrix(s, 'core')).toEqual(await matrix(s, 'grading'));
    // the default roles concretely
    const hr = s.find((x) => x.label === 'role:HR')!, viewer = s.find((x) => x.label === 'role:VIEWER')!;
    expect(await P.can(hr, 'core:positions', 'DELETE', 'core')).toBe(true);   // HR had DELETE on grading (core module alone has none)
    expect(await P.can(viewer, 'core:positions', 'EDIT', 'core')).toBe(false);
    expect(await P.can(viewer, 'core:structure', 'EXPORT', 'core')).toBe(true);
  });
});

describe('update of an existing installation', () => {
  let before: Record<string, boolean>;
  it('nobody gains or loses a right — custom roles, user overrides and inheritance included', async () => {
    // rebuild the state before B1: no marker, no grants on the new resources
    await db.systemSetting.delete({ where: { key: D.CORE_ACCESS_MARKER } });
    await db.permissionGrant.deleteMany({ where: { resource: { in: RES } } });
    // situations the defaults do not have
    const company = (await db.company.findFirstOrThrow()).id;
    await db.role.create({ data: { companyId: company, code: 'AUDITOR', nameAz: 'Auditor', nameEn: 'Auditor', permission: 'VIEWER' } });
    await db.permissionGrant.createMany({ data: [
      { subjectType: 'ROLE', subjectKey: 'AUDITOR', resource: 'module:grading', action: 'VIEW', allow: true },   // grading: view, no export
      { subjectType: 'ROLE', subjectKey: 'AUDITOR', resource: 'module:core', action: 'VIEW', allow: true },
      { subjectType: 'ROLE', subjectKey: 'AUDITOR', resource: 'module:core', action: 'EXPORT', allow: true },   // core would give export
    ] });
    await db.role.create({ data: { companyId: company, code: 'CORE_ONLY', nameAz: 'Yalnız HR', nameEn: 'Core only', permission: 'VIEWER' } });
    // no grading at all: stored as an explicit denial (a role with no grading rows at all would get the
    // default grading rights from ensurePlatformDefaults — existing behaviour, independent of B1)
    await db.permissionGrant.createMany({ data: [{ subjectType: 'ROLE', subjectKey: 'CORE_ONLY', resource: 'module:core', action: 'VIEW', allow: true }, { subjectType: 'ROLE', subjectKey: 'CORE_ONLY', resource: 'module:grading', action: 'VIEW', allow: false }] });
    const viewer = await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } });
    const hr = await db.user.findUniqueOrThrow({ where: { email: 'hr@grading.local' } });
    await P.setGrants('USER', String(viewer.id), 'module:grading', { VIEW: 'deny' });  // a user denied grading
    await P.setGrants('USER', String(hr.id), 'module:core', { VIEW: 'deny', EDIT: 'deny' }); // a user denied core, allowed grading
    const auditor = await db.user.create({ data: { companyId: company, email: 'auditor@grading.local', name: 'Auditor', role: 'AUDITOR', passwordHash: 'x' } });
    void auditor;

    const s = await subjects();
    before = await matrix(s, 'grading');
    const done = await D.ensurePlatformDefaults();
    expect(done.some((d) => d.startsWith('permissions: structure and positions split from grading'))).toBe(true);
    expect(await matrix(s, 'core')).toEqual(before);
    // the cases above, concretely
    const by = (l: string) => s.find((x) => x.label === l)!;
    expect(await P.can(by('role:AUDITOR'), 'core:positions', 'EXPORT', 'core')).toBe(false); // did not gain export from core
    expect(await P.can(by('role:CORE_ONLY'), 'core:positions', 'VIEW', 'core')).toBe(false); // did not gain positions from core
    expect(await P.can(by('user:viewer@grading.local'), 'core:positions', 'VIEW', 'core')).toBe(false); // the user denial carried over
    expect(await P.can(by('user:hr@grading.local'), 'core:positions', 'EDIT', 'core')).toBe(true);     // did not lose positions by the core denial
    // the change is audited and marked
    expect(await db.auditLog.count({ where: { description: { startsWith: 'B1:' } } })).toBeGreaterThan(0);
    expect(await db.systemSetting.findUnique({ where: { key: D.CORE_ACCESS_MARKER } })).not.toBeNull();
  });

  it('runs once: a second run changes nothing, and later administrator changes are kept', async () => {
    const rows = await db.permissionGrant.count();
    expect(await D.ensurePlatformDefaults()).toEqual([]);
    expect(await db.permissionGrant.count()).toBe(rows);
    // the administrator now separates the rights on purpose
    const viewer = await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } });
    await P.setGrants('USER', String(viewer.id), 'core:positions', { VIEW: 'allow' });
    await P.setGrants('ROLE', 'HR', 'core:structure', { DELETE: 'deny' });
    expect(await D.ensurePlatformDefaults()).toEqual([]);
    const v = { id: viewer.id, role: 'VIEWER', roleCode: 'VIEWER' };
    expect(await P.can(v, 'core:positions', 'VIEW', 'core')).toBe(true);
    expect(await P.can(v, 'module:grading', 'VIEW')).toBe(false);
    expect(await P.can({ id: 0, role: 'HR', roleCode: 'HR' }, 'core:structure', 'DELETE', 'core')).toBe(false);
  });

  it('a new role starts with Structure / Positions rights equal to its grading defaults', async () => {
    const company = (await db.company.findFirstOrThrow()).id;
    await db.role.create({ data: { companyId: company, code: 'HR2', nameAz: 'HR 2', nameEn: 'HR 2', permission: 'HR' } });
    for (const m of await db.module.findMany()) await P.seedRoleDefaults('HR2', 'HR', m.code);
    await P.copyGradingRightsToCore(['HR2']);
    const s = { id: 0, role: 'HR', roleCode: 'HR2', label: 'role:HR2' };
    expect(await matrix([s], 'core')).toEqual(await matrix([s], 'grading'));
  });
});

describe('positions without grading', () => {
  it('seeing positions gives neither the grading module nor the grading menu', async () => {
    const viewer = await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } });
    const v = { id: viewer.id, role: 'VIEWER', roleCode: 'VIEWER' };
    // (state of the previous test: positions allowed, grading denied for this user)
    const menu = await M.buildMenu(v, await P.loadGrants(v), 'en');
    const links = (n: (typeof menu)[number] | undefined) => (n?.children ?? []).map((c) => c.href);
    expect(links(menu.find((n) => n.title === 'Core HR'))).toContain('/positions');
    expect(menu.find((n) => n.title === 'Grading')).toBeUndefined();
    for (const route of ['/evaluation', '/grading', '/grade-structure', '/salary-structure', '/budget', '/what-if']) {
      const r = P.routeResource(route)!;
      expect(await P.can(v, r.resource, 'VIEW', r.parent), route).toBe(false);
    }
  });
});
