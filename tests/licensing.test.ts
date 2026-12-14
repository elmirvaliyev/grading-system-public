// Companies, licences and licensed accounts: the rules of src/server/licensing.ts.
// Runs against a throw-away PostgreSQL copy of the test template database (tests/helpers/database.ts). (The refusals for a Company Administrator who
// posts the provisioning form directly are proved over HTTP by "npm run check:license".)

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let L: typeof import('@/server/licensing');
let P: typeof import('@/platform/permissions');
let M: typeof import('@/platform/menu');
let D: typeof import('@/platform/defaults');
let S: typeof import('@/server/scope');

// no linked account: audit entries keep the name only (a non-existent user id would violate the foreign key)
const owner = { id: null, name: 'Test Owner' };
let companyId: number;
let before: { email: string; role: string; active: boolean }[];
const account = (n: number) => ({ companyId, email: `seat${n}@licensing.test`, name: `Seat ${n}`, role: 'VIEWER', password: 'Secret#12345' });

beforeAll(async () => {
  testDb = await useTestDatabase('licensing');
  db = (await import('@/server/db')).db;
  [L, P, M, D, S] = await Promise.all([import('@/server/licensing'), import('@/platform/permissions'), import('@/platform/menu'), import('@/platform/defaults'), import('@/server/scope')]);
  before = (await db.user.findMany({ where: { platformOwner: false }, orderBy: { id: 'asc' } })).map((u) => ({ email: u.email, role: u.role, active: u.active }));
  await D.ensurePlatformDefaults();
  companyId = (await L.installationCompanyId())!;
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('existing installation', () => {
  it('9 · existing users stay as they are and are licensed; setting up licensing twice changes nothing', async () => {
    const after = (await db.user.findMany({ where: { platformOwner: false }, orderBy: { id: 'asc' } })).map((u) => ({ email: u.email, role: u.role, active: u.active }));
    expect(after).toEqual(before);
    expect(await db.user.count({ where: { platformOwner: false, companyId: { not: companyId } } })).toBe(0);
    const usage = await L.usageOf(companyId);
    expect(usage.active).toBe(before.filter((u) => u.active).length);
    expect(usage.licensed).toBeGreaterThanOrEqual(usage.active);
    expect(await L.ensureLicensing()).toEqual([]);
    expect(await db.company.count()).toBe(1);
  });
  it('6, 7, 8 · roles, structure scope and import permissions work as before', async () => {
    const hr = await db.user.findUniqueOrThrow({ where: { email: 'hr@grading.local' } }), viewer = await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } });
    const who = (u: { id: number; role: string }, level: string) => ({ id: u.id, role: level, roleCode: u.role });
    expect(await P.can(who(hr, 'HR'), P.moduleRes('grading'), 'EDIT')).toBe(true);
    expect(await P.can(who(viewer, 'VIEWER'), P.moduleRes('grading'), 'EDIT')).toBe(false);
    expect(await P.can(who(viewer, 'VIEWER'), P.moduleRes('grading'), 'VIEW')).toBe(true);
    expect(await P.can(who(hr, 'HR'), 'import:positions', 'CREATE', 'import')).toBe(true);
    expect(await P.can(who(viewer, 'VIEWER'), 'import:positions', 'VIEW', 'import')).toBe(false);
    // structure manager: scope is still resolved from the granted unit
    const unit = await db.orgUnit.findFirstOrThrow({ where: { level: 1 } });
    const sm = await db.user.create({ data: { email: 'sm@licensing.test', name: 'SM', role: 'STRUCTURE_MANAGER', passwordHash: 'x', active: false, structureAccess: { create: { orgUnitId: unit.id } } } });
    const scope = await S.resolveScope(sm.id, 'STRUCTURE');
    expect(scope?.unitIds.has(unit.id)).toBe(true);
    expect(await S.resolveScope(hr.id, 'HR')).toBeNull();
  });
  it('9 · the dynamic menu still follows the permissions of each role', async () => {
    const links = (nodes: Awaited<ReturnType<typeof M.buildMenu>>): string[] => nodes.flatMap((n) => [...(n.href ? [n.href] : []), ...links(n.children)]);
    const menu = async (role: string, roleCode: string) => { const s = { id: 0, role, roleCode }; return links(await M.buildMenu(s, await P.loadGrants(s), 'en')); };
    expect((await menu('ADMIN', 'ADMIN')).includes('/admin/users')).toBe(true);
    expect((await menu('HR', 'HR')).some((h) => h.startsWith('/admin'))).toBe(false);
    expect((await menu('HR', 'HR')).includes('/import')).toBe(true);
    expect((await menu('STRUCTURE', 'STRUCTURE_MANAGER')).includes('/what-if')).toBe(false);
    // a Platform Owner is not a company role: no company menu at all
    expect(await menu('PLATFORM', 'PLATFORM_OWNER')).toEqual([]);
  });
});

describe('licensed seats', () => {
  it('3, 4 · a user is provisioned while a seat is free, and refused when the limit is reached', async () => {
    const start = await L.usageOf(companyId);
    await L.updateCompany(companyId, { name: (await db.company.findUniqueOrThrow({ where: { id: companyId } })).name, plan: 'ENTERPRISE', licensedUsers: start.active + 1, startDate: null, expiryDate: null, notes: null }, owner);
    const created = await L.provisionUser(account(1), owner);
    expect([created.companyId, created.active, created.platformOwner, created.role]).toEqual([companyId, true, false, 'VIEWER']);
    expect(await L.usageOf(companyId)).toMatchObject({ licensed: start.active + 1, active: start.active + 1, free: 0, percent: 100 });
    await expect(L.provisionUser(account(2), owner)).rejects.toThrow(L.LIMIT_REACHED);
    expect(await db.user.count({ where: { email: account(2).email } })).toBe(0);
  });
  it('5 · deactivating a user releases the seat; a replacement can be provisioned', async () => {
    const first = await db.user.findUniqueOrThrow({ where: { email: account(1).email } });
    await L.setUserActive(first.id, false, { ...owner, platform: true });
    expect((await L.usageOf(companyId)).free).toBe(1);
    const second = await L.provisionUser(account(2), owner);
    expect(second.active).toBe(true);
    // …and the deactivated account cannot come back while the licence is full
    await expect(L.setUserActive(first.id, true, { id: 1, name: 'Company admin' })).rejects.toThrow(L.LIMIT_REACHED);
    expect((await db.user.findUniqueOrThrow({ where: { id: first.id } })).active).toBe(false);
    expect((await L.usageOf(companyId)).inactive).toBeGreaterThanOrEqual(1);
  });
  it('the licence cannot be set below the active users; plans carry their seats; Platform Owners take no seat', async () => {
    const c = await db.company.findUniqueOrThrow({ where: { id: companyId } });
    const usage = await L.usageOf(companyId);
    const input = { name: c.name, plan: 'ENTERPRISE', licensedUsers: usage.active - 1, startDate: null, expiryDate: null, notes: null };
    await expect(L.updateCompany(companyId, input, owner)).rejects.toThrow('cannot be lower');
    expect((await L.updateCompany(companyId, { ...input, plan: 'BUSINESS', licensedUsers: 1 }, owner)).licensedUsers).toBe(50);
    await L.createPlatformOwner('owner@licensing.test', 'Owner', 'Owner#Password12');
    expect((await L.usageOf(companyId)).active).toBe(usage.active);
    await expect(L.createPlatformOwner('weak@licensing.test', 'Owner', 'short')).rejects.toThrow('at least 12');
    await expect(L.updateCompany(companyId, { ...input, plan: 'GOLD' }, owner)).rejects.toThrow('Unknown license plan');
  });
  it('provisioning is refused for a suspended or expired company, for a second company, and for a role that needs a unit', async () => {
    await L.setCompanyStatus(companyId, 'SUSPENDED', owner);
    await expect(L.provisionUser(account(3), owner)).rejects.toThrow('suspended');
    await L.setCompanyStatus(companyId, 'ACTIVE', owner);
    const c = await db.company.findUniqueOrThrow({ where: { id: companyId } });
    await L.updateCompany(companyId, { name: c.name, plan: 'BUSINESS', licensedUsers: 50, startDate: null, expiryDate: new Date('2020-01-01T00:00:00Z'), notes: null }, owner);
    await expect(L.provisionUser(account(3), owner)).rejects.toThrow('expired');
    await L.updateCompany(companyId, { name: c.name, plan: 'BUSINESS', licensedUsers: 50, startDate: null, expiryDate: null, notes: null }, owner);
    await expect(L.provisionUser({ ...account(3), role: 'STRUCTURE_MANAGER' }, owner)).rejects.toThrow('organisational unit');
    await expect(L.provisionUser({ ...account(3), email: account(2).email }, owner)).rejects.toThrow('already exists');
    const other = await L.createCompany({ name: 'Baku Steel Company', plan: 'STARTER', licensedUsers: 0, startDate: null, expiryDate: null, notes: null }, owner);
    expect(other.licensedUsers).toBe(10);
    await expect(L.provisionUser({ ...account(3), companyId: other.id }, owner)).rejects.toThrow('data isolation');
    expect(await db.user.count({ where: { email: account(3).email } })).toBe(0);
  });
  it('11 · license-sensitive events are audited with the Platform Owner, the company and old / new values', async () => {
    const log = await db.auditLog.findMany({ where: { userName: 'Test Owner (Platform Owner)' }, orderBy: { id: 'asc' } });
    const has = (entity: string, field: string | null, test: (r: (typeof log)[number]) => boolean = () => true) => log.some((r) => r.entity === entity && r.field === field && r.companyId !== null && test(r));
    expect(has('License', 'licensedUsers', (r) => r.oldValue !== r.newValue)).toBe(true);
    expect(has('User', 'license seat', (r) => r.action === 'USER_PROVISION' && r.entityLabel === account(1).email)).toBe(true);
    expect(has('User', 'active', (r) => r.oldValue === 'true' && r.newValue!.startsWith('false'))).toBe(true);
    expect(has('Company', 'status', (r) => r.oldValue === 'ACTIVE' && r.newValue === 'SUSPENDED')).toBe(true);
    expect(has('Company', 'status', (r) => r.oldValue === 'SUSPENDED' && r.newValue === 'ACTIVE')).toBe(true);
    expect(log.every((r) => r.createdAt instanceof Date)).toBe(true);
  });
});

// "Valid until D" = valid for the whole of D in the company's time zone (docs/13-business-day.md §3). The clock is
// controlled (NEXORA_TEST_NOW, honoured only on a test database); the real hour of the run never matters.
describe('the expiry day is valid in full (controlled clock)', () => {
  afterEach(() => { delete process.env.NEXORA_TEST_NOW; });
  const setExpiry = (id: number, day: string | null) => db.company.update({ where: { id }, data: { expiryDate: day ? new Date(`${day}T00:00:00Z`) : null } });
  const expiredAt = async (instant: string, id = companyId) => { process.env.NEXORA_TEST_NOW = instant; return L.isExpired(await db.company.findUniqueOrThrow({ where: { id } })); };
  const provisionAt = (instant: string, n: number, id = companyId) => { process.env.NEXORA_TEST_NOW = instant; return L.provisionUser({ ...account(n), companyId: id }, owner); };

  it('Baku: D at 00:00, 04:00 and 23:59 is valid, D+1 at 00:00 has expired — and provisioning follows the same rule', async () => {
    const c = await db.company.findUniqueOrThrow({ where: { id: companyId } });
    expect(c.timezone).toBe('Asia/Baku');
    // the stored expiry is the day as the form sends it, unchanged (no end-of-day time, no offset)
    await L.updateCompany(companyId, { name: c.name, plan: 'BUSINESS', licensedUsers: 50, startDate: null, expiryDate: new Date('2026-12-31T00:00:00Z'), notes: null }, owner);
    expect((await db.company.findUniqueOrThrow({ where: { id: companyId } })).expiryDate?.toISOString()).toBe('2026-12-31T00:00:00.000Z');
    expect(await expiredAt('2026-12-30T19:59:00Z')).toBe(false); // D-1 23:59
    expect(await expiredAt('2026-12-30T20:00:00Z')).toBe(false); // D 00:00 — the UTC date is still D-1
    expect(await expiredAt('2026-12-31T00:00:00Z')).toBe(false); // D 04:00 — the old instant comparison expired here
    expect(await expiredAt('2026-12-31T19:59:00Z')).toBe(false); // D 23:59
    expect(await expiredAt('2026-12-31T19:59:59.999Z')).toBe(false); // the last millisecond of D
    expect(await expiredAt('2026-12-31T20:00:00Z')).toBe(true); // D+1 00:00 — the UTC date is still D
    expect(await expiredAt('2027-01-01T00:00:00Z')).toBe(true); // D+1 04:00
    // the server operation decides in its own transaction, on the same day
    expect((await provisionAt('2026-12-31T19:59:00Z', 10)).active).toBe(true);
    await expect(provisionAt('2026-12-31T20:00:00Z', 11)).rejects.toThrow('expired');
    expect(await db.user.count({ where: { email: account(11).email } })).toBe(0);
    expect((await db.company.findUniqueOrThrow({ where: { id: companyId } })).expiryDate?.toISOString()).toBe('2026-12-31T00:00:00.000Z');
  });

  it('UTC, Europe/Berlin (the night summer time begins) and America/New_York (behind UTC)', async () => {
    const zone = async (name: string, timezone: string, day: string) => { const z = await db.company.create({ data: { name, timezone } }); await setExpiry(z.id, day); return z.id; };
    const utc = await zone('Expiry UTC', 'UTC', '2026-12-31'), berlin = await zone('Expiry Berlin', 'Europe/Berlin', '2027-03-28'), ny = await zone('Expiry New York', 'America/New_York', '2026-11-30');
    const cases: [number, string, boolean][] = [
      [utc, '2026-12-31T00:00:00Z', false], [utc, '2026-12-31T04:00:00Z', false], [utc, '2026-12-31T23:59:00Z', false], [utc, '2027-01-01T00:00:00Z', true],
      // Berlin, D = 2027-03-28: 00:00 is UTC+1, 23:59 is already UTC+2
      [berlin, '2027-03-27T23:00:00Z', false], [berlin, '2027-03-28T02:00:00Z', false], [berlin, '2027-03-28T21:59:00Z', false], [berlin, '2027-03-28T22:00:00Z', true],
      // New York, D = 2026-11-30 (UTC-5): at 23:59 the UTC date is already D+1, the licence is still valid
      [ny, '2026-11-30T05:00:00Z', false], [ny, '2026-11-30T09:00:00Z', false], [ny, '2026-12-01T04:59:00Z', false], [ny, '2026-12-01T05:00:00Z', true],
    ];
    for (const [id, instant, expired] of cases) expect([id, instant, await expiredAt(instant, id)]).toEqual([id, instant, expired]);
    // the provisioning refusal for another company uses the same day: valid on D (refused for isolation), expired on D+1
    await expect(provisionAt('2026-12-01T04:59:00Z', 12, ny)).rejects.toThrow('data isolation');
    await expect(provisionAt('2026-12-01T05:00:00Z', 12, ny)).rejects.toThrow('expired');
  });

  it('suspension refuses whatever the date; a licence without an expiry date never expires', async () => {
    await setExpiry(companyId, '2099-12-31');
    await L.setCompanyStatus(companyId, 'SUSPENDED', owner);
    expect(await expiredAt('2027-06-01T08:00:00Z')).toBe(false);
    await expect(provisionAt('2027-06-01T08:00:00Z', 13)).rejects.toThrow('suspended');
    await L.setCompanyStatus(companyId, 'ACTIVE', owner);
    await setExpiry(companyId, null);
    expect(await expiredAt('2099-12-31T23:00:00Z')).toBe(false);
    expect(L.isExpiredOn({ expiryDate: null }, '9999-12-31')).toBe(false);
    expect((await provisionAt('2099-12-31T23:00:00Z', 13)).active).toBe(true);
  });
});
