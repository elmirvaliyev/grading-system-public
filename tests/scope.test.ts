// Structure Manager: organisational scope is resolved and enforced on the server.
// Runs against a throw-away PostgreSQL copy of the test template database (tests/helpers/database.ts).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let S: typeof import('@/server/scope');
let V: typeof import('@/server/views');

let versionId: import('@/server/periods').PeriodRef & { modelVersionId: number };
let userId: number;
let unit: { id: number; parentId: number | null };          // the assigned unit (level 2, has children)
let childIds: number[];                                      // its direct children
let all: { id: number; pcode: string; unit1Id: number | null; unit2Id: number | null; unit3Id: number | null; headcount: number }[];
const home = (p: { unit1Id: number | null; unit2Id: number | null; unit3Id: number | null }) => p.unit3Id ?? p.unit2Id ?? p.unit1Id;

beforeAll(async () => {
  testDb = await useTestDatabase('scope');
  db = (await import('@/server/db')).db;
  S = await import('@/server/scope');
  V = await import('@/server/views');
  // (the active evaluation period; the name stays from when results were read per version)
  versionId = (await db.evaluationPeriod.findFirstOrThrow({ where: { status: 'ACTIVE' } })) as never;
  all = await db.position.findMany({ where: { active: true }, select: { id: true, pcode: true, unit1Id: true, unit2Id: true, unit3Id: true, headcount: true } });

  // a level-2 unit that has its own positions, child units with positions, and sibling units with positions
  const units = await db.orgUnit.findMany();
  const count = (id: number) => all.filter((p) => home(p) === id).length;
  const candidate = units.find((u) => u.level === 2 && count(u.id) > 0
    && units.some((c) => c.parentId === u.id && count(c.id) > 0)
    && units.some((s) => s.parentId === u.parentId && s.id !== u.id && count(s.id) > 0));
  expect(candidate, 'the data must contain a unit with positions, children and siblings').toBeTruthy();
  unit = candidate!;
  childIds = units.filter((u) => u.parentId === unit.id).map((u) => u.id);

  const user = await db.user.create({ data: { email: 'structure.test@grading.local', name: 'Structure Test', passwordHash: 'x', role: 'STRUCTURE_MANAGER' } });
  userId = user.id;
  await db.userStructureAccess.create({ data: { userId, orgUnitId: unit.id, includeChildren: true } });
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('structure manager scope', () => {
  it('1 · sees the positions of the assigned unit', async () => {
    const scope = await S.resolveScope(userId, 'STRUCTURE');
    const views = await V.getResultViews(versionId, scope);
    const own = all.filter((p) => home(p) === unit.id).map((p) => p.pcode);
    expect(own.length).toBeGreaterThan(0);
    for (const pcode of own) expect(views.some((v) => v.pcode === pcode), pcode).toBe(true);
  });

  it('2 · sees child units when IncludeChildren = true, and not when it is false', async () => {
    const withChildren = await V.getResultViews(versionId, await S.resolveScope(userId, 'STRUCTURE'));
    const inChildren = all.filter((p) => childIds.includes(home(p)!)).map((p) => p.pcode);
    expect(inChildren.length).toBeGreaterThan(0);
    for (const pcode of inChildren) expect(withChildren.some((v) => v.pcode === pcode), pcode).toBe(true);
    expect(withChildren.length).toBe(all.filter((p) => home(p) === unit.id || childIds.includes(home(p)!)).length);

    await db.userStructureAccess.updateMany({ where: { userId }, data: { includeChildren: false } });
    const direct = await V.getResultViews(versionId, await S.resolveScope(userId, 'STRUCTURE'));
    expect(direct.length).toBe(all.filter((p) => home(p) === unit.id).length);
    expect(direct.some((v) => inChildren.includes(v.pcode))).toBe(false);
    await db.userStructureAccess.updateMany({ where: { userId }, data: { includeChildren: true } });
  });

  it('3 · cannot see sibling or parent units', async () => {
    const scope = (await S.resolveScope(userId, 'STRUCTURE'))!;
    const views = await V.getResultViews(versionId, scope);
    const allowed = new Set([unit.id, ...childIds]);
    for (const v of views) expect(allowed.has(home(v)!), `${v.pcode} is outside the scope`).toBe(true);
    expect(scope.unitIds.has(unit.parentId!)).toBe(false);
    const siblings = (await db.orgUnit.findMany({ where: { parentId: unit.parentId, id: { not: unit.id } } })).map((u) => u.id);
    for (const s of siblings) expect(scope.unitIds.has(s)).toBe(false);
    // positions that sit directly in the parent unit are not visible either
    const parentDirect = all.filter((p) => home(p) === unit.parentId).map((p) => p.pcode);
    expect(views.some((v) => parentDirect.includes(v.pcode))).toBe(false);
    expect(views.length).toBeLessThan(all.length);
  });

  it('the database filter and the in-memory check agree', async () => {
    const scope = await S.resolveScope(userId, 'STRUCTURE');
    const viaDb = await db.position.findMany({ where: { active: true, ...S.positionWhere(scope) }, select: { pcode: true } });
    expect(viaDb.map((p) => p.pcode).sort()).toEqual(all.filter((p) => S.inScope(scope, p)).map((p) => p.pcode).sort());
  });

  it('6 · dashboard statistics are filtered; grade thresholds stay those of the organisation', async () => {
    const scope = await S.resolveScope(userId, 'STRUCTURE');
    const mine = all.filter((p) => S.inScope(scope, p));
    const [scoped, full] = await Promise.all([V.getGradeStructure(versionId, scope), V.getGradeStructure(versionId, null)]);
    expect(scoped.views.length).toBe(mine.length);
    expect(scoped.rows.reduce((s, r) => s + r.positions, 0)).toBe(mine.length);
    expect(scoped.rows.reduce((s, r) => s + r.headcount, 0)).toBe(mine.reduce((s, p) => s + p.headcount, 0));
    expect(full.rows.reduce((s, r) => s + r.positions, 0)).toBe(all.length);
    // a restricted user is graded against the same thresholds as everyone else
    expect(scoped.rows.map((r) => r.scoreMin)).toEqual(full.rows.map((r) => r.scoreMin));
    expect(scoped.rows.map((r) => r.salaryMid)).toEqual(full.rows.map((r) => r.salaryMid));
  });

  it('7 · budget and reports are filtered', async () => {
    const scope = await S.resolveScope(userId, 'STRUCTURE');
    const mine = all.filter((p) => S.inScope(scope, p));
    const [scoped, full] = await Promise.all([V.getBudget(versionId, scope), V.getBudget(versionId, null)]);
    expect(scoped.total.positions).toBe(mine.length);
    expect(scoped.total.headcount).toBe(mine.reduce((s, p) => s + p.headcount, 0));
    expect(scoped.total.current).toBeLessThan(full.total.current);
    expect(scoped.rows.length).toBe(1); // only the user's own top-level structure appears
    expect(full.rows.length).toBeGreaterThan(1);
  });

  it('a second grant adds to the scope; a structure manager without grants sees nothing', async () => {
    const other = await db.orgUnit.findFirstOrThrow({ where: { level: 1, id: { not: unit.parentId ?? 0 } } });
    const grant = await db.userStructureAccess.create({ data: { userId, orgUnitId: other.id, includeChildren: true } });
    const two = await S.resolveScope(userId, 'STRUCTURE');
    expect(two!.grants.length).toBe(2);
    expect(two!.unitIds.has(other.id)).toBe(true);
    await db.userStructureAccess.delete({ where: { id: grant.id } });

    await db.userStructureAccess.updateMany({ where: { userId }, data: { active: false } });
    const none = await S.resolveScope(userId, 'STRUCTURE');
    expect(none!.unitIds.size).toBe(0);
    expect((await V.getResultViews(versionId, none)).length).toBe(0);
    expect((await V.getBudget(versionId, none)).total.positions).toBe(0);
    await db.userStructureAccess.updateMany({ where: { userId }, data: { active: true } });
  });

  it('8, 9 · Administrator, HR user and Viewer are unrestricted, exactly as before', async () => {
    for (const permission of ['ADMIN', 'HR', 'VIEWER']) {
      const scope = await S.resolveScope(userId, permission);
      expect(scope, permission).toBeNull();
      expect((await V.getResultViews(versionId, scope)).length).toBe(all.length);
      expect(S.positionWhere(scope)).toEqual({});
    }
    expect((await V.getBudget(versionId, null)).total.positions).toBe(all.length);
  });
});
