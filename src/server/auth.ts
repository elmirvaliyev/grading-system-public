import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { SignJWT, jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';
import { db } from './db';
import { resolveScope, type Scope } from './scope';
import { decide, levelsOfRoute, loadGrants, routeResource, type Action, type GrantSet } from '@/platform/permissions';

/**
 * Permission levels. Every company role (system or custom) grants exactly one of the first four.
 * PLATFORM is not a company role: it is the level of a Platform Owner account (User.platformOwner),
 * which sees no company data and works only in the Platform Administration area.
 */
export type Role = 'ADMIN' | 'HR' | 'VIEWER' | 'STRUCTURE' | 'PLATFORM';
export const ROLES: Role[] = ['ADMIN', 'HR', 'VIEWER', 'STRUCTURE'];
/** Levels that see the whole organisation; STRUCTURE is limited to its granted units and is view-only. */
export const ORG_WIDE: Role[] = ['ADMIN', 'HR', 'VIEWER'];
/** Levels that may change positions, structures and evaluations. */
export const EDITORS: Role[] = ['ADMIN', 'HR'];
export const canEdit = (role: Role) => EDITORS.includes(role);
export interface SessionUser { id: number; name: string; email: string; role: Role; roleCode: string; locale: string; prefs: string; companyId: number | null }

const COOKIE = 'grading_session';
const secret = () => {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 16) throw new Error('AUTH_SECRET is not set (min 16 characters).');
  return new TextEncoder().encode(s);
};

export const hashPassword = (plain: string) => bcrypt.hash(plain, 10);

/** Resolves a user's role code to its permission level; null when the role is missing or inactive. */
async function permissionOf(code: string): Promise<Role | null> {
  const role = await db.role.findUnique({ where: { code } });
  if (role) return role.active && (ROLES as string[]).includes(role.permission) ? (role.permission as Role) : null;
  // databases created before roles became a table: the code is the permission level
  return (ROLES as string[]).includes(code) ? (code as Role) : null;
}

type UserRow = { id: number; name: string; email: string; role: string; locale: string; prefs: string; companyId: number | null; platformOwner: boolean };

/** The level of an account, or the reason it may not work: its company is suspended, or its role is gone. */
async function levelOf(user: UserRow): Promise<{ role: Role } | { blocked: 'suspended' | 'role' }> {
  if (user.platformOwner) return { role: 'PLATFORM' };
  const company = user.companyId ? await db.company.findUnique({ where: { id: user.companyId } }) : null;
  if (!company || company.status !== 'ACTIVE') return { blocked: 'suspended' };
  const role = await permissionOf(user.role);
  return role ? { role } : { blocked: 'role' };
}
const sessionOf = (user: UserRow, role: Role): SessionUser =>
  ({ id: user.id, name: user.name, email: user.email, role, roleCode: user.platformOwner ? 'PLATFORM_OWNER' : user.role, locale: user.locale, prefs: user.prefs, companyId: user.platformOwner ? null : user.companyId });

/** Sign-in with the reason for a refusal, so a suspended company gets a clear message. */
export async function signInResult(email: string, password: string): Promise<{ user: SessionUser } | { error: 'invalid' | 'suspended' }> {
  const user = await db.user.findUnique({ where: { email: email.trim().toLowerCase() } });
  if (!user || !user.active || !(await bcrypt.compare(password, user.passwordHash))) return { error: 'invalid' };
  const level = await levelOf(user);
  if ('blocked' in level) return { error: level.blocked === 'suspended' ? 'suspended' : 'invalid' };
  const permission = level.role;
  const token = await new SignJWT({ uid: user.id })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('12h')
    .sign(secret());
  (await cookies()).set(COOKIE, token, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 60 * 60 * 12 });
  return { user: sessionOf(user, permission) };
}

export async function signIn(email: string, password: string): Promise<SessionUser | null> {
  const res = await signInResult(email, password);
  return 'user' in res ? res.user : null;
}

export async function signOut() {
  (await cookies()).delete(COOKIE);
}

/** Read from the database on every request, so role, deactivation and language changes apply at once. */
export const getSession = cache(async (): Promise<SessionUser | null> => {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, secret());
    const user = await db.user.findUnique({ where: { id: Number(payload.uid) } });
    if (!user || !user.active) return null;
    // a suspended company ends the sessions of its users at once
    const level = await levelOf(user);
    return 'blocked' in level ? null : sessionOf(user, level.role);
  } catch {
    return null;
  }
});

const EMPTY: GrantSet = { user: new Map(), role: new Map() };
/** The signed-in user's permission grants (their own and their role's), loaded once per request. */
export const getGrants = cache(async (): Promise<GrantSet> => {
  const user = await getSession();
  return user ? loadGrants(user) : EMPTY;
});

/** Does the signed-in user hold this permission? parentModule is the module a page or entity belongs to. */
export async function allowed(resource: string, action: Action, parentModule?: string | null): Promise<boolean> {
  const user = await getSession();
  if (!user) return false;
  return decide(await getGrants(), user.role === 'ADMIN', resource, action, parentModule);
}

/**
 * For pages: redirects to the login page, or to the dashboard when access is refused.
 * Besides the permission level, the built-in screens need VIEW on their module; the route comes
 * from the middleware, so every page is covered without having to remember the check.
 */
export async function requireUser(...roles: Role[]): Promise<SessionUser> {
  const user = await getSession();
  if (!user) redirect('/login');
  // a Platform Owner has no place in a company's screens
  if (user.role === 'PLATFORM') redirect('/platform');
  if (roles.length && !roles.includes(user.role)) redirect('/?denied=1');
  const path = (await headers()).get('x-pathname') ?? '';
  const levels = levelsOfRoute(path);
  if (levels && !levels.includes(user.role)) redirect('/?denied=1');
  const res = routeResource(path);
  if (res && !(await allowed(res.resource, 'VIEW', res.parent))) redirect('/?denied=1');
  return user;
}

/** The signed-in user's organisational scope (null = whole organisation). Always resolved on the server. */
export const getScope = cache(async (): Promise<Scope> => {
  const user = await getSession();
  // no session: an empty scope, so nothing can leak if a caller forgot to check the user first
  // a Platform Owner is no member of any company: nothing is in scope
  if (!user || user.role === 'PLATFORM') return { unitIds: new Set(), grants: [] };
  return resolveScope(user.id, user.role);
});

/** For pages: the user (redirecting like requireUser) together with their scope. */
export async function requireAccess(...roles: Role[]): Promise<{ user: SessionUser; scope: Scope }> {
  const user = await requireUser(...roles);
  return { user, scope: await getScope() };
}

export class ForbiddenError extends Error {}

/** For the pages of the Platform Administration area. */
export async function requirePlatform(): Promise<SessionUser> {
  const user = await getSession();
  if (!user) redirect('/login');
  if (user.role !== 'PLATFORM') redirect('/?denied=1');
  return user;
}

/** For platform server actions: only a Platform Owner may provision companies, licences and users. */
export async function authorizePlatform(): Promise<SessionUser> {
  const user = await getSession();
  if (!user) throw new ForbiddenError('You are not signed in.');
  if (user.role !== 'PLATFORM') throw new ForbiddenError('Only the Platform Owner can do this.');
  return user;
}

/** For server actions and API routes: throws instead of redirecting. */
export async function authorize(...roles: Role[]): Promise<SessionUser> {
  const user = await getSession();
  if (!user) throw new ForbiddenError('You are not signed in.');
  if (roles.length && !roles.includes(user.role)) throw new ForbiddenError('Your role is not allowed to do this.');
  return user;
}

/** For server actions and API routes: throws unless the signed-in user holds the permission. */
export async function permit(resource: string, action: Action, parentModule?: string | null): Promise<void> {
  if (!(await allowed(resource, action, parentModule))) throw new ForbiddenError('You do not have permission to do this.');
}
