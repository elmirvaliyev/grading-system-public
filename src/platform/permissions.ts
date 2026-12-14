// Granular permissions (RBAC + per-user grants).
//
//   Role grants are the defaults; a grant given to a specific user overrides the role and may deny.
//   A grant on a page or entity overrides the grant on its module.
//   The Administrator permission level always has every permission.
//
// These checks sit on top of the existing permission levels and the organisational scope:
// a request must pass the level check, the grant check AND the scope filter.

import { db } from '@/server/db';

export const ACTIONS = ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'EXPORT', 'APPROVE'] as const;
export type Action = (typeof ACTIONS)[number];
export interface Subject { id: number; role: string; roleCode: string }

export const moduleRes = (code: string) => `module:${code}`;
export const pageRes = (slug: string) => `page:${slug}`;
export const entityRes = (code: string) => `entity:${code}`;

/**
 * Core HR resources with their own grants (roadmap B1): the organisational structure and the
 * positions are shared master data, no longer part of the grading permission. Their parent module
 * is "core". Grading results on a position stay behind the grading module.
 */
export const CORE_STRUCTURE = 'core:structure';
export const CORE_POSITIONS = 'core:positions';
export const CORE_RESOURCES = [CORE_STRUCTURE, CORE_POSITIONS] as const;
/**
 * The reference lists (lookups, job families and categories, unit types) — roadmap B4.1. Parent module
 * "core". Not part of CORE_RESOURCES: those carry the rights copied from grading in B1; this one
 * inherits from the core module, which is what its import and export paths used before.
 */
export const CORE_LOOKUPS = 'core:lookups';
/**
 * Competencies (stage G1, docs/12): the scale library, the competency library and the position profiles, each a
 * resource of its own under the module "competency". APPROVE on profiles = activating a profile version; APPROVE on
 * scales = activating a scale version.
 */
export const COMPETENCY_LIBRARY = 'competency:library';
export const COMPETENCY_SCALES = 'competency:scales';
export const COMPETENCY_PROFILES = 'competency:profiles';
/**
 * Competency assessment (G2): models and periods (APPROVE = activating), the participant list and raters, HR review
 * (APPROVE = complete or return), publication (APPROVE). Rating itself (competency:assess) is open to whoever is the
 * assigned rater of an assessment — the server checks that relation on every request; the grant only opens the screen.
 */
export const COMPETENCY_MODELS = 'competency:models';
export const COMPETENCY_PERIODS = 'competency:periods';
export const COMPETENCY_PARTICIPANTS = 'competency:participants';
export const COMPETENCY_REVIEW = 'competency:review';
export const COMPETENCY_PUBLISH = 'competency:publish';
export const COMPETENCY_ASSESS = 'competency:assess';
/** Status changes of evaluation periods (activate, close, archive, reopen) — APPROVE; parent module grading. */
export const GRADING_PERIODS = 'grading:periods';

/** Built-in routes guarded by a resource of their own (checked before ROUTE_MODULES). */
export const ROUTE_RESOURCES: [string, string, string][] = [
  ['/structures', CORE_STRUCTURE, 'core'], ['/positions', CORE_POSITIONS, 'core'],
  // the page also keeps the Administrator level of /admin (ROUTE_LEVELS); both must pass
  ['/admin/lookups', CORE_LOOKUPS, 'core'],
  ['/competencies/scales', COMPETENCY_SCALES, 'competency'], ['/competencies/profiles', COMPETENCY_PROFILES, 'competency'], ['/competencies/models', COMPETENCY_MODELS, 'competency'], ['/competencies/periods', COMPETENCY_PERIODS, 'competency'], ['/competencies/assessments', COMPETENCY_PARTICIPANTS, 'competency'],
  // G3: the archive of closed periods and their comparison show the same results as the participants list — same right, no new grant
  ['/competencies/archive', COMPETENCY_PARTICIPANTS, 'competency'], ['/competencies/compare', COMPETENCY_PARTICIPANTS, 'competency'],
  ['/competencies', COMPETENCY_LIBRARY, 'competency'],
  // the rater's own work list (G2); the employee's own published results (/my/results) need no resource: own data only
  ['/my/assessments', COMPETENCY_ASSESS, 'competency'],
];

/** Routes of the built-in screens and the module whose VIEW permission they need. */
export const ROUTE_MODULES: [string, string][] = [
  ['/evaluation', 'grading'], ['/grading', 'grading'],
  ['/grade-structure', 'grading'], ['/salary-structure', 'grading'], ['/budget', 'grading'], ['/what-if', 'grading'],
  ['/reports', 'reports'], ['/import', 'import'], ['/core', 'core'],
];

/**
 * Built-in routes that also need a permission level. One list for both sides: the pages refuse the
 * request (requireUser) and the menu hides the link (buildMenu), so a link that is shown always opens.
 */
export const ROUTE_LEVELS: [string, string[]][] = [
  ['/admin', ['ADMIN']], ['/audit', ['ADMIN']],
  // structure coding draft (B4.4): administrators only, on top of the core:structure resource
  ['/structures/coding', ['ADMIN']], ['/structures/curation', ['ADMIN']],
  // structure versions and drafts (docs/11 step B): administrators only, on top of core:structure
  ['/structures/versions', ['ADMIN']],
  ['/what-if', ['ADMIN', 'HR', 'VIEWER']],
  ['/import', ['ADMIN', 'HR']],
  ['/grading/periods', ['ADMIN', 'HR']],
  // competencies (G1): managed by the Administrator and authorised HR (decision 9); assessors come with G2
  ['/competencies', ['ADMIN', 'HR']],
];
export function levelsOfRoute(pathname: string): string[] | null {
  const hit = ROUTE_LEVELS.find(([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  return hit ? hit[1] : null;
}
const matches = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);
export function moduleOfRoute(pathname: string): string | null {
  const hit = ROUTE_MODULES.find(([prefix]) => matches(pathname, prefix));
  return hit ? hit[1] : null;
}
/**
 * The resource whose VIEW a built-in route needs, with its parent module — one rule for the page
 * (requireUser), the menu (buildMenu) and links shown elsewhere. null = no resource check.
 */
export function routeResource(pathname: string): { resource: string; parent: string | null } | null {
  const own = ROUTE_RESOURCES.find(([prefix]) => matches(pathname, prefix));
  if (own) return { resource: own[1], parent: own[2] };
  const mod = moduleOfRoute(pathname);
  return mod ? { resource: moduleRes(mod), parent: null } : null;
}

export interface GrantSet { user: Map<string, boolean>; role: Map<string, boolean> }
const key = (resource: string, action: string) => `${resource}|${action}`;

export async function loadGrants(subject: Subject): Promise<GrantSet> {
  const rows = await db.permissionGrant.findMany({
    where: { OR: [{ subjectType: 'USER', subjectKey: String(subject.id) }, { subjectType: 'ROLE', subjectKey: subject.roleCode }] },
  });
  const set: GrantSet = { user: new Map(), role: new Map() };
  for (const r of rows) (r.subjectType === 'USER' ? set.user : set.role).set(key(r.resource, r.action), r.allow);
  return set;
}

/**
 * Decision order: user grant on the resource, user grant on its module, role grant on the resource,
 * role grant on its module; nothing found = no access.
 */
export function decide(grants: GrantSet, isAdmin: boolean, resource: string, action: Action, parentModule?: string | null): boolean {
  if (isAdmin) return true;
  // nothing can be done with something that may not even be viewed: every other action needs VIEW as well
  if (action !== 'VIEW' && !decide(grants, false, resource, 'VIEW', parentModule)) return false;
  const chain = parentModule && resource !== moduleRes(parentModule) ? [resource, moduleRes(parentModule)] : [resource];
  for (const map of [grants.user, grants.role]) {
    for (const r of chain) {
      const v = map.get(key(r, action));
      if (v !== undefined) return v;
    }
  }
  return false;
}

export async function can(subject: Subject, resource: string, action: Action, parentModule?: string | null): Promise<boolean> {
  if (subject.role === 'ADMIN') return true;
  return decide(await loadGrants(subject), false, resource, action, parentModule);
}

/** Default grants of a role, by its permission level. Applied when a role has no grants for a module yet. */
export const LEVEL_DEFAULTS: Record<string, Action[]> = {
  ADMIN: [...ACTIONS],
  HR: ['VIEW', 'CREATE', 'EDIT', 'DELETE', 'EXPORT', 'APPROVE'],
  VIEWER: ['VIEW', 'EXPORT'],
  STRUCTURE: ['VIEW', 'EXPORT'],
};

/** Gives a role its level's default grants on a module, unless the role already has grants there. */
export async function seedRoleDefaults(roleCode: string, level: string, moduleCode: string, actions: Action[] = LEVEL_DEFAULTS[level] ?? []) {
  const resource = moduleRes(moduleCode);
  if (await db.permissionGrant.count({ where: { subjectType: 'ROLE', subjectKey: roleCode, resource } })) return 0;
  await db.permissionGrant.createMany({ data: actions.map((action) => ({ subjectType: 'ROLE', subjectKey: roleCode, resource, action, allow: true })) });
  return actions.length;
}

export type GrantValue = 'allow' | 'deny' | 'inherit';

/** Replaces the grants of one subject on one resource. Returns [action, old, new] for every change (for the audit log). */
export async function setGrants(subjectType: 'ROLE' | 'USER', subjectKey: string, resource: string, values: Partial<Record<Action, GrantValue>>): Promise<[Action, GrantValue, GrantValue][]> {
  const existing = await db.permissionGrant.findMany({ where: { subjectType, subjectKey, resource } });
  const changes: [Action, GrantValue, GrantValue][] = [];
  for (const action of ACTIONS) {
    const next = values[action];
    if (next === undefined) continue;
    const row = existing.find((e) => e.action === action);
    const old: GrantValue = row ? (row.allow ? 'allow' : 'deny') : 'inherit';
    if (old === next) continue;
    if (next === 'inherit') await db.permissionGrant.delete({ where: { id: row!.id } });
    else await db.permissionGrant.upsert({ where: { subjectType_subjectKey_resource_action: { subjectType, subjectKey, resource, action } }, create: { subjectType, subjectKey, resource, action, allow: next === 'allow' }, update: { allow: next === 'allow' } });
    changes.push([action, old, next]);
  }
  return changes;
}

/**
 * Roadmap B1: gives the Core HR resources (structure, positions) exactly the rights the grading
 * module gives today, so nobody gains or loses anything when the routes move. For every role, then
 * every user (role level, role grants, user grants and inheritance together), the effective grading
 * right of each action is compared with what the new resource would give; an explicit allow / deny
 * is written only where the two differ. Administrator-level subjects always have everything and are
 * skipped. Existing rows on the new resources are never changed. Returns the rows written.
 */
/**
 * Roadmap B4.1: the reference lists get their own resource core:lookups (parent core). Before, their
 * import and export were governed by the core module and the page by the Administrator level, so the
 * new resource inheriting from core gives the same rights. For every non-administrator role and user
 * the effective right of each action on core is compared with core:lookups; an explicit grant is
 * written only where they would differ (e.g. if grants on core:lookups existed already). Returns the rows.
 */
export async function copyCoreRightsToLookups(): Promise<{ subjectType: 'ROLE' | 'USER'; subjectKey: string; resource: string; action: Action; allow: boolean }[]> {
  const rows = await db.permissionGrant.findMany();
  const roles = await db.role.findMany();
  const byRole = new Map<string, Map<string, boolean>>(), byUser = new Map<string, Map<string, boolean>>();
  for (const r of rows) {
    const m = r.subjectType === 'ROLE' ? byRole : byUser;
    if (!m.has(r.subjectKey)) m.set(r.subjectKey, new Map());
    m.get(r.subjectKey)!.set(key(r.resource, r.action), r.allow);
  }
  const out: { subjectType: 'ROLE' | 'USER'; subjectKey: string; resource: string; action: Action; allow: boolean }[] = [];
  const align = (subjectType: 'ROLE' | 'USER', subjectKey: string, grants: GrantSet, own: Map<string, boolean>) => {
    for (const action of ACTIONS) {
      if (own.has(key(CORE_LOOKUPS, action))) continue; // already decided
      const before = decide(grants, false, moduleRes('core'), action);
      const after = decide(grants, false, CORE_LOOKUPS, action, 'core');
      if (before === after) continue;
      own.set(key(CORE_LOOKUPS, action), before);
      out.push({ subjectType, subjectKey, resource: CORE_LOOKUPS, action, allow: before });
    }
  };
  for (const role of roles) {
    if (role.permission === 'ADMIN') continue;
    const own = byRole.get(role.code) ?? new Map<string, boolean>();
    byRole.set(role.code, own);
    align('ROLE', role.code, { user: new Map(), role: own }, own);
  }
  const levels = new Map(roles.map((r) => [r.code, r.permission]));
  for (const u of await db.user.findMany({ where: { platformOwner: false }, select: { id: true, role: true } })) {
    if (levels.get(u.role) === 'ADMIN') continue;
    const own = byUser.get(String(u.id)) ?? new Map<string, boolean>();
    align('USER', String(u.id), { user: own, role: byRole.get(u.role) ?? new Map() }, own);
  }
  if (out.length) await db.permissionGrant.createMany({ data: out });
  return out;
}

export async function copyGradingRightsToCore(onlyRoles?: string[]): Promise<{ subjectType: 'ROLE' | 'USER'; subjectKey: string; resource: string; action: Action; allow: boolean }[]> {
  const rows = await db.permissionGrant.findMany();
  const roles = await db.role.findMany(onlyRoles ? { where: { code: { in: onlyRoles } } } : undefined);
  const roleMap = new Map<string, Map<string, boolean>>();
  for (const r of rows.filter((x) => x.subjectType === 'ROLE')) { if (!roleMap.has(r.subjectKey)) roleMap.set(r.subjectKey, new Map()); roleMap.get(r.subjectKey)!.set(key(r.resource, r.action), r.allow); }
  const userMap = new Map<string, Map<string, boolean>>();
  for (const r of rows.filter((x) => x.subjectType === 'USER')) { if (!userMap.has(r.subjectKey)) userMap.set(r.subjectKey, new Map()); userMap.get(r.subjectKey)!.set(key(r.resource, r.action), r.allow); }
  const out: { subjectType: 'ROLE' | 'USER'; subjectKey: string; resource: string; action: Action; allow: boolean }[] = [];
  const align = (subjectType: 'ROLE' | 'USER', subjectKey: string, grants: GrantSet, own: Map<string, boolean>) => {
    for (const resource of CORE_RESOURCES) for (const action of ACTIONS) {
      if (own.has(key(resource, action))) continue; // already decided (e.g. by an administrator)
      const before = decide(grants, false, moduleRes('grading'), action);
      const after = decide(grants, false, resource, action, 'core');
      if (before === after) continue;
      own.set(key(resource, action), before);
      out.push({ subjectType, subjectKey, resource, action, allow: before });
    }
  };
  for (const role of roles) {
    if (role.permission === 'ADMIN') continue;
    const own = roleMap.get(role.code) ?? new Map<string, boolean>();
    roleMap.set(role.code, own);
    align('ROLE', role.code, { user: new Map(), role: own }, own);
  }
  if (!onlyRoles) {
    const users = await db.user.findMany({ where: { platformOwner: false }, select: { id: true, role: true } });
    const levels = new Map((await db.role.findMany()).map((r) => [r.code, r.permission]));
    for (const u of users) {
      if (levels.get(u.role) === 'ADMIN') continue;
      const own = userMap.get(String(u.id)) ?? new Map<string, boolean>();
      align('USER', String(u.id), { user: own, role: roleMap.get(u.role) ?? new Map() }, own);
    }
  }
  if (out.length) await db.permissionGrant.createMany({ data: out });
  return out;
}
