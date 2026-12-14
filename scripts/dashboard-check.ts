// The dashboard over HTTP on the isolated copy (check:all, before the period is closed by core-check): the HR overview
// is shown with or without an active grading period, every figure equals what the database holds (counted here
// independently), the structure scope of a Structure Manager narrows the figures, the links follow the user's rights,
// employees are a real 0 when there are none, and opening the dashboard writes nothing.
// (Without an active period: core-check, after it closes the period. Without the grading right: platform-check.)

import { db } from '@/server/db';
import { assertTarget, check, finish, get, signIn } from './http-harness';

const strip = (s: string) => s.replace(/<!-- -->/g, '');
const figure = (html: string, key: string) => { const m = new RegExp(`data-dash="${key}">([^<]*)<`).exec(html); return m ? Number(m[1].replace(/\D/g, '')) : null; };

async function main() {
  await assertTarget();
  const admin = await signIn('admin@grading.local', 'Admin#2026'), viewer = await signIn('viewer@grading.local', 'Viewer#2026');
  const pos = { companyId: 1, deletedAt: null, active: true };

  // --- organisation-wide: the figures are the database's -------------------------------------------------
  const t0 = Date.now();
  const home = strip(await get('/', admin));
  const ms = Date.now() - t0;
  const positions = await db.position.count({ where: pos });
  const headcount = (await db.position.aggregate({ where: pos, _sum: { headcount: true } }))._sum.headcount ?? 0;
  const units = await db.orgUnit.count({ where: { companyId: 1, deletedAt: null, active: true } });
  const employees = await db.employee.count({ where: { companyId: 1, deletedAt: null, active: true } });
  const vacancies = async (where: object) => {
    const list = await db.position.findMany({ where, select: { headcount: true, _count: { select: { assignments: { where: { status: 'ACTIVE', isPrimary: true, startDate: { lte: new Date() } } } } } } });
    return list.reduce((n, p) => n + Math.max(0, p.headcount - p._count.assignments), 0);
  };
  const period = await db.evaluationPeriod.findFirst({ where: { domain: 'GRADING', status: 'ACTIVE' } });
  check(home.includes('data-dashboard-core') && figure(home, 'positions') === positions && figure(home, 'headcount') === headcount && figure(home, 'units') === units,
    `overview: ${positions} active positions, headcount ${headcount} (a figure of its own), ${units} active units — as in the database`);
  check(figure(home, 'employees') === employees && (employees > 0 || home.includes('No employees entered yet')), `overview: active employees ${employees}${employees === 0 ? ' — a real 0, nothing invented' : ''}`);
  check(figure(home, 'vacancies') === (await vacancies(pos)), `overview: vacancies = Σ max(0, headcount − current primary assignments) = ${await vacancies(pos)}`);
  check(!!period && home.includes('data-dash-grading="active"') && home.includes(period.name) && home.includes('data-header-period="active"'), 'grading: the section of the active period, named in the header apart from the model');
  check(['/structures', '/positions', '/core/employees', '/structures/versions', '/grading/periods', '/import'].every((h) => home.includes(`href="${h}"`)), 'quick links: structure, positions, employees, structure versions, periods, import (administrator)');

  // --- two employees: one in a unit, one elsewhere ---------------------------------------------------------
  const unitA = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, level: 1, active: true, positions1: { some: { active: true } } }, orderBy: { id: 'asc' } });
  const inside = await db.position.findFirstOrThrow({ where: { ...pos, unit1Id: unitA.id, headcount: { gt: 0 } }, orderBy: { id: 'asc' } });
  const outside = await db.position.findFirstOrThrow({ where: { ...pos, NOT: { unit1Id: unitA.id }, headcount: { gt: 0 } }, orderBy: { id: 'asc' } });
  const mk = async (no: string, p: typeof inside) => {
    const e = await db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'Dash', fullName: `Dash ${no}` } });
    await db.employeeAssignment.create({ data: { companyId: 1, employeeId: e.id, positionId: p.id, orgUnitId: p.orgUnitId!, startDate: new Date('2026-01-01T00:00:00Z') } });
    return e;
  };
  const made = [await mk('DASH-1', inside), await mk('DASH-2', outside)];
  const home2 = strip(await get('/', admin));
  check(figure(home2, 'employees') === employees + 2 && figure(home2, 'vacancies') === (await vacancies(pos)) && figure(home2, 'vacancies') === figure(home, 'vacancies')! - 2,
    'employees: two placed employees count, and each fills one place of its position (vacancies − 2)');

  // --- a Structure Manager: their units only ---------------------------------------------------------------
  const sm = await db.user.create({ data: { email: 'sm.dash@grading.local', name: 'SM Dash', role: 'STRUCTURE_MANAGER', passwordHash: (await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } })).passwordHash } });
  await db.userStructureAccess.create({ data: { userId: sm.id, orgUnitId: unitA.id, includeChildren: true } });
  const smCookie = await signIn('sm.dash@grading.local', 'Viewer#2026');
  // the granted unit and its sub-units, walked here
  const all = await db.orgUnit.findMany({ where: { companyId: 1, deletedAt: null }, select: { id: true, parentId: true, active: true } });
  const mine = new Set([unitA.id]);
  for (let grew = true; grew;) { grew = false; for (const u of all) if (u.parentId !== null && mine.has(u.parentId) && !mine.has(u.id)) { mine.add(u.id); grew = true; } }
  const ids = [...mine];
  const scoped = { ...pos, OR: [{ unit3Id: { in: ids } }, { unit3Id: null, unit2Id: { in: ids } }, { unit3Id: null, unit2Id: null, unit1Id: { in: ids } }] };
  const smHome = strip(await get('/', smCookie));
  check(figure(smHome, 'positions') === (await db.position.count({ where: scoped })) && figure(smHome, 'positions')! < positions && figure(smHome, 'units') === all.filter((u) => mine.has(u.id) && u.active).length,
    `scope: the Structure Manager sees ${figure(smHome, 'positions')} positions and ${figure(smHome, 'units')} units of their branch, not the organisation`);
  check(figure(smHome, 'employees') === 1 && figure(smHome, 'vacancies') === (await vacancies(scoped)), 'scope: one employee (the one placed in their branch); vacancies of their branch');
  check(!smHome.includes('href="/import"') && !smHome.includes('href="/structures/versions"') && !smHome.includes('href="/grading/periods"'), 'scope: no import, structure versions or period management link');
  const vHome = strip(await get('/', viewer));
  check(vHome.includes('data-dashboard-core') && !vHome.includes('href="/import"') && !vHome.includes('href="/grading/periods"') && !vHome.includes('data-dash="draft"'), 'Viewer: the overview, without import, period management or the draft');

  // --- reading the dashboard writes nothing; it answers quickly ------------------------------------------
  const audit0 = await db.auditLog.count(), business0 = JSON.stringify([await db.position.findMany({ orderBy: { id: 'asc' } }), await db.orgUnit.findMany({ orderBy: { id: 'asc' } }), await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } })]);
  for (const c of [admin, smCookie, viewer]) await get('/', c);
  check((await db.auditLog.count()) === audit0 && JSON.stringify([await db.position.findMany({ orderBy: { id: 'asc' } }), await db.orgUnit.findMany({ orderBy: { id: 'asc' } }), await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } })]) === business0, 'read only: opening the dashboard writes nothing (no audit line, no business data)');
  check(ms < 3000, `performance: the dashboard answered in ${ms} ms`);

  // the copy goes on to the next checks as it was
  // (the account keeps its sign-in in the audit log: it is deactivated, not deleted)
  await db.userStructureAccess.deleteMany({ where: { userId: sm.id } });
  await db.user.update({ where: { id: sm.id }, data: { active: false } });
  await db.employeeAssignment.deleteMany({ where: { employeeId: { in: made.map((e) => e.id) } } });
  await db.employee.deleteMany({ where: { id: { in: made.map((e) => e.id) } } });
  await finish('dashboard');
}

main().catch((e) => { console.error(e); process.exit(1); });
