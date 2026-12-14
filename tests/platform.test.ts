// Platform core: permissions (role defaults, user overrides), dynamic menu, configurable entities
// with formulas / validation / workflow / organisational scope, and safe page configuration.
// Runs against a throw-away PostgreSQL copy of the test template database (tests/helpers/database.ts).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let P: typeof import('@/platform/permissions');
let E: typeof import('@/platform/entities');
let M: typeof import('@/platform/menu');
let Pg: typeof import('@/platform/pages');
let S: typeof import('@/server/scope');
let D: typeof import('@/platform/defaults');
let C: typeof import('@/core/employees');

const grading = async () => (await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => `${r.totalScore}|${r.grade}|${r.salaryMid}|${r.breakdown}`).join('\n');
let gradingBefore: string;
let viewer: { id: number; role: string; roleCode: string };
let hr: { id: number; role: string; roleCode: string };
const admin = { id: 1, role: 'ADMIN', roleCode: 'ADMIN' };
const flat = (nodes: Awaited<ReturnType<typeof M.buildMenu>>): string[] => nodes.flatMap((n) => [n.title, ...flat(n.children)]);
/** The menu items the setup hid for decision 8 (SystemSetting marker), shown again or hidden. */
const showSample = async (visible: boolean) => {
  const { SAMPLE_HIDDEN_MARKER } = await import('@/platform/defaults');
  const ids = (JSON.parse((await db.systemSetting.findUniqueOrThrow({ where: { key: SAMPLE_HIDDEN_MARKER } })).value) as { items: number[] }).items;
  await db.menuItem.updateMany({ where: { id: { in: ids } }, data: { visible } });
};

beforeAll(async () => {
  testDb = await useTestDatabase('platform');
  db = (await import('@/server/db')).db;
  [P, E, M, Pg, S, D, C] = await Promise.all([import('@/platform/permissions'), import('@/platform/entities'), import('@/platform/menu'), import('@/platform/pages'), import('@/server/scope'), import('@/platform/defaults'), import('@/core/employees')]);
  gradingBefore = await grading();
  await D.ensurePlatformDefaults();
  const v = await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } }), h = await db.user.findUniqueOrThrow({ where: { email: 'hr@grading.local' } });
  viewer = { id: v.id, role: 'VIEWER', roleCode: 'VIEWER' };
  hr = { id: h.id, role: 'HR', roleCode: 'HR' };
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('platform defaults', () => {
  it('are idempotent and describe the sample module purely as configuration', async () => {
    expect(await D.ensurePlatformDefaults()).toEqual([]);
    expect((await db.module.findMany()).map((m) => m.code).sort()).toEqual(['admin', 'competency', 'core', 'grading', 'import', 'performance', 'reports']);
    // employees are the core Employee master: a new installation has no sample employee entity,
    // an older one keeps it deactivated
    expect(await db.entity.count({ where: { active: true } })).toBe(5);
    expect(await db.entity.count({ where: { code: 'employee', active: true } })).toBe(0);
    expect(await db.entityField.count({ where: { source: 'entity:employee' } })).toBe(0);
    expect(await db.page.count({ where: { status: 'PUBLISHED' } })).toBe(6);
    // (2026-10-30: + the Competencies section of stage G1)
    expect(await db.menuItem.count({ where: { type: 'SECTION' } })).toBe(6);
    expect(await db.menuItem.count({ where: { route: '/e/employee' } })).toBe(0);
  });
});

describe('permissions', () => {
  it('14 · role-level permissions: defaults keep the existing behaviour', async () => {
    expect(await P.can(viewer, P.moduleRes('grading'), 'VIEW')).toBe(true);
    expect(await P.can(viewer, P.moduleRes('grading'), 'EXPORT')).toBe(true);
    expect(await P.can(viewer, P.moduleRes('grading'), 'EDIT')).toBe(false);
    expect(await P.can(hr, P.moduleRes('grading'), 'EDIT')).toBe(true);
    expect(await P.can(hr, P.moduleRes('grading'), 'DELETE')).toBe(true);
    expect(await P.can(admin, P.moduleRes('anything'), 'DELETE')).toBe(true);
    expect(await P.can(viewer, P.moduleRes('unknown-module'), 'VIEW')).toBe(false); // nothing granted = no access
  });

  it('13 · a user-specific permission overrides the role, in both directions', async () => {
    const res = P.moduleRes('performance');
    expect(await P.can(viewer, res, 'EDIT')).toBe(false);
    await P.setGrants('USER', String(viewer.id), res, { EDIT: 'allow' });
    expect(await P.can(viewer, res, 'EDIT')).toBe(true);   // granted to the user although the role does not have it
    await P.setGrants('USER', String(viewer.id), res, { VIEW: 'deny' });
    expect(await P.can(viewer, res, 'VIEW')).toBe(false);  // denied to the user although the role has it
    expect(await P.can(viewer, res, 'EDIT')).toBe(false);  // and without View nothing else is possible,
    expect(await P.can(viewer, res, 'EXPORT')).toBe(false); // including the Export the role would give
    expect(await P.can(hr, res, 'VIEW')).toBe(true);       // other users of other roles are unaffected
    const changes = await P.setGrants('USER', String(viewer.id), res, { EDIT: 'inherit', VIEW: 'inherit' });
    expect(changes).toEqual([['VIEW', 'deny', 'inherit'], ['EDIT', 'allow', 'inherit']]);
    expect(await P.can(viewer, res, 'VIEW')).toBe(true);
  });

  it('a setting on a page or entity overrides its module', async () => {
    const entity = P.entityRes('competency');
    expect(await P.can(viewer, entity, 'VIEW', 'performance')).toBe(true); // inherited from the module
    await P.setGrants('ROLE', 'VIEWER', entity, { VIEW: 'deny' });
    expect(await P.can(viewer, entity, 'VIEW', 'performance')).toBe(false);
    expect(await P.can(viewer, P.entityRes('employee'), 'VIEW', 'performance')).toBe(true);
    await P.setGrants('ROLE', 'VIEWER', entity, { VIEW: 'inherit' });
  });
});

describe('dynamic menu', () => {
  it('12 · items appear only for users who may open them', async () => {
    // decision 8 (2026-10-30): the sample module is hidden from the menu by default; the menu mechanism is tested on it
    // with its items shown again (and hidden afterwards)
    expect(flat(await M.buildMenu(admin, await P.loadGrants(admin), 'en'))).not.toContain('Performance');
    await showSample(true);
    const adminMenu = flat(await M.buildMenu(admin, await P.loadGrants(admin), 'en'));
    const viewerMenu = flat(await M.buildMenu(viewer, await P.loadGrants(viewer), 'en'));
    expect(adminMenu).toEqual(expect.arrayContaining(['Grading', 'Performance', 'Reports', 'Administration', 'Menu Management', 'Page Builder']));
    expect(viewerMenu).toEqual(expect.arrayContaining(['Dashboard', 'Core HR', 'Employees', 'Grading', 'Positions', 'Performance', 'Reports']));
    expect(viewerMenu).not.toContain('Administration');
    expect(viewerMenu).not.toContain('Menu Management');

    // Grading = yes, Performance = no, Reports = yes
    await P.setGrants('USER', String(viewer.id), P.moduleRes('performance'), { VIEW: 'deny' });
    const limited = flat(await M.buildMenu(viewer, await P.loadGrants(viewer), 'en'));
    expect(limited).toEqual(expect.arrayContaining(['Dashboard', 'Grading', 'Reports']));
    expect(limited).not.toContain('Performance');
    expect(limited).not.toContain('Evaluations');
    expect(limited).not.toContain('Performance Reports');
    await P.setGrants('USER', String(viewer.id), P.moduleRes('performance'), { VIEW: 'inherit' });
    await showSample(false);
  });

  it('3 · menu configuration persists; a deactivated module or an unpublished page disappears; titles follow the language', async () => {
    await showSample(true);
    expect(flat(await M.buildMenu(viewer, await P.loadGrants(viewer), 'az'))).toEqual(expect.arrayContaining(['Dərəcələndirmə', 'Vəzifələr', 'Fəaliyyət']));
    const section = await db.menuItem.create({ data: { type: 'SECTION', titleAz: 'Təlim', titleEn: 'Training', icon: 'star', sortOrder: 50 } });
    const page = await db.page.findFirstOrThrow({ where: { slug: 'performance/goals' } });
    await db.menuItem.create({ data: { parentId: section.id, type: 'LINK', titleAz: 'Hədəflər 2', titleEn: 'Goals again', pageId: page.id, sortOrder: 1 } });
    expect(flat(await M.buildMenu(viewer, await P.loadGrants(viewer), 'en'))).toEqual(expect.arrayContaining(['Training', 'Goals again']));
    await db.page.update({ where: { id: page.id }, data: { status: 'DRAFT' } });
    const after = flat(await M.buildMenu(viewer, await P.loadGrants(viewer), 'en'));
    expect(after).not.toContain('Goals again');
    expect(after).not.toContain('Training'); // a section with nothing to open is not shown
    await db.page.update({ where: { id: page.id }, data: { status: 'PUBLISHED' } });
    await db.module.update({ where: { code: 'performance' }, data: { active: false } });
    expect(flat(await M.buildMenu(admin, await P.loadGrants(admin), 'en'))).not.toContain('Performance');
    await db.module.update({ where: { code: 'performance' }, data: { active: true } });
    await db.menuItem.deleteMany({ where: { OR: [{ parentId: section.id }, { id: section.id }] } });
    await showSample(false);
  });

  it('1, 2 · sidebar preferences are stored per user', () => {
    expect(M.readPrefs('{}')).toEqual({ collapsed: false, closed: [] });
    expect(M.readPrefs('{"collapsed":true,"closed":[3,"x",5]}')).toEqual({ collapsed: true, closed: [3, 5] });
    expect(M.readPrefs('not json')).toEqual({ collapsed: false, closed: [] });
  });
});

describe('configurable entities', () => {
  let unitA: number, unitB: number, empA: number, empB: number, cycle: number;
  const none = null;

  it('9 · custom entity CRUD with validation, lookups and a calculated field', async () => {
    // two core employees on positions of two different units
    const [pa, pb] = await db.position.findMany({ where: { active: true, orgUnitId: { not: null } }, orderBy: { rowNo: 'asc' }, distinct: ['orgUnitId'], take: 2 });
    [unitA, unitB] = [pa.orgUnitId!, pb.orgUnitId!];
    const who = { name: 'test', companyId: 1 };
    const person = (employeeNo: string, firstName: string, lastName: string) => ({ employeeNo, firstName, lastName, middleName: null, birthDate: null, genderId: null, email: null, phone: null, statusId: null, hireDate: null, terminationDate: null, terminationReasonId: null });
    empA = (await C.createEmployee(1, person('T0001', 'Aysel', 'Məmmədova'), who)).id;
    empB = (await C.createEmployee(1, person('T0002', 'Rəşad', 'Əliyev'), who)).id;
    await C.addAssignment(1, none, empA, { positionId: pa.id, startDate: new Date('2026-01-01'), employmentTypeId: null, isPrimary: true }, who);
    await C.addAssignment(1, none, empB, { positionId: pb.id, startDate: new Date('2026-01-01'), employmentTypeId: null, isPrimary: true }, who);
    const cycleE = (await E.loadEntity('performance_cycle'))!, goal = (await E.loadEntity('employee_goal'))!;
    await expect(E.createRecord(goal, { employee: '999999', goal: 'x' }, none, 'en', 'test')).rejects.toThrow(/not a valid option/); // only real employees
    cycle = (await E.createRecord(cycleE, { name: '2026', start_date: '2026-01-01', end_date: '2026-12-31', evaluation_type: 'annual' }, none, 'en', 'test')).id;
    await expect(E.createRecord(cycleE, { name: 'bad', start_date: '01.01.2026', end_date: '2026-12-31' }, none, 'en', 'test')).rejects.toThrow(/not a valid date/);

    const g = await E.createRecord(goal, { employee: String(empA), cycle: String(cycle), goal: 'Reduce turnover', weight: '40', target: '10', actual: '8' }, none, 'en', 'test');
    expect(g.data.score).toBe(80);                                     // IF(target = 0, 0, ROUND(MIN(actual / target, 1.2) * 100, 1))
    expect(g.orgUnitId).toBe(unitA);                                   // scope is taken from the employee the goal belongs to
    await expect(E.createRecord(goal, { employee: String(empA), goal: 'x', weight: '140' }, none, 'en', 'test')).rejects.toThrow(/at most 100/);
    const upd = await E.updateRecord(goal, g.id, { employee: String(empA), goal: 'Reduce turnover', weight: '40', target: '10', actual: '15' }, none, 'en');
    expect(upd.after.data.score).toBe(120);                            // capped at 120
    expect((await E.listRecords(goal, none)).length).toBe(1);
    await E.deleteRecord(goal, g.id, none);
    expect((await E.listRecords(goal, none)).length).toBe(0);
  });

  it('formulas: the final score is computed on the server, and only safe expressions are accepted', async () => {
    const ev = (await E.loadEntity('performance_evaluation'))!;
    const comp = (await E.loadEntity('competency'))!;
    const c1 = await E.createRecord(comp, { name_az: 'Komanda işi', name_en: 'Teamwork', category: 'core', weight: '50', scale: '5', active: 'on' }, none, 'en', 'test');
    const r = await E.createRecord(ev, { employee: String(empA), cycle: String(cycle), goal_score: '90', competency_score: '70', competencies: [String(c1.id)], final_score: '999', rating: 'A' }, none, 'en', 'test');
    expect(r.data.final_score).toBe(82);       // 90 × 60% + 70 × 40%; the submitted 999 is ignored
    expect(r.data.rating).toBe('B');
    expect(r.data.competencies).toEqual([String(c1.id)]); // many-to-many lookup
    expect(r.status).toBe('draft');
    expect(r.data.improvement_plan ?? null).toBeNull();   // hidden while "needs plan" is off

    const codes = ev.fields.map((f) => f.code);
    expect(E.formulaProblems('goal_score * 60% + competency_score * 40%', codes)).toEqual([]);
    expect(E.formulaProblems('AVG(goal_score, competency_score)', codes)).toEqual([]);
    expect(E.formulaProblems('WEIGHTED(goal_score, 0.6, competency_score, 0.4)', codes)).toEqual([]);
    expect(E.formulaProblems('salary * 2', codes)).toEqual(['Unknown name "salary"']);
    expect(E.formulaProblems('EVAL("1")', codes)).toEqual(['Function EVAL is not allowed']);
    for (const bad of ['process.exit(1)', 'SELECT * FROM User', 'require("fs")', 'goal_score; DROP TABLE x', '() => 1']) expect(E.formulaProblems(bad, codes).length, bad).toBeGreaterThan(0);
  });

  it('workflow: only configured transitions, by the right role and permission, with a comment where required', async () => {
    const ev = (await E.loadEntity('performance_evaluation'))!;
    const rec = (await E.listRecords(ev, none))[0];
    const all = () => true, editOnly = (p: string) => p === 'EDIT';
    await expect(E.transitionRecord(ev, rec.id, 'approved', '', none, 'HR', false, all)).rejects.toThrow(/not allowed/); // draft → approved is not a transition
    await E.transitionRecord(ev, rec.id, 'submitted', '', none, 'VIEWER', false, editOnly);
    await E.transitionRecord(ev, rec.id, 'manager_review', '', none, 'VIEWER', false, editOnly);
    await expect(E.transitionRecord(ev, rec.id, 'hr_review', '', none, 'VIEWER', false, editOnly)).rejects.toThrow(/not allowed/); // needs APPROVE
    await E.transitionRecord(ev, rec.id, 'hr_review', '', none, 'VIEWER', false, all);
    await expect(E.transitionRecord(ev, rec.id, 'approved', '', none, 'VIEWER', false, all)).rejects.toThrow(/not allowed/);   // only the HR role
    await expect(E.transitionRecord(ev, rec.id, 'rejected', '', none, 'HR', false, all)).rejects.toThrow(/comment is required/);
    expect(await E.transitionRecord(ev, rec.id, 'approved', '', none, 'HR', false, all)).toEqual({ from: 'hr_review', to: 'approved' });
    await expect(E.updateRecord(ev, rec.id, { employee: String(empA), cycle: String(cycle), goal_score: '10', competency_score: '10' }, none, 'en')).rejects.toThrow(/read-only/);
  });

  it('15, 16 · organisational scope applies to configurable records too', async () => {
    const comp = (await E.loadEntity('competency'))!, ev = (await E.loadEntity('performance_evaluation'))!, goal = (await E.loadEntity('employee_goal'))!;
    const scope: import('@/server/scope').Scope = { unitIds: new Set([unitA]), grants: [] };
    expect((await E.lookupOptions('employees', scope, 'en')).map((o) => o.value)).toEqual([String(empA)]); // unit B's employee is invisible
    expect((await E.lookupOptions('employees', none, 'en')).map((o) => o.value)).toEqual(expect.arrayContaining([String(empA), String(empB)]));
    expect((await E.listRecords(ev, scope)).length).toBe(1);                            // evaluation of an employee in unit A
    expect((await E.listRecords(ev, { unitIds: new Set([unitB]), grants: [] })).length).toBe(0);
    expect((await E.listRecords(comp, scope)).length).toBe(1);                          // catalogue without a scope field: shared
    const other = await E.createRecord(goal, { employee: String(empB), goal: 'B goal' }, none, 'en', 'test');
    expect(other.orgUnitId).toBe(unitB);
    expect(await E.getRecord(goal, other.id, scope)).toBeNull();                        // direct access by id is refused
    await expect(E.updateRecord(goal, other.id, { employee: String(empA), goal: 'hack' }, scope, 'en')).rejects.toThrow(/not found/);
    await expect(E.deleteRecord(goal, other.id, scope)).rejects.toThrow(/not found/);
    await expect(E.createRecord(goal, { employee: String(empB), goal: 'Outside' }, scope, 'en', 't')).rejects.toThrow(/not a valid option/); // unit B's employee is not even offered
    expect((await E.lookupOptions('orgUnits', scope, 'en')).map((o) => o.value)).toEqual([String(unitA)]);
    expect(S.inScope(scope, { unit1Id: unitB, unit2Id: null, unit3Id: null })).toBe(false); // grading scope is unchanged
  });

  it('18 · labels of fields, options and statuses exist in both languages', async () => {
    const cyc = (await E.loadEntity('performance_cycle'))!;
    const f = cyc.fields.find((x) => x.code === 'evaluation_type')!;
    expect([f.labelAz, f.labelEn]).toEqual(['Qiymətləndirmə növü', 'Evaluation type']);
    expect(E.fieldOptions(f, 'az').map((o) => o.label)).toEqual(['İllik', 'Yarımillik', 'Sınaq müddəti']);
    expect(E.fieldOptions(f, 'en').map((o) => o.label)).toEqual(['Annual', 'Mid-year', 'Probation']);
    const ev = (await E.loadEntity('performance_evaluation'))!;
    expect(ev.workflow!.statuses.find((s) => s.code === 'hr_review')).toMatchObject({ nameAz: 'HR baxışı', nameEn: 'HR review' });
  });
});

describe('pages', () => {
  it('24 · a page definition can only contain known components; HTML, scripts and external links are dropped', () => {
    const cfg = Pg.sanitizeConfig({ rows: [{ columns: [{ width: 'huge', onclick: 'alert(1)', components: [
      { type: 'heading', textEn: '<script>alert(1)</script>', level: '9', dangerouslySetInnerHTML: { __html: 'x' } },
      { type: 'script', src: 'https://evil.example/x.js' },
      { type: 'html', html: '<img onerror=alert(1)>' },
      { type: 'button', labelEn: 'Go', href: 'javascript:alert(1)' },
      { type: 'button', labelEn: 'Go', href: 'https://evil.example' },
      { type: 'button', labelEn: 'Go', href: '//evil.example' },
      { type: 'button', labelEn: 'Go', href: '/p/performance/goals' },
      { type: 'datagrid', entity: 'employee; DROP TABLE User', columns: ['name', '../x', 'ok_field'] },
    ] }] }] });
    const comps = cfg.rows[0].columns[0].components;
    expect(cfg.rows[0].columns[0].width).toBe('full');
    expect(Object.keys(cfg.rows[0].columns[0])).not.toContain('onclick');
    expect(comps.map((c) => c.type)).toEqual(['heading', 'button', 'button', 'button', 'button', 'datagrid']);
    expect(comps[0]).toEqual({ type: 'heading', textAz: '', textEn: '<script>alert(1)</script>', level: '1' }); // kept as text; React renders it escaped
    expect(comps.slice(1, 5).map((c) => c.href)).toEqual(['', '', '', '/p/performance/goals']);
    expect(comps[5]).toMatchObject({ entity: '', columns: ['name', 'ok_field'] });
    expect(Pg.sanitizeConfig('not json')).toEqual({ rows: [] });
  });

  it('20 · page access modes are decided on the server', async () => {
    const grants = await P.loadGrants(viewer);
    const page = { slug: 'performance/goals', accessMode: 'PERMISSION', accessRoles: '[]', accessUsers: '[]' };
    expect(Pg.pageAccess(page, 'performance', viewer, grants)).toBe(true);
    expect(Pg.pageAccess(page, 'unknown', viewer, grants)).toBe(false);
    expect(Pg.pageAccess({ ...page, accessMode: 'ROLES', accessRoles: '["HR"]' }, 'performance', viewer, grants)).toBe(false);
    expect(Pg.pageAccess({ ...page, accessMode: 'ROLES', accessRoles: '["HR"]' }, 'performance', hr, await P.loadGrants(hr))).toBe(true);
    expect(Pg.pageAccess({ ...page, accessMode: 'USERS', accessUsers: `[${viewer.id}]` }, 'unknown', viewer, grants)).toBe(true);
    expect(Pg.pageAccess({ ...page, accessMode: 'USERS', accessUsers: '[]' }, 'performance', viewer, grants)).toBe(false);
    expect(Pg.pageAccess({ ...page, accessMode: 'AUTH' }, 'unknown', viewer, grants)).toBe(true);
    expect(Pg.pageAccess({ ...page, accessMode: 'USERS', accessUsers: '[]' }, 'unknown', admin, grants)).toBe(true);
  });
});

describe('grading is untouched', () => {
  it('22 · stored grading results are identical after all platform operations', async () => {
    expect(await grading()).toBe(gradingBefore);
  });
});
