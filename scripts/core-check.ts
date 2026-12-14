// Core HR master data over HTTP, on the isolated database copy ("npm run check:core"):
// menu and route access per role, employee create / edit with optimistic concurrency, assignments,
// organisational scope for a Structure Manager (screens, search API, export), lookup administration
// reserved to the Company Administrator, data quality — and grading results that do not move.

import ExcelJS from 'exceljs';
import { db } from '@/server/db';
import { assertTarget, BASE, check, finish, get, signIn, status, submit } from './http-harness';
import { setGrants } from '@/platform/permissions';
// on the isolated copy only: stands in for the structure map that cannot be applied in the application yet
import { enableTestCoding } from '../tests/helpers/coding';

const results = async () => (await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => `${r.totalScore}|${r.grade}|${r.salaryMid}`).join('\n');
const strip = (s: string) => s.replace(/<!-- -->/g, '');

async function main() {
  await assertTarget();
  // English texts, and every menu section unfolded (folded sections do not render their links)
  await db.user.updateMany({ data: { locale: 'en', prefs: '{}' } });
  const before = await results();
  const admin = await signIn('admin@grading.local', 'Admin#2026'), hr = await signIn('hr@grading.local', 'HrUser#2026'), viewer = await signIn('viewer@grading.local', 'Viewer#2026');
  check(admin.length > 40 && hr.length > 40 && viewer.length > 40, 'Administrator, HR user and Viewer sign in');

  // --- menu and routes ----------------------------------------------------------------------------
  const adminHome = await get('/', admin), viewerHome = await get('/', viewer);
  check(['/core/employees', '/core/data-quality', '/admin/lookups'].every((h) => adminHome.includes(`href="${h}"`)), 'Administrator menu: Employees, Data quality, Lookups');
  // phase A: Core HR = Structure, Positions, Employees, Data quality — then the Grading section; each link once
  // the menu only: the dashboard itself links to these pages too (its quick links)
  const adminMenu = /<aside[\s\S]*?<\/aside>/.exec(adminHome)?.[0] ?? '';
  const at = (h: string) => adminMenu.indexOf(`href="${h}"`);
  const order = ['/structures', '/positions', '/core/employees', '/core/data-quality', '/evaluation'].map(at);
  check(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])) && adminMenu.split('href="/positions"').length === 2 && adminMenu.split('href="/structures"').length === 2,
    'menu: Structure, Positions, Employees and Data quality under Core HR, each once, before the Grading section');
  check(viewerHome.includes('href="/core/employees"') && !viewerHome.includes('href="/admin/lookups"') && !viewerHome.includes('href="/e/employee"'), 'Viewer menu: Employees, no Lookups, no separate sample employee entity');
  check((await status('/admin/lookups', hr)) === 307 && (await status('/admin/lookups', admin)) === 200, 'Lookups administration is for the Company Administrator only');
  check((await status('/core/employees/new', viewer)) === 307, 'a Viewer cannot open the new-employee form');

  // --- employee create (HR) and a refused direct post (Viewer) ------------------------------------
  const [pa, pb] = await db.position.findMany({ where: { active: true, orgUnitId: { not: null } }, orderBy: { rowNo: 'asc' }, distinct: ['orgUnitId'], take: 2 });
  const female = await db.lookupValue.findFirstOrThrow({ where: { code: 'F', type: { code: 'GENDER' } } });
  await submit('/core/employees/new', 'name="employeeNo"', { employeeNo: 'HTTP-001', lastName: 'Nəbiyeva', firstName: 'Günay', genderId: String(female.id), hireDate: '2026-01-10', email: 'gunay@example.test' }, { cookie: hr });
  const e1 = await db.employee.findFirst({ where: { employeeNo: 'HTTP-001' } });
  check(!!e1 && e1.fullName === 'Nəbiyeva Günay' && e1.genderId === female.id, 'HR creates an employee; the gender is stored as a lookup id');
  const sneaky = await submit('/core/employees/new', 'name="employeeNo"', { employeeNo: 'HTTP-X', lastName: 'X', firstName: 'Y' }, { cookie: viewer, htmlCookie: hr });
  check(strip(sneaky.body).includes('permission') && !(await db.employee.findFirst({ where: { employeeNo: 'HTTP-X' } })), 'a Viewer posting the employee form directly is refused');
  const dup = await submit('/core/employees/new', 'name="employeeNo"', { employeeNo: 'HTTP-001', lastName: 'Dup', firstName: 'Dup' }, { cookie: hr });
  check(strip(dup.body).includes('already exists'), 'the employee number is unique');

  // --- assignment and optimistic concurrency -----------------------------------------------------
  const page = `/core/employees/${e1!.id}`;
  await submit(page, ['name="positionId"', 'name="startDate"'], { positionId: String(pa.id), startDate: '2026-01-10' }, { cookie: hr });
  const a1 = await db.employeeAssignment.findFirst({ where: { employeeId: e1!.id } });
  check(!!a1 && a1.positionId === pa.id && a1.orgUnitId === pa.orgUnitId && a1.status === 'ACTIVE', 'HR places the employee on a position; the unit comes from the position');
  const missing = await submit(page, ['name="positionId"', 'name="startDate"'], { positionId: '999999', startDate: '2026-03-01' }, { cookie: hr });
  check(strip(missing.body).includes('Position not found'), 'a position that does not exist is refused');
  const stale = (await db.employee.findUniqueOrThrow({ where: { id: e1!.id } })).updatedAt.toISOString();
  await submit(page, ['name="version"', 'name="employeeNo"'], { phone: '+994 12 000 00 01' }, { cookie: hr });
  const conflict = await submit(page, ['name="version"', 'name="employeeNo"'], { version: stale, lastName: 'Overwritten' }, { cookie: hr });
  check(strip(conflict.body).includes('Someone else changed') && (await db.employee.findUniqueOrThrow({ where: { id: e1!.id } })).lastName === 'Nəbiyeva', 'optimistic concurrency: a save based on an outdated version is refused');
  const profile = strip(await get(page, hr));
  check(profile.includes('data-employee-360') && profile.includes(pa.pcode) && profile.includes('Grade and salary range'), 'Employee 360: personal data, position, structure, grade');

  // --- Structure Manager scope ------------------------------------------------------------------
  const e2 = await db.employee.create({ data: { employeeNo: 'HTTP-002', firstName: 'Other', lastName: 'Unit', fullName: 'Unit Other' } });
  await db.employeeAssignment.create({ data: { employeeId: e2.id, positionId: pb.id, orgUnitId: pb.orgUnitId!, startDate: new Date('2026-01-01') } });
  const sm = await db.user.create({ data: { email: 'sm.core@grading.local', name: 'SM Core', role: 'STRUCTURE_MANAGER', passwordHash: (await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } })).passwordHash } });
  await db.userStructureAccess.create({ data: { userId: sm.id, orgUnitId: pa.orgUnitId!, includeChildren: true } });
  const smCookie = await signIn('sm.core@grading.local', 'Viewer#2026');
  const smList = await get('/core/employees', smCookie);
  check(smList.includes('HTTP-001') && !smList.includes('HTTP-002'), 'a Structure Manager sees the employees of their units only');
  check((await status(`/core/employees/${e2.id}`, smCookie)) === 404, 'and cannot open another unit’s employee by URL');
  const opts = await (await fetch(`${BASE}/api/core/options?source=employees&q=HTTP`, { headers: { cookie: smCookie } })).json() as { items: { label: string }[] };
  check(opts.items.length === 1 && opts.items[0].label.includes('HTTP-001'), 'the search API applies the same scope');
  const xl = new ExcelJS.Workbook();
  await xl.xlsx.load(await (await fetch(`${BASE}/api/core/export?kind=employees&show=all`, { headers: { cookie: smCookie } })).arrayBuffer());
  const exported = xl.worksheets[0].getColumn(1).values.slice(2).map(String);
  check(exported.includes('HTTP-001') && !exported.includes('HTTP-002'), 'the export applies the same scope');
  check((await status('/core/data-quality', smCookie)) === 200 && (await status('/core/data-quality', hr)) === 200, 'Data quality opens for HR and the Structure Manager');
  // B0: the text ↔ ID consistency section (reference data is consistent; reading changes nothing)
  const dqBefore = await results();
  const dqHr = await get('/core/data-quality', hr), dqSm = await get('/core/data-quality', smCookie);
  const found = await (await import('@/core/consistency')).consistencyReport(1, null);
  if (found.length) console.log('     consistency issues:', found.map((i) => `${i.relation}/${i.kind} ${i.record} ${i.code}: ${i.textValue} | ${i.idValue}`).join('; '));
  check(dqHr.includes('data-consistency-summary') && dqSm.includes('data-consistency-summary') && !dqHr.includes('data-consistency-issues'), 'Data quality shows the text/ID consistency section; the reference data has no problems');
  check((await results()) === dqBefore, 'opening the consistency check changes no grading result');

  // --- B1: structure / position rights apart from grading ------------------------------------------
  const hrRow = await db.user.findUniqueOrThrow({ where: { email: 'hr@grading.local' } });
  const evaluated = await db.position.findFirstOrThrow({ where: { active: true, assessments: { some: {} } }, orderBy: { id: 'asc' } });
  // an HR account without grading, and one without positions (both made in this throw-away database)
  const noGrading = await db.user.create({ data: { email: 'b1.nograding@grading.local', name: 'B1 no grading', role: 'HR', passwordHash: hrRow.passwordHash } });
  await setGrants('USER', String(noGrading.id), 'module:grading', { VIEW: 'deny' });
  const noPositions = await db.user.create({ data: { email: 'b1.nopositions@grading.local', name: 'B1 no positions', role: 'HR', passwordHash: hrRow.passwordHash } });
  await setGrants('USER', String(noPositions.id), 'core:positions', { VIEW: 'deny' });
  const ng = await signIn('b1.nograding@grading.local', 'HrUser#2026'), np = await signIn('b1.nopositions@grading.local', 'HrUser#2026');
  check(ng.length > 40 && np.length > 40, 'B1: test accounts sign in');
  const ngList = await get('/positions', ng), ngPage = await get(`/positions/${evaluated.id}`, ng);
  check((await status('/positions', ng)) === 200 && !ngList.includes('Not evaluated') && !/<th[^>]*>Score<\/th>/.test(ngList), 'B1: without grading, positions open — without scores and grades');
  check(!ngPage.includes('Assessment history') && !ngPage.includes(`href="/evaluation/${evaluated.id}"`), 'B1: the position page shows no assessment history and no Evaluate link');
  check((await status('/evaluation', ng)) === 307 && (await status(`/evaluation/${evaluated.id}`, ng)) === 307 && (await status('/grading', ng)) === 307, 'B1: grading pages stay closed by direct URL');
  const b1Before = await results();
  const headcountEdit = await submit(`/positions/${evaluated.id}`, 'name="pcode"', { headcount: String(evaluated.headcount + 1) }, { cookie: ng });
  check(!/permission/i.test(headcountEdit.body) && (await db.position.findUniqueOrThrow({ where: { id: evaluated.id } })).headcount === evaluated.headcount + 1, 'B1: a non-scored field (headcount) can be saved with the positions right alone');
  const otherCategory = await db.jobCategory.findFirstOrThrow({ where: { active: true, nameAz: { not: evaluated.positionCategory } } });
  const scoredEdit = await submit(`/positions/${evaluated.id}`, 'name="pcode"', { jobCategoryId: String(otherCategory.id) }, { cookie: ng });
  check(/permission/i.test(scoredEdit.body) && (await db.position.findUniqueOrThrow({ where: { id: evaluated.id } })).positionCategory === evaluated.positionCategory, 'B1: changing a scored field needs the grading right too (refused, nothing saved)');
  const toggle = await submit('/positions', [`name="id" value="${evaluated.id}"`, 'Deactivate'], {}, { cookie: ng, htmlCookie: hr });
  check(/permission/i.test(toggle.body) && (await db.position.findUniqueOrThrow({ where: { id: evaluated.id } })).active, 'B1: deactivating an evaluated position needs the grading right too');
  check((await results()) === b1Before, 'B1: no grading result moved');
  check((await status('/positions', np)) === 307 && (await status(`/positions/${evaluated.id}`, np)) === 307 && (await status('/structures', np)) === 200, 'B1: without the positions right the pages are closed by direct URL; the structure stays open');
  const replay = await submit(`/positions/${evaluated.id}`, 'name="pcode"', { headcount: '99' }, { cookie: np, htmlCookie: hr });
  check(/permission/i.test(replay.body) && (await db.position.findUniqueOrThrow({ where: { id: evaluated.id } })).headcount !== 99, 'B1: replaying the position form without the positions right is refused');
  check((await fetch(`${BASE}/api/export?type=positions`, { headers: { cookie: np } })).status === 403 && (await fetch(`${BASE}/api/export?type=positions`, { headers: { cookie: ng } })).status === 200, 'B1: the positions export follows the positions right, not the grading right');
  check(!(await get('/', np)).includes('href="/positions"') && (await get('/', ng)).includes('href="/positions"') && !(await get('/', ng)).includes('href="/evaluation"'), 'B1: the menu matches: Positions follow the positions right, the Grading items the grading right');

  // --- B2: the position form chooses existing units; nothing is created ---------------------------
  const { syncUnitCore } = await import('@/core/units');
  const b2Before = await results();
  const unitCount = () => db.orgUnit.count();
  const [l1a, l1b] = await db.orgUnit.findMany({ where: { level: 1, active: true, children: { some: { level: 2 } } }, orderBy: { id: 'asc' }, take: 2 });
  const l2a = await db.orgUnit.findFirstOrThrow({ where: { parentId: l1a.id, level: 2 }, orderBy: { id: 'asc' } });
  const l2b = await db.orgUnit.findFirstOrThrow({ where: { parentId: l1b.id, level: 2 }, orderBy: { id: 'asc' } });
  // two units with the same name under different parents, and a unit of another company (this throw-away database only)
  const twinA = await db.orgUnit.create({ data: { name: 'B2 twin', type: l2a.type, level: 2, parentId: l1a.id } }); await syncUnitCore(db, twinA.id);
  const twinB = await db.orgUnit.create({ data: { name: 'B2 twin', type: l2b.type, level: 2, parentId: l1b.id } }); await syncUnitCore(db, twinB.id);
  const otherCo = await db.company.create({ data: { code: 'B2OTHER', name: 'B2 other company', licensedUsers: 1 } });
  const foreign = await db.orgUnit.create({ data: { companyId: otherCo.id, name: 'Foreign unit', type: l1a.type, level: 1 } });
  const n0 = await unitCount();
  // B4.5: no PCODE without a mapped structure — the form says what is missing; the server refuses the save
  // (twinA was just created: whatever an earlier check of this run coded, this unit is not coded)
  const blockedPage = strip(await get('/positions/new', hr));
  check(blockedPage.includes('data-pcode-preview') && !blockedPage.includes('name="pcode"'), 'B4.5: the new-position form has no Pcode field; the code is issued automatically');
  const blocked = await submit('/positions/new', 'name="headcount"', { title: 'B45 blocked', headcount: '1', unit1Id: String(l1a.id), unit2Id: String(twinA.id) }, { cookie: hr });
  check(/Automatic PCODE is not set up yet|Automatic PCODE is not switched on yet|have no coding level yet/.test(strip(blocked.body)) && !(await db.position.findFirst({ where: { title: 'B45 blocked' } })), 'B4.5: on a path that is not coded a new position is refused with the reason; nothing is saved');
  await enableTestCoding(db);
  const newPage = await get('/positions/new', hr);
  check(newPage.includes('data-unit-level="1"') && !newPage.includes('name="unit1Name"'), 'B2: the form offers unit selects, no free-text structure fields');
  const adminNew = await get('/positions/new', admin);
  const level1Ids = (await db.orgUnit.findMany({ where: { companyId: 1, level: 1, active: true, deletedAt: null }, select: { id: true } })).map((u) => u.id);
  check(level1Ids.length > 1 && level1Ids.every((id) => new RegExp(`<option[^>]*value="${id}"`).test(adminNew)), 'B2: a new position offers every active level 1 unit of the company (company-wide user)');
  const editPageHtml = await get(`/positions/${evaluated.id}`, hr);
  check(!editPageHtml.includes('Foreign unit'), 'B2: units of another company are not offered');
  // new position on a chain
  const previewHtml = await get('/positions/new', hr);
  // the preview per unit goes to the page once; the browser shows the one of the chosen structure
  check(/code\\?":\\?"\d{13}\\?"/.test(previewHtml) && previewHtml.includes('Choose the structure to see the code it would get') && !previewHtml.includes('data-pcode-unavailable'), 'B4.5: with a mapped structure the form gets the code preview of every unit (not reserved)');
  await submit('/positions/new', 'name="headcount"', { title: 'B2 new', headcount: '1', unit1Id: String(l1a.id), unit2Id: String(l2a.id), pcode: 'TYPED-BY-HAND' }, { cookie: hr });
  const auto = await db.position.findFirst({ where: { title: 'B2 new' }, orderBy: { id: 'desc' } });
  const ledger = auto ? await db.positionCodeLedger.findFirst({ where: { positionId: auto.id } }) : null;
  check(!!auto && /^\d{13}$/.test(auto.pcode) && ledger?.code === auto.pcode && ledger.source === 'FORM', `B4.5: the server issues the PCODE of a new position (${auto?.pcode}); a typed code is ignored`);
  if (auto) {
    const renamed = await submit(`/positions/${auto.id}`, 'name="headcount"', { title: 'B2 new (renamed)', headcount: '4', pcode: 'CHANGED-BY-HAND' }, { cookie: hr });
    const after = await db.position.findUniqueOrThrow({ where: { id: auto.id } });
    check(renamed.res.status < 500 && after.title === 'B2 new (renamed)' && after.headcount === 4 && after.pcode === auto.pcode && after.id === auto.id, 'B4.5: a new title and headcount keep the automatic code and the id');
    const moveTry = await submit(`/positions/${auto.id}`, 'name="headcount"', { unit1Id: String(l1b.id), unit2Id: '' }, { cookie: hr });
    check(strip(moveTry.body).includes('Moving it to another unit') && (await db.position.findUniqueOrThrow({ where: { id: auto.id } })).unit1Id === l1a.id, 'B4.5: a position with an automatic code is not moved (a new code with history is not available yet)');
  }
  // the chain rules below are checked on an older position whose code was typed by hand (its chain may change)
  const created = await db.position.create({ data: { companyId: 1, pcode: 'B2-NEW', title: 'B2 new (typed code)', headcount: 1, unit1Id: l1a.id, unit2Id: l2a.id, orgUnitId: l2a.id } });
  check(!!auto && auto.unit1Id === l1a.id && auto.unit2Id === l2a.id && auto.unit3Id === null && auto.orgUnitId === l2a.id && (await unitCount()) === n0, 'B2: a new position gets the chosen chain; home unit = deepest unit; no unit created');
  if (created) {
    const editHtml = await get(`/positions/${created.id}`, hr);
    check(new RegExp(`<option[^>]*value="${l1a.id}"[^>]*selected`).test(editHtml) && new RegExp(`<option[^>]*value="${l2a.id}"[^>]*selected`).test(editHtml), 'B2: an existing position loads its chain into the form');
    const hasOption = (html: string, id: number) => new RegExp(`<option[^>]*value="${id}"`).test(html);
    // a Structure Manager is offered only the units of their scope (plus the position's own chain)
    const { resolveScope } = await import('@/server/scope');
    const smScope = (await resolveScope(sm.id, 'STRUCTURE'))!;
    const smHtml = await get(`/positions/${pa.id}`, smCookie);
    // only the structure selects (the page has other lists too, e.g. job family and category)
    const unitSelects = [...smHtml.matchAll(/<select[^>]*data-unit-level="\d"[\s\S]*?<\/select>/g)].map((m) => m[0]).join('');
    const offered = [...unitSelects.matchAll(/<option[^>]*value="(\d+)"/g)].map((m) => Number(m[1]));
    const ownChain = [pa.unit1Id, pa.unit2Id, pa.unit3Id];
    check(offered.length > 0 && offered.every((id) => smScope.unitIds.has(id) || ownChain.includes(id)) && !hasOption(smHtml, twinB.id), 'B2: a Structure Manager is offered only units within their scope (and the position\'s own chain)');
    // the company-wide view (Administrator): level 2 follows level 1; twins of the same name are told apart by code
    const adminHtml = await get(`/positions/${created.id}`, admin);
    check(hasOption(adminHtml, twinA.id) && !hasOption(adminHtml, twinB.id) && adminHtml.includes(`B2 twin · ${twinA.type} · OU${String(twinA.id).padStart(4, '0')}`), 'B2: level 2 offers only the units below the chosen level 1; same-named units are told apart by code');
    // the parent changes: the server stores the new chain (the browser clears the old level 2)
    await submit(`/positions/${created.id}`, 'name="pcode"', { unit1Id: String(l1b.id), unit2Id: String(l2b.id) }, { cookie: hr });
    const moved = await db.position.findUniqueOrThrow({ where: { id: created.id } });
    check(moved.unit1Id === l1b.id && moved.unit2Id === l2b.id && moved.orgUnitId === l2b.id, 'B2: changing the upper unit stores the new consistent chain');
    // wrong chain, fake ids, another company
    for (const [fields, what] of <[Record<string, string>, string][]>[
      [{ unit1Id: String(l1a.id), unit2Id: String(l2b.id) }, 'a level 2 unit of another parent'],
      [{ unit1Id: '999999' }, 'an unknown id'], [{ unit1Id: 'abc' }, 'a non-numeric id'],
      [{ unit1Id: String(l2a.id) }, 'a level 2 unit in the level 1 slot'], [{ unit1Id: String(foreign.id) }, "another company's unit"], [{ unit1Id: '' }, 'no structure'],
    ]) {
      const r = await submit(`/positions/${created.id}`, 'name="pcode"', fields, { cookie: hr });
      const still = await db.position.findUniqueOrThrow({ where: { id: created.id } });
      check(/not found|chain|another company|Choose the structure/i.test(r.body) && still.unit1Id === l1b.id && still.unit2Id === l2b.id, `B2: ${what} is refused on the server; nothing changes`);
    }
    // inactive units: not for a new assignment, kept on a position already on it
    await db.orgUnit.update({ where: { id: l2b.id }, data: { active: false } });
    const keep = await submit(`/positions/${created.id}`, 'name="pcode"', { title: 'B2 new (kept on inactive unit)' }, { cookie: hr });
    const kept = await db.position.findUniqueOrThrow({ where: { id: created.id } });
    check(!keep.body.includes('Organisational unit is inactive') && kept.title === 'B2 new (kept on inactive unit)' && kept.unit2Id === l2b.id, 'B2: a position on an inactive unit is edited normally and keeps it');
    const autoLike = await submit(`/positions/${created.id}`, 'name="pcode"', { pcode: '0001010000999' }, { cookie: hr });
    check(strip(autoLike.body).includes('issued only by the system') && (await db.position.findUniqueOrThrow({ where: { id: created.id } })).pcode === 'B2-NEW', 'B4.5: a typed code may not take the automatic form (13 digits)');
    const inactiveHtml = await get(`/positions/${created.id}`, hr);
    check(new RegExp(`<option[^>]*value="${l2b.id}"[^>]*selected[^>]*>[^<]*inactive`).test(inactiveHtml), 'B2: the inactive unit is shown as the current, inactive choice');
    await submit('/positions/new', 'name="headcount"', { title: 'B2 inactive', headcount: '1', unit1Id: String(l1b.id), unit2Id: String(l2b.id) }, { cookie: hr });
    check(!(await db.position.findFirst({ where: { title: 'B2 inactive' } })), 'B2: an inactive unit cannot be chosen for a new position');
    await db.orgUnit.update({ where: { id: l2b.id }, data: { active: true } });
  }
  check((await unitCount()) === n0, 'B2: no refused or accepted request created a unit');
  check((await results()) === b2Before, 'B2: grading results unchanged');

  // --- B3.1: the structure page refuses moves that would leave positions behind ------------------
  {
    const b31Before = await results();
    const div = await db.orgUnit.findFirstOrThrow({ where: { level: 2, homePositions: { some: {} } }, orderBy: { id: 'asc' } });
    const target = await db.orgUnit.findFirstOrThrow({ where: { level: 1, id: { not: div.parentId! } }, orderBy: { id: 'asc' } });
    const auditBefore = await db.auditLog.count();
    const refused = await submit('/structures', [`name="id" value="${div.id}"`, 'name="level"'], { parentId: String(target.id) }, { cookie: admin });
    const still = await db.orgUnit.findUniqueOrThrow({ where: { id: div.id } });
    check(refused.body.includes('position(s) belong to this unit or its sub-units') && still.parentId === div.parentId && still.level === div.level && (await db.auditLog.count()) === auditBefore,
      'B3.1: moving a unit with positions is refused on the server with the reason; nothing is written');
    const { syncUnitCore } = await import('@/core/units');
    const a = await db.orgUnit.create({ data: { name: 'B31 page A', type: 'Departament', level: 1 } }); await syncUnitCore(db, a.id);
    const b = await db.orgUnit.create({ data: { name: 'B31 page B', type: 'Departament', level: 1 } }); await syncUnitCore(db, b.id);
    const c = await db.orgUnit.create({ data: { name: 'B31 page C', type: 'Şöbə', level: 2, parentId: a.id } }); await syncUnitCore(db, c.id);
    await submit('/structures', [`name="id" value="${c.id}"`, 'name="level"'], { parentId: String(b.id) }, { cookie: admin });
    const moved = await db.orgUnit.findUniqueOrThrow({ where: { id: c.id } });
    const logged = await db.auditLog.findFirst({ where: { entity: 'Organisational unit', entityId: String(c.id), field: 'parentId' } });
    check(moved.parentId === b.id && logged?.oldValue === String(a.id) && logged?.newValue === String(b.id), 'B3.1: a unit without dependants moves; the audit entry carries the unit id');
    // B (level 1) below its own sub-unit C — the parent select offers C, the server refuses it
    const circular = await submit('/structures', [`name="id" value="${b.id}"`, 'name="level"'], { level: '3', parentId: String(c.id) }, { cookie: admin });
    check(circular.body.includes('placed below itself') && (await db.orgUnit.findUniqueOrThrow({ where: { id: b.id } })).level === 1, 'B3.1: a circular placement is refused');
    check((await results()) === b31Before, 'B3.1: grading results unchanged');
  }

  // --- B4.1: forms choose job family, category and unit type; nothing is created there -----------
  {
    const b41Before = await results();
    const otherCo = await db.company.findFirstOrThrow({ where: { code: 'B2OTHER' } });
    const foreignFam = await db.jobFamily.create({ data: { companyId: otherCo.id, code: 'JF9001', gradingKey: 'B41 foreign family', nameAz: 'B41 foreign family' } });
    const masters = async () => [await db.jobFamily.count(), await db.jobCategory.count(), await db.organisationalUnitType.count()].join('/');
    const m0 = await masters();
    const newPage = await get('/positions/new', admin);
    check(newPage.includes('data-ref-select="jobFamilyId"') && newPage.includes('data-ref-select="jobCategoryId"') && !newPage.includes('list="families"') && !newPage.includes('B41 foreign family'), 'B4.1: the position form offers job family and category as lists of the company');
    const l1 = await db.orgUnit.findFirstOrThrow({ where: { level: 1, active: true }, orderBy: { id: 'asc' } });
    const fam = await db.jobFamily.findFirstOrThrow({ where: { companyId: 1, active: true }, orderBy: { id: 'asc' } });
    const cat = await db.jobCategory.findFirstOrThrow({ where: { companyId: 1, active: true }, orderBy: { id: 'asc' } });
    await submit('/positions/new', 'name="headcount"', { title: 'B4.1 new', headcount: '1', unit1Id: String(l1.id), jobFamilyId: String(fam.id), jobCategoryId: String(cat.id) }, { cookie: hr });
    const p = await db.position.findFirst({ where: { title: 'B4.1 new' }, orderBy: { id: 'desc' } });
    check(!!p && p.jobFamilyId === fam.id && p.jobFamily === fam.nameAz && p.jobCategoryId === cat.id && p.positionCategory === cat.nameAz, 'B4.1: a chosen family and category are stored with their reference and their key text');
    if (p) {
      // the family is deactivated: the position keeps it while another field changes; a new position cannot take it
      await db.jobFamily.update({ where: { id: fam.id }, data: { active: false } });
      const editHtml = await get(`/positions/${p.id}`, hr);
      check(new RegExp(`<option[^>]*value="${fam.id}"[^>]*selected[^>]*>[^<]*inactive`).test(editHtml), 'B4.1: an inactive family is shown as the current, inactive choice');
      await submit(`/positions/${p.id}`, 'name="headcount"', { title: 'B4.1 new (renamed)' }, { cookie: hr });
      const kept = await db.position.findUniqueOrThrow({ where: { id: p.id } });
      check(kept.title === 'B4.1 new (renamed)' && kept.jobFamilyId === fam.id && kept.jobFamily === fam.nameAz, 'B4.1: editing another field keeps the inactive family');
      const inactiveNew = await submit('/positions/new', 'name="headcount"', { title: 'B41 inactive family', headcount: '1', unit1Id: String(l1.id), jobFamilyId: String(fam.id) }, { cookie: hr });
      check(inactiveNew.body.includes('The job family is inactive') && !(await db.position.findFirst({ where: { title: 'B41 inactive family' } })), 'B4.1: an inactive family cannot be given to a new position');
      await db.jobFamily.update({ where: { id: fam.id }, data: { active: true } });
      for (const [value, what] of [['abc', 'a non-numeric id'], ['999999', 'an unknown id'], [String(foreignFam.id), "another company's entry"]]) {
        const r = await submit(`/positions/${p.id}`, 'name="headcount"', { jobFamilyId: value }, { cookie: hr });
        const still = await db.position.findUniqueOrThrow({ where: { id: p.id } });
        check(/Job family not found|belongs to another company/.test(r.body) && still.jobFamilyId === fam.id, `B4.1: ${what} is refused on the server; nothing changes`);
      }
    }
    // the structure form: the unit type is chosen
    const structures = await get('/structures', admin);
    check(structures.includes('data-unit-type') && !structures.includes('list="unit-types"'), 'B4.1: the structure form offers the unit type as a list');
    const division = await db.organisationalUnitType.findFirstOrThrow({ where: { code: 'Şöbə' } });
    await submit('/structures', 'name="level"', { name: 'B41 unit', unitTypeId: String(division.id), level: '1', parentId: '' }, { cookie: admin });
    const u = await db.orgUnit.findFirst({ where: { name: 'B41 unit' } });
    check(!!u && u.type === 'Şöbə' && u.unitTypeId === division.id, 'B4.1: a chosen unit type is stored as its code and reference');
    const fakeType = await submit('/structures', 'name="level"', { name: 'B41 unit 2', unitTypeId: '999999', level: '1', parentId: '' }, { cookie: admin });
    check(fakeType.body.includes('unit type not found') && !(await db.orgUnit.findFirst({ where: { name: 'B41 unit 2' } })), 'B4.1: an unknown unit type is refused; no unit and no type is created');
    check((await masters()) === m0, 'B4.1: forms created no job family, category or unit type');
    // the Lookups page: an administrator adds an entry; HR cannot (replayed form)
    await submit('/admin/lookups?tab=job-families', 'name="nameAz"', { nameAz: 'B41 page family', nameEn: 'B41 page family EN' }, { cookie: admin });
    const added = await db.jobFamily.findFirst({ where: { nameAz: 'B41 page family' } });
    check(!!added && /^JF\d{4}$/.test(added.code) && (await db.auditLog.count({ where: { entity: 'Job family', entityId: String(added.id), action: 'CREATE' } })) === 1, 'B4.1: an administrator adds a job family on the Lookups page (code assigned, audited)');
    const hrAdd = await submit('/admin/lookups?tab=job-families', 'name="nameAz"', { nameAz: 'B41 HR family' }, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission/i.test(hrAdd.body) && !(await db.jobFamily.findFirst({ where: { nameAz: 'B41 HR family' } })), 'B4.1: HR cannot add an entry by replaying the form');
    check((await results()) === b41Before, 'B4.1: grading results unchanged');
  }

  // --- B4.2: display names renamed on the Lookups page; the grading key stays ---------------------
  {
    const b42Before = await results();
    const fam = await db.jobFamily.findFirstOrThrow({ where: { companyId: 1, active: true, positions: { some: { assessments: { some: {} } } } }, orderBy: { id: 'asc' } });
    const holder = await db.position.findFirstOrThrow({ where: { jobFamilyId: fam.id, assessments: { some: {} } } });
    const page = '/admin/lookups?tab=job-families';
    await submit(page, [`name="id" value="${fam.id}"`, 'name="nameAz"'], { nameAz: 'B42 renamed family', nameEn: 'B42 renamed family EN' }, { cookie: admin });
    const renamed = await db.jobFamily.findUniqueOrThrow({ where: { id: fam.id } });
    const still = await db.position.findUniqueOrThrow({ where: { id: holder.id } });
    check(renamed.nameAz === 'B42 renamed family' && renamed.nameEn === 'B42 renamed family EN' && renamed.gradingKey === fam.gradingKey && still.jobFamily === fam.gradingKey, 'B4.2: an administrator renames a job family (AZ/EN); the grading key and the position’s scored text stay');
    check((await db.auditLog.count({ where: { entity: 'Job family', entityId: String(fam.id), field: { in: ['nameAz', 'nameEn'] } } })) === 2, 'B4.2: the rename is audited');
    check((await results()) === b42Before, 'B4.2: renaming recalculates nothing and changes no result');
    const form = await get(`/positions/${holder.id}`, admin);
    const list = await get(`/positions?q=${encodeURIComponent(holder.pcode)}`, admin);
    check(new RegExp(`<option[^>]*value="${fam.id}"[^>]*selected[^>]*>B42 renamed family`).test(form) && list.includes('B42 renamed family'), 'B4.2: the form and the list show the new display name');
    const hrRename = await submit(page, [`name="id" value="${fam.id}"`, 'name="nameAz"'], { nameAz: 'B42 HR rename' }, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission/i.test(hrRename.body) && (await db.jobFamily.findUniqueOrThrow({ where: { id: fam.id } })).nameAz === 'B42 renamed family', 'B4.2: HR cannot rename by replaying the form');
  }

  // --- B4.1 (rest): order, descriptions, deletion; core:lookups on page, menu, actions, import, export ---
  {
    const before = await results();
    const { CORE_LOOKUPS } = await import('@/platform/permissions');
    const page = '/admin/lookups?tab=job-families';
    check((await status('/admin/lookups', hr)) !== 200 && (await status('/admin/lookups', admin)) === 200, 'B4.1: the Lookups page opens for the administrator, not for HR by URL');
    check((await get('/', admin)).includes('href="/admin/lookups"') && !(await get('/', hr)).includes('href="/admin/lookups"'), 'B4.1: the menu shows Lookups where the page opens');
    const fams = await db.jobFamily.findMany({ where: { companyId: 1 }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
    await submit(page, [`name="id" value="${fams[0].id}"`, 'value="down"'], {}, { cookie: admin });
    const moved = await db.jobFamily.findMany({ where: { companyId: 1 }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
    check(moved[0].id === fams[1].id && moved[1].id === fams[0].id && moved[1].gradingKey === fams[0].gradingKey, 'B4.1: an administrator moves an entry; the order changes, the key does not');
    const form = await get('/positions/new', admin);
    check(form.indexOf(`value="${fams[1].id}"`) < form.indexOf(`value="${fams[0].id}"`), 'B4.1: the position form lists the families in the new order');
    await submit(page, [`name="id" value="${fams[0].id}"`, 'name="nameAz"'], { descriptionAz: 'B41 təsvir', descriptionEn: 'B41 description' }, { cookie: admin });
    check((await db.jobFamily.findUniqueOrThrow({ where: { id: fams[0].id } })).descriptionEn === 'B41 description', 'B4.1: descriptions are saved from the edit dialog');
    const used = fams.find((f) => f.id !== fams[0].id)!;
    const refused = await submit(page, [`name="id" value="${used.id}"`, 'This cannot be undone.'], {}, { cookie: admin });
    check(/in use, so it cannot be deleted/.test(refused.body) && !!(await db.jobFamily.findUnique({ where: { id: used.id } })), 'B4.1: deleting a used entry is refused with the reason');
    await submit(page, ['name="nameAz"', 'name="gradingKey"'], { nameAz: 'B41 delete me' }, { cookie: admin });
    const unused = await db.jobFamily.findFirstOrThrow({ where: { nameAz: 'B41 delete me' } });
    const hrDelete = await submit(page, [`name="id" value="${unused.id}"`, 'This cannot be undone.'], {}, { cookie: hr, htmlCookie: admin });
    const hrMove = await submit(page, [`name="id" value="${unused.id}"`, 'value="up"'], {}, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission/i.test(hrDelete.body) && /not allowed|permission/i.test(hrMove.body) && !!(await db.jobFamily.findUnique({ where: { id: unused.id } })), 'B4.1: HR cannot delete or reorder by replaying the forms');
    await submit(page, [`name="id" value="${unused.id}"`, 'This cannot be undone.'], {}, { cookie: admin });
    check(!(await db.jobFamily.findUnique({ where: { id: unused.id } })), 'B4.1: an unused entry is deleted');
    // the resource governs import and export: an explicit deny closes them, other imports stay open
    const file = async (rows: (string | number)[][]) => { const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Import'); rows.forEach((r) => ws.addRow(r)); return new File([new Uint8Array(await wb.xlsx.writeBuffer())], 'b41.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }); };
    const exportStatus = async (cookie: string) => (await fetch(`${BASE}/api/core/export?kind=lookups`, { headers: { cookie } })).status;
    check((await exportStatus(viewer)) === 200, 'B4.1: a Viewer exports the lookups as before (inherited from Core HR)');
    await setGrants('ROLE', 'VIEWER', CORE_LOOKUPS, { EXPORT: 'deny' });
    await setGrants('ROLE', 'HR', CORE_LOOKUPS, { VIEW: 'deny' });
    const deniedImport = await submit('/import', 'name="file"', { type: 'jobFamilies', mode: 'SKIP', file: await file([['Name (AZ)'], ['B41 imported']]) }, { cookie: hr });
    const employeesImport = await submit('/import', 'name="file"', { type: 'employees', mode: 'SKIP', file: await file([['Employee number', 'Last name', 'First name'], ['B41-1', 'A', 'B']]) }, { cookie: hr });
    check(/permission/i.test(deniedImport.body) && !/permission/i.test(employeesImport.body) && (await exportStatus(viewer)) === 403, 'B4.1: a deny on core:lookups closes the lookup import and export; the employee import is not affected');
    await setGrants('ROLE', 'VIEWER', CORE_LOOKUPS, { EXPORT: 'inherit' });
    await setGrants('ROLE', 'HR', CORE_LOOKUPS, { VIEW: 'inherit' });
    check((await results()) === before, 'B4.1: grading results unchanged');
  }

  // --- B4.4: structure coding screen — a draft changes nothing active; a ready branch is applied ------
  {
    const before = await results();
    const tree = async () => JSON.stringify(await db.orgUnit.findMany({ orderBy: { id: 'asc' }, select: { id: true, parentId: true, level: true, type: true, active: true, segmentId: true, segmentCode: true } }));
    const page = '/structures/coding';
    check((await status(page, hr)) !== 200 && (await status(page, viewer)) !== 200 && (await status(page, admin)) === 200, 'B4.4: the coding screen opens for the administrator only');
    check((await get('/structures', admin)).includes('href="/structures/coding"') && !(await get('/structures', hr)).includes('href="/structures/coding"'), 'B4.4: the structure page links the coding screen for the administrator only');
    if (!(await db.codeScheme.findUnique({ where: { companyId: 1 } }))) {
      const hrPrepare = await submit(page, 'Prepare the approved scheme', {}, { cookie: hr, htmlCookie: admin });
      check(/not allowed|permission/i.test(hrPrepare.body) && (await db.codeScheme.count()) === 0, 'B4.4: HR cannot prepare the scheme by replaying the form');
      await submit(page, 'Prepare the approved scheme', {}, { cookie: admin });
    }
    check(!!(await db.codeScheme.findUnique({ where: { companyId: 1 } })), 'B4.4: the administrator prepares the approved scheme on the screen');
    // a new top unit, created on the Structure page, is not coded
    const deptType = await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, code: 'Departament' } });
    await submit('/structures', 'name="level"', { name: 'B44 HTTP branch', unitTypeId: String(deptType.id), level: '1', parentId: '' }, { cookie: admin });
    const unit = await db.orgUnit.findFirstOrThrow({ where: { name: 'B44 HTTP branch' } });
    await submit(page, 'Start a draft', {}, { cookie: admin });
    const draft = await db.structureMapDraft.findFirstOrThrow({ where: { companyId: 1, status: 'OPEN' } });
    const html = strip(await get(page, admin));
    check(html.includes(`data-draft="${draft.id}"`) && html.includes('data-branches') && html.includes('data-closed') && html.includes('not reserved') && html.includes('data-pcode-status'), 'B4.4: the draft, its branches, what stays closed and the PCODE state are shown; codes are a preview, not reserved');
    const tree0 = await tree();
    const dd = await db.codeSegment.findFirstOrThrow({ where: { code: 'DD', scheme: { companyId: 1 } } });
    const hrDecide = await submit(page, [`name="unitId" value="${unit.id}"`, 'name="decision"'], { decision: String(dd.id) }, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission/i.test(hrDecide.body) && (await db.structureMapDraftUnit.count({ where: { orgUnitId: unit.id } })) === 0, 'B4.4: HR cannot record a decision by replaying the form');
    await submit(page, [`name="unitId" value="${unit.id}"`, 'name="decision"'], { decision: String(dd.id) }, { cookie: admin });
    const decision = await db.structureMapDraftUnit.findFirst({ where: { draftId: draft.id, orgUnitId: unit.id } });
    const log = await db.auditLog.findFirst({ where: { entityId: String(draft.id), orgUnitId: unit.id, field: 'decision' }, orderBy: { id: 'desc' } });
    check(decision?.segmentId === dd.id && log?.oldValue === 'UNDECIDED' && log?.newValue === 'LEVEL DD', 'B4.4: the administrator records a decision; it is audited with the unit and old/new value');
    check((await tree()) === tree0 && (await db.curation.count()) === 0 && (await results()) === before, 'B4.4: a decision changes nothing in the active structure, curations or grading results');
    // the branch of the unit is ready: HR may not apply it, an old page may not apply it, the administrator does
    const ready = strip(await get(page, admin));
    check(ready.includes(`data-branch="${unit.id}" data-branch-state="ready"`), 'B4.4: the branch of the decided unit is shown as ready');
    const marker = [`name="unitId" value="${unit.id}"`, 'Apply this branch'];
    const hrApply = await submit(page, marker, {}, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission/i.test(hrApply.body) && (await db.orgUnit.findUniqueOrThrow({ where: { id: unit.id } })).segmentCode === null, 'B4.4: HR cannot apply a branch by replaying the form');
    const oldPage = await submit(page, marker, { version: '2000-01-01T00:00:00.000Z' }, { cookie: admin });
    check(strip(oldPage.body).includes('changed after this page was opened') && (await db.orgUnit.findUniqueOrThrow({ where: { id: unit.id } })).segmentCode === null, 'B4.4: a branch is not applied from a page older than the draft');
    await submit(page, marker, {}, { cookie: admin });
    const coded = await db.orgUnit.findUniqueOrThrow({ where: { id: unit.id } });
    const issued = await db.unitCodeLedger.findFirst({ where: { orgUnitId: unit.id } });
    const applyLog = await db.auditLog.findFirst({ where: { entityId: String(draft.id), field: 'applied branch' }, orderBy: { id: 'desc' } });
    check(coded.segmentId === dd.id && /^(0[1-9]|[1-9][0-9])$/.test(coded.segmentCode ?? '') && issued?.code === coded.segmentCode && !!applyLog?.newValue?.includes(coded.segmentCode!), `B4.4: the administrator applies the branch: DD ${coded.segmentCode}, in the ledger and the audit`);
    check((await results()) === before, 'B4.4: applying a branch changes no grading result');
    // a coded unit keeps its place
    const otherTop = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, level: 1, id: { not: unit.id } }, orderBy: { id: 'asc' } });
    const move = await submit('/structures', [`name="id" value="${unit.id}"`, 'name="level"'], { level: '2', parentId: String(otherTop.id) }, { cookie: admin });
    check(strip(move.body).includes('is coded') && (await db.orgUnit.findUniqueOrThrow({ where: { id: unit.id } })).parentId === null, 'B4.4: a coded unit is not moved (its code and the PCODEs below it would change)');
    if (!(await db.codeScheme.findUniqueOrThrow({ where: { companyId: 1 } })).enabled) {
      const hrEnable = await submit(page, 'Switch on automatic PCODE', {}, { cookie: hr, htmlCookie: admin });
      check(/not allowed|permission/i.test(hrEnable.body) && !(await db.codeScheme.findUniqueOrThrow({ where: { companyId: 1 } })).enabled, 'B4.5: HR cannot switch automatic PCODE on by replaying the form');
    }
    await submit(page, [`name="draftId" value="${draft.id}"`, 'Discard'], {}, { cookie: admin });
    check((await db.structureMapDraft.findUniqueOrThrow({ where: { id: draft.id } })).status === 'DISCARDED', 'B4.4: the administrator discards the draft; the applied branch stays');
  }

  // --- B4.4 curation: heads are persons with a fixed KK; units are given to them for a date range -----
  {
    const page = '/structures/curation';
    check((await status(page, hr)) !== 200 && (await status(page, admin)) === 200, 'B4.4 curation: the Curation page opens for the administrator only');
    check((await get('/structures', admin)).includes('href="/structures/curation"'), 'B4.4 curation: the structure page links the Curation page');
    const person = await db.employee.create({ data: { companyId: 1, employeeNo: 'HTTP-CUR-1', firstName: 'Elmir', lastName: 'Kurator', fullName: 'Kurator Elmir' } });
    const hrHead = await submit(page, 'name="employeeId"', { employeeId: String(person.id) }, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission/i.test(hrHead.body) && (await db.curationHead.count({ where: { employeeId: person.id } })) === 0, 'B4.4 curation: HR cannot add a curation head by replaying the form');
    await submit(page, 'name="employeeId"', { employeeId: String(person.id) }, { cookie: admin });
    const head = await db.curationHead.findFirst({ where: { employeeId: person.id } });
    check(!!head && /^(0[1-9]|[1-9][0-9])$/.test(head.code) && !!(await db.auditLog.findFirst({ where: { entity: 'Curation head', entityId: String(head.id) } })), `B4.4 curation: the administrator adds a person as curation head: KK ${head?.code}, audited`);
    const twice = await submit(page, 'name="employeeId"', { employeeId: String(person.id) }, { cookie: admin });
    check(strip(twice.body).includes('is a curation head already') && (await db.curationHead.count({ where: { employeeId: person.id } })) === 1, 'B4.4 curation: one active head record per person');
    const deptType = await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, code: 'Departament' } });
    await submit('/structures', 'name="level"', { name: 'B44 curated', unitTypeId: String(deptType.id), level: '1', parentId: '' }, { cookie: admin });
    const unit = await db.orgUnit.findFirstOrThrow({ where: { name: 'B44 curated' } });
    const tree0 = JSON.stringify(await db.orgUnit.findMany({ orderBy: { id: 'asc' }, select: { id: true, parentId: true, level: true } }));
    const marker = [`name="orgUnitId" value="${unit.id}"`, 'name="headId"'];
    const hrAssign = await submit(page, marker, { headId: String(head!.id), validFrom: '2026-01-01', reason: 'HR try' }, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission/i.test(hrAssign.body) && (await db.curationAssignment.count({ where: { orgUnitId: unit.id } })) === 0, 'B4.4 curation: HR cannot assign a unit by replaying the form');
    await submit(page, marker, { headId: String(head!.id), validFrom: '2026-01-01', reason: 'HTTP check' }, { cookie: admin });
    const html = await get(page, admin);
    check((await db.curationAssignment.count({ where: { orgUnitId: unit.id, headId: head!.id } })) === 1 && html.includes(`data-effective="${head!.code}:direct"`), 'B4.4 curation: the administrator gives a unit to the head; the screen shows it as direct');
    const overlap = await submit(page, marker, { headId: String(head!.id), validFrom: '2026-06-01', reason: 'overlap' }, { cookie: admin });
    check(html.includes('data-recode-none') || html.includes('data-recode-pending'), 'E: the Curation page shows the PCODE re-coding state');
    check(strip(overlap.body).includes('already has a curation head') && JSON.stringify(await db.orgUnit.findMany({ orderBy: { id: 'asc' }, select: { id: true, parentId: true, level: true } })) === tree0, 'B4.4 curation: an overlapping assignment is refused; the official tree did not change');
  }

  // --- B5/B6: evaluation periods ------------------------------------------------------------------
  {
    const before = await results();
    const page = '/grading/periods';
    check((await status(page, hr)) === 200 && (await status(page, viewer)) !== 200, 'B6: the Evaluation periods page opens for Administrator and HR, not for a Viewer');
    const active = await db.evaluationPeriod.findFirstOrThrow({ where: { status: 'ACTIVE' } });
    check((await get(page, hr)).includes(`data-period="${active.id}" data-period-status="ACTIVE"`), 'B6: the active period is listed');
    const viewerCreate = await submit(page, 'name="startDate"', { name: 'Viewer period' }, { cookie: viewer, htmlCookie: hr });
    check(/not allowed|permission/i.test(viewerCreate.body) && !(await db.evaluationPeriod.findFirst({ where: { name: 'Viewer period' } })), 'B6: a Viewer cannot create a period by replaying the form');
    await submit(page, 'name="startDate"', { name: 'HTTP 2027', startDate: '2027-01-01', endDate: '2027-12-31' }, { cookie: hr });
    const draft = await db.evaluationPeriod.findFirst({ where: { name: 'HTTP 2027' } });
    check(draft?.status === 'DRAFT' && draft.startDate?.toISOString().slice(0, 10) === '2027-01-01', 'B6: HR creates a draft period with its name and dates');
    const html = strip(await get(page, hr));
    check(html.includes(`data-period="${draft!.id}" data-period-status="DRAFT"`) && html.includes('Close the active period first') && ![...html.matchAll(/<form[\s\S]*?<\/form>/g)].some((m) => m[0].includes(`name="id" value="${draft!.id}"`) && m[0].includes('>Activate<')), 'B6: a draft cannot be activated while another period is active (no button, the reason is shown)');
    await submit(page, [`name="id" value="${draft!.id}"`, 'Remove this draft period?'], {}, { cookie: hr });
    check(!(await db.evaluationPeriod.findUnique({ where: { id: draft!.id } })) && (await db.evaluationPeriod.count({ where: { status: 'ACTIVE' } })) === 1, 'B6: HR removes the empty draft period; one period stays active');
    check((await results()) === before, 'B6: grading results unchanged');
  }

  // --- lookups ---------------------------------------------------------------------------------
  await submit('/admin/lookups', ['name="code"', 'name="parentTypeId"'], { code: 'http_shift', nameAz: 'Növbə', nameEn: 'Shift' }, { cookie: admin });
  const list = await db.lookupType.findFirst({ where: { code: 'HTTP_SHIFT' } });
  check(!!list, 'the Administrator creates a lookup list');
  const hrTry = await submit('/admin/lookups', ['name="code"', 'name="parentTypeId"'], { code: 'hr_list', nameAz: 'x', nameEn: 'x' }, { cookie: hr, htmlCookie: admin });
  check(strip(hrTry.body).includes('not allowed') && !(await db.lookupType.findFirst({ where: { code: 'HR_LIST' } })), 'HR posting the lookup form directly is refused');
  await submit(`/admin/lookups?list=${list!.id}`, ['name="labelAz"', 'name="typeId"'], { code: 'night', labelAz: 'Gecə', labelEn: 'Night', active: 'on' }, { cookie: admin });
  check((await db.lookupValue.count({ where: { typeId: list!.id, code: 'NIGHT' } })) === 1, 'the Administrator adds a value with AZ/EN labels');

  // --- F: structure dialog — the positions of a unit, loaded on demand, with the server's own checks ---
  {
    const before = await results();
    const api = (q: string, cookie: string) => fetch(`${BASE}/api/core/unit-positions?${q}`, { headers: { cookie } });
    const unit = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, level: 1, children: { some: { homePositions: { some: {} } } } }, orderBy: { id: 'asc' } });
    const page = await get('/structures', hr);
    const sv = await db.structureVersion.findFirstOrThrow({ where: { companyId: 1, status: 'ACTIVE' } });
    check(page.includes(`data-structure-version="${sv.id}"`) && page.includes(sv.name) && page.includes('in force from: unknown') && (await db.unitVersion.count()) === 0 && (await db.positionVersion.count()) === 0, `structure versions (A): the structure page names the active version "${sv.name}" (start unknown); no version rows — the live tables are the active structure`);
    check(page.includes(`data-unit-dialog="${unit.id}"`) && !page.includes('data-unit-positions'), 'F: structure dialog — unit names open the dialog; no position list is loaded with the page');
    const direct = await (await api(`unit=${unit.id}`, hr)).json();
    const all = await (await api(`unit=${unit.id}&children=1`, hr)).json();
    const directCount = await db.position.count({ where: { orgUnitId: unit.id, deletedAt: null } });
    check(direct.total === directCount && all.total > direct.total && direct.unit.path.length >= 1, `F: structure dialog — direct positions (${direct.total}) and with sub-units (${all.total})`);
    check(all.items.every((i: { unit: string }) => i.unit) && 'grade' in all.items[0] && all.can.edit === true, 'F: structure dialog — each row names its unit; HR sees the grade and may edit');
    const searched = await (await api(`unit=${unit.id}&children=1&q=${encodeURIComponent(all.items[0].pcode)}`, hr)).json();
    check(searched.items.some((i: { id: number }) => i.id === all.items[0].id) && searched.total <= all.total, 'F: structure dialog — server-side search');
    check((await api(`unit=${unit.id}`, '')).status === 403, 'F: structure dialog — no session, no data');
    const foreignUnit = await db.orgUnit.findFirst({ where: { companyId: { not: 1 } } });
    if (foreignUnit) check((await api(`unit=${foreignUnit.id}`, hr)).status === 404, 'F: structure dialog — a unit of another company is not found');
    const { GRADING_PERIODS: _gp, moduleRes } = await import('@/platform/permissions');
    void _gp;
    const viewGrant = await db.permissionGrant.findFirst({ where: { subjectType: 'ROLE', subjectKey: 'VIEWER', resource: moduleRes('grading'), action: 'VIEW' } });
    await setGrants('ROLE', 'VIEWER', moduleRes('grading'), { VIEW: 'deny' });
    const viewerData = await (await api(`unit=${unit.id}&children=1`, viewer)).json();
    check(viewerData.items?.length > 0 && !('grade' in viewerData.items[0]) && viewerData.can.edit === false && viewerData.can.delete === false, 'F: structure dialog — without the grading right no grade; a Viewer gets no edit or delete');
    await setGrants('ROLE', 'VIEWER', moduleRes('grading'), { VIEW: viewGrant ? (viewGrant.allow ? 'allow' : 'deny') : 'inherit' });
    check((await results()) === before, 'F: structure dialog — grading results unchanged');
  }

  // --- period navigation (2026-10-28): daily screens = the active period; past periods in the archive ----
  // The real flow on the isolated copy: close the active period on the screen, read it in the archive,
  // archive it, an administrator takes it back to closed, a new period is activated.
  {
    const page = '/grading/periods';
    const where = async (path: string, cookie: string) => { const r = await fetch(BASE + path, { headers: { cookie }, redirect: 'manual' }); return { status: r.status, location: r.headers.get('location') ?? '' }; };
    const rowsOf = (html: string) => [...html.matchAll(/data-result="(\d+)"/g)].map((m) => Number(m[1]));
    // the result lists are shown 50 per page: every page of the list (the pager says how many)
    const allRows = async (path: string, cookie: string) => {
      const html = strip(await get(path, cookie));
      const rows = rowsOf(html);
      for (let p = 2, n = Number(/data-pages="(\d+)"/.exec(html)?.[1] ?? 1); p <= n; p++) rows.push(...rowsOf(strip(await get(`${path}${path.includes('?') ? '&' : '?'}page=${p}`, cookie))));
      return { html, rows };
    };
    const sheetRows = async (path: string, cookie: string) => {
      const r = await fetch(BASE + path, { headers: { cookie } });
      if (r.status !== 200) return { status: r.status, pcodes: [] as string[] };
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await r.arrayBuffer());
      return { status: r.status, pcodes: wb.worksheets[0].getColumn(1).values.slice(2).map(String) };
    };
    const snapHash = async (periodId: number) => (await db.periodSnapshotRow.findMany({ where: { snapshot: { periodId, current: true } }, orderBy: { id: 'asc' } })).map((r) => `${r.assessmentId}|${r.pcode}|${r.totalScore}|${r.grade}|${r.salaryMid}|${r.context}`).join('\n');

    // the menu: added once by the platform defaults, in the agreed order, also when they run again
    const { ensurePlatformDefaults } = await import('@/platform/defaults');
    await ensurePlatformDefaults();
    await ensurePlatformDefaults();
    const routes = ['/evaluation', '/grading', '/grading/periods', '/grading/archive', '/grading/compare'];
    const counts = await Promise.all(routes.map((r) => db.menuItem.count({ where: { route: r } })));
    check(counts.every((n) => n === 1), `menu: each grading period link exists once after the defaults ran twice (${counts.join(', ')})`);
    const home = await get('/', admin);
    const at = routes.map((r) => home.indexOf(`href="${r}"`));
    check(at.every((i) => i > 0) && at.every((i, k) => k === 0 || i > at[k - 1]), 'menu: Evaluation, Results, Evaluation periods, Period archive, Compare periods — in this order');
    check(home.includes('>Results<') && home.includes('>Period archive<') && home.includes('>Compare periods<'), 'menu: the short titles are shown');
    const viewerMenu = await get('/', viewer);
    check(viewerMenu.includes('href="/grading/archive"') && !viewerMenu.includes('href="/grading/periods"'), 'menu: a Viewer sees the archive but not the period management');

    // 1. the active period is on the daily screens, named in the header
    const active = await db.evaluationPeriod.findFirstOrThrow({ where: { status: 'ACTIVE' } });
    const { html: daily, rows: dailyRows } = await allRows('/grading', hr);
    check(daily.includes('data-period-tag-status="ACTIVE"') && daily.includes(active.name) && dailyRows.length > 0 && !daily.includes('data-period-picker'), `daily Results: the active period "${active.name}" with its ${dailyRows.length} result(s); no other period can be chosen`);
    check(strip(await get('/evaluation', hr)).includes('data-period-tag-status="ACTIVE"'), 'daily Evaluation: the active period is named in the header');
    check((await where(`/grading?period=${active.id}`, hr)).status === 200, 'a link to the active period opens the daily screen');
    const missing = strip(await get('/grading?period=999999', hr));
    check(missing.includes('data-no-active-period="missing"') && rowsOf(missing).length === 0, 'a link to a period that does not exist shows no results — the active period is not shown in its place');
    check((await sheetRows('/api/export?type=grading&period=999999', hr)).status === 404, 'an export of a period that does not exist is refused, not replaced by the active one');
    const smDaily = (await allRows('/grading', smCookie)).rows;
    check(smDaily.length > 0 && smDaily.length < dailyRows.length && smDaily.every((id) => dailyRows.includes(id)), `daily Results: the Structure Manager sees only their units (${smDaily.length} of ${dailyRows.length})`);

    // 2. closing on the screen: the period leaves the daily screens
    const viewerClose = await submit(page, [`name="id" value="${active.id}"`, 'Close the period'], {}, { cookie: viewer, htmlCookie: hr });
    check(/not allowed|permission/i.test(viewerClose.body) && (await db.evaluationPeriod.findUniqueOrThrow({ where: { id: active.id } })).status === 'ACTIVE', 'close — a Viewer cannot close a period by replaying the form');
    await submit(page, [`name="id" value="${active.id}"`, 'Close the period'], {}, { cookie: hr });
    const snap = await db.periodSnapshot.findFirst({ where: { periodId: active.id, current: true } });
    check((await db.evaluationPeriod.findUniqueOrThrow({ where: { id: active.id } })).status === 'CLOSED' && !!snap, 'close — HR closes the active period on the screen; a snapshot is made');
    const frozenHash = await snapHash(active.id);
    for (const path of ['/grading', '/evaluation', '/grade-structure', '/salary-structure', '/budget', '/reports']) {
      const html = strip(await get(path, hr));
      check(html.includes('data-no-active-period="none"') && rowsOf(html).length === 0 && html.includes('href="/grading/archive"') && html.includes('href="/grading/periods"'), `no active period: ${path} shows the empty state (links to the periods and the archive), no earlier results`);
    }
    const dashNone = strip(await get('/', hr));
    check(dashNone.includes('data-dash-grading="none"') && dashNone.includes('data-no-active-period="none"') && dashNone.includes('data-dashboard-core') && /data-dash="positions">\d/.test(dashNone), 'no active period: the dashboard shows the HR overview; only its grading section is empty, with no earlier figures');
    check(!strip(await get('/grading', viewer)).includes('href="/grading/periods"'), 'no active period: a Viewer is not offered the period management');
    check((await sheetRows('/api/export?type=grading', hr)).status === 404, 'no active period: the export without a period has nothing to export');
    const evalForm = strip(await get(`/evaluation/${(await db.assessment.findFirstOrThrow({ where: { periodId: active.id } })).positionId}`, hr));
    check(evalForm.includes('data-no-active-period="none"'), 'no active period: no evaluation form');

    // 3. earlier links go to the archive of that period
    const go = [
      [`/grading?period=${active.id}`, `/grading/archive/${active.id}`], [`/grading?v=${active.modelVersionId}`, `/grading/archive/${active.id}`],
      [`/grade-structure?period=${active.id}`, `/grading/archive/${active.id}?tab=structure`], [`/salary-structure?period=${active.id}`, `/grading/archive/${active.id}?tab=salary`],
      [`/budget?period=${active.id}`, `/grading/archive/${active.id}?tab=budget`], [`/reports?v=${active.modelVersionId}`, `/grading/archive/${active.id}?tab=reports`],
      [`/grading/${dailyRows[0]}`, `/grading/archive/${active.id}/${dailyRows[0]}`],
    ];
    for (const [from, to] of go) {
      const r = await where(from, hr);
      check(r.status >= 300 && r.status < 400 && r.location.endsWith(to), `old link ${from} → ${to} (${r.status} ${r.location.replace(BASE, '')})`);
    }

    // 4. the closed period in the archive: the same results, from the snapshot, nothing to edit
    const listed = strip(await get('/grading/archive', hr));
    const listRow = /data-archive-period="(\d+)" data-archive-status="(\w+)"[\s\S]*?data-archive-count="[^"]*">([\d\s,.]+)</.exec(listed);
    check(!!listRow && Number(listRow[1]) === active.id && listRow[2] === 'CLOSED' && Number(listRow[3].replace(/\D/g, '')) === dailyRows.length, 'archive: the closed period is listed with its status and result count');
    const smCount = /data-archive-count="[^"]*">([\d\s,.]+)</.exec(strip(await get('/grading/archive', smCookie)));
    check(!!smCount && Number(smCount[1].replace(/\D/g, '')) === smDaily.length, 'archive: the Structure Manager’s count is that of their units');
    const { html: arch, rows: archRows } = await allRows(`/grading/archive/${active.id}`, hr);
    check(archRows.length === dailyRows.length && archRows.every((id, i) => id === dailyRows[i]) && arch.includes('data-frozen') && arch.includes('Back to the period archive'), 'archive: the period opens with the same results as on the day it was closed');
    check(!arch.includes('href="/evaluation/') && !arch.includes('>Evaluate<') && !arch.includes('>Edit<'), 'archive: no evaluation or edit action');
    const smArch = (await allRows(`/grading/archive/${active.id}`, smCookie)).rows;
    check(smArch.length === smDaily.length && smArch.every((id) => smDaily.includes(id)), 'archive: the Structure Manager sees only their units');
    const outside = dailyRows.find((id) => !smDaily.includes(id))!;
    check((await status(`/grading/archive/${active.id}/${outside}`, smCookie)) === 404, 'archive: the details of a position outside the scope are not shown');
    const first = await db.periodSnapshotRow.findFirstOrThrow({ where: { snapshotId: snap!.id, assessmentId: dailyRows[0] } });
    const searched = (await allRows(`/grading/archive/${active.id}?q=${encodeURIComponent(first.pcode)}`, hr)).rows;
    check(searched.includes(first.assessmentId) && searched.length < archRows.length, 'archive: search stays in the period');
    const detail = strip(await get(`/grading/archive/${active.id}/${first.assessmentId}`, hr));
    check(detail.includes('data-frozen') && detail.includes(first.pcode) && detail.includes(`href="/grading/archive/${active.id}"`) && !detail.includes('href="/evaluation/'), 'archive: details from the snapshot, with the way back and no evaluation link');
    check((await status(`/grading/archive/999999/${first.assessmentId}`, hr)) === 404, 'archive: the details of an assessment under another period id are not shown');
    for (const tab of ['structure', 'salary', 'budget', 'reports']) check((await status(`/grading/archive/${active.id}?tab=${tab}`, hr)) === 200, `archive: the ${tab} tab of the period opens`);
    const xl = await sheetRows(`/api/export?type=grading&period=${active.id}`, hr);
    const smXl = await sheetRows(`/api/export?type=grading&period=${active.id}`, smCookie);
    check(xl.status === 200 && xl.pcodes.length === archRows.length && smXl.pcodes.length === smArch.length, 'archive: the export is that of the period and of the user’s scope');

    // 5. archived: the same snapshot
    await submit(page, [`name="id" value="${active.id}"`, 'It stays readable and is no longer chosen by itself'], {}, { cookie: hr });
    check((await db.evaluationPeriod.findUniqueOrThrow({ where: { id: active.id } })).status === 'ARCHIVED', 'archive — HR archives the closed period');
    check((await allRows(`/grading/archive/${active.id}`, hr)).rows.join() === archRows.join() && (await snapHash(active.id)) === frozenHash && strip(await get('/grading/archive', hr)).includes('data-archive-status="ARCHIVED"'), 'archive — after archiving the same snapshot is shown');
    check((await where(`/grading?period=${active.id}`, hr)).location.endsWith(`/grading/archive/${active.id}`), 'archive — an old link to the archived period still goes to the archive');
    const hrReopen = await submit(page, [`name="id" value="${active.id}"`, 'name="reason"'], { reason: 'HR try' }, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission/i.test(hrReopen.body) && (await db.evaluationPeriod.findUniqueOrThrow({ where: { id: active.id } })).status === 'ARCHIVED', 'reopen — HR cannot take a period out of the archive (administrator only)');
    await submit(page, [`name="id" value="${active.id}"`, 'name="reason"'], { reason: 'HTTP check' }, { cookie: admin });
    check((await db.evaluationPeriod.findUniqueOrThrow({ where: { id: active.id } })).status === 'CLOSED' && (await snapHash(active.id)) === frozenHash, 'reopen — the administrator takes it back to closed with a reason; the snapshot is unchanged');

    // 6. a new period becomes active: the daily screens show only it
    await submit(page, 'name="startDate"', { name: 'HTTP 2028', startDate: '2028-01-01', endDate: '2028-12-31' }, { cookie: hr });
    const next = await db.evaluationPeriod.findFirstOrThrow({ where: { name: 'HTTP 2028' } });
    await submit(page, [`name="id" value="${next.id}"`, '>Activate<'], {}, { cookie: hr });
    check((await db.evaluationPeriod.findUniqueOrThrow({ where: { id: next.id } })).status === 'ACTIVE', 'new period — HR activates a new period');
    const now = strip(await get('/grading', hr));
    check(now.includes('data-period-tag-status="ACTIVE"') && now.includes('HTTP 2028') && !now.includes(active.name) && rowsOf(now).length === 0, 'new period — the daily Results show the new period only (no results yet), not the closed one');
    check((await allRows(`/grading/archive/${active.id}`, hr)).rows.join() === archRows.join(), 'new period — the closed period is unchanged in the archive');
    check((await where(`/grading/archive/${next.id}`, hr)).location.endsWith('/grading'), 'new period — the active period is not opened in the archive');
    const xlNow = await sheetRows('/api/export?type=grading', hr);
    check(xlNow.status === 200 && xlNow.pcodes.length === 0, 'new period — the daily export holds the new period only');
    check((await status('/grading/compare', viewer)) === 200 && strip(await get(`/grading/compare?p=${active.id}&p=${next.id}`, hr)).includes('data-compare-form'), 'compare — its own page, both periods chosen there, independent of the daily screens');
  }

  // --- structure drafts (docs/11 step B): by hand and from Excel, on the screen; the live structure does not move ---
  {
    const liveStructure = async () => JSON.stringify([
      await db.orgUnit.findMany({ orderBy: { id: 'asc' }, omit: { updatedAt: true } }), await db.position.findMany({ orderBy: { id: 'asc' }, omit: { updatedAt: true } }),
      await db.positionCodeLedger.count(), await db.positionCodeCounter.findMany({ orderBy: { id: 'asc' } }), await db.employeeAssignment.count(), await db.curationAssignment.count(),
    ]);
    const s0 = await liveStructure(), r0 = await results();
    const list = '/structures/versions';
    const planCounts = (html: string) => Object.fromEntries((/data-plan-counts="([^"]+)"/.exec(html)?.[1] ?? '').split(',').filter(Boolean).map((x) => { const [k, n] = x.split(':'); return [k, Number(n)]; })) as Record<string, number>;
    check((await status(list, admin)) === 200 && (await status(list, hr)) !== 200 && (await status(list, viewer)) !== 200, 'structure drafts: the versions page opens for the Administrator only');
    check((await get('/structures', admin)).includes('href="/structures/versions"'), 'structure drafts: reached from the Organisational Structure page');
    const hrTry = await submit(list, 'name="from"', { name: 'HR draft', from: 'ACTIVE' }, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission|denied/i.test(hrTry.body) && !(await db.structureVersion.findFirst({ where: { name: 'HR draft' } })), 'structure drafts: HR cannot create a draft by replaying the form');
    await submit(list, 'name="from"', { name: 'HTTP draft', note: 'made by the check', from: 'ACTIVE' }, { cookie: admin });
    const draft = await db.structureVersion.findFirstOrThrow({ where: { name: 'HTTP draft', status: 'DRAFT' } });
    const base = `${list}/${draft.id}`;
    check((await db.unitVersion.count({ where: { versionId: draft.id } })) === (await db.orgUnit.count({ where: { companyId: 1, deletedAt: null } })), 'structure drafts: the Administrator makes a draft from the active structure on the screen (every unit continues)');
    for (const tab of ['units', 'positions', 'changes', 'import', 'blocks']) check((await status(`${base}?tab=${tab}`, admin)) === 200, `structure drafts: the ${tab} tab opens`);
    check((await status('/api/structure-draft/template', admin)) === 200 && (await status('/api/structure-draft/template', hr)) === 403, 'structure drafts: the import template for the Administrator only');
    // an Excel file: a parent below its child, a new section under a kept unit, a position that reports to another
    const unit = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, level: 1, deletedAt: null }, orderBy: { id: 'asc' } });
    const type = (await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, active: true } })).code;
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Import');
    ws.addRow(['Record type', 'External key', 'Existing ID', 'Action', 'Name', 'Parent unit (external key)', 'Reports to (external key)', 'Organisational unit type', 'Headcount', 'Source row number']);
    ws.addRow(['Position', 'HP-2', '', '', 'HTTP specialist', 'HU-2', 'HP-1', '', '2', '2']);
    ws.addRow(['Unit', 'HU-2', '', '', 'HTTP section', unit.code, '', type, '', '']);
    ws.addRow(['Position', 'HP-1', '', '', 'HTTP head', 'HU-2', '', '', '1', '1']);
    const file = new File([await wb.xlsx.writeBuffer()], 'http-draft.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const hrUpload = await submit(`${base}?tab=import`, 'name="file"', { file }, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission|denied/i.test(hrUpload.body), 'structure drafts: HR cannot upload into a draft by replaying the form');
    await submit(`${base}?tab=import`, 'name="file"', { file }, { cookie: admin });
    const run = await db.importRun.findFirstOrThrow({ where: { type: 'structureDraft' }, orderBy: { id: 'desc' } });
    const preview = await get(`${base}?tab=import&run=${run.id}`, admin);
    const counts = planCounts(preview);
    check(counts.create === 3 && counts.error === 0 && preview.includes('data-untouched='), `structure drafts: the preview shows 3 new rows, no error, and the draft rows not in the file (${JSON.stringify(counts)})`);
    check((await get('/import/history', admin)).includes('http-draft.xlsx') === false && (await status(`/import/${run.id}`, admin)) === 404, 'structure drafts: the draft import is not listed or opened in Data import');
    await submit(`${base}?tab=import&run=${run.id}`, 'name="revision"', {}, { cookie: admin });
    const rows = await db.positionVersion.findMany({ where: { versionId: draft.id, externalRef: { in: ['HP-1', 'HP-2'] } }, orderBy: { rowNo: 'asc' } });
    check(rows.length === 2 && rows[0].externalRef === 'HP-1' && rows[1].reportsToRowId === rows[0].id && rows.every((r) => r.pcode === null && r.codeState === 'PREVIEW'), 'structure drafts: the import adds the rows in the source order, with reports-to, and no code');
    // the same file again changes nothing
    await submit(`${base}?tab=import`, 'name="file"', { file }, { cookie: admin });
    const run2 = await db.importRun.findFirstOrThrow({ where: { type: 'structureDraft' }, orderBy: { id: 'desc' } });
    const again = planCounts(await get(`${base}?tab=import&run=${run2.id}`, admin));
    check(again.create === 0 && again.unchanged === 3, `structure drafts: importing the same file again finds the same rows (${JSON.stringify(again)})`);
    await submit(`${base}?tab=import&run=${run2.id}`, 'name="revision"', {}, { cookie: admin });
    check((await db.positionVersion.count({ where: { versionId: draft.id, externalRef: { in: ['HP-1', 'HP-2'] } } })) === 2, 'structure drafts: no duplicates after the second import');
    check((await liveStructure()) === s0 && (await results()) === r0, 'structure drafts: the live structure, positions, codes, counters, assignments, curation and results did not change');
    await submit(base, 'name="reason"', { reason: 'HTTP check' }, { cookie: admin });
    check((await db.structureVersion.findUniqueOrThrow({ where: { id: draft.id } })).status === 'DISCARDED' && (await status(`${base}/unit/new`, admin)) === 404, 'structure drafts: the Administrator discards the draft; it is read only afterwards');
  }

  // --- structure draft codes (docs/11 step C): issue on the screen, export as text; the live structure does not move ---
  {
    const livePcodes = async () => JSON.stringify([await db.position.findMany({ orderBy: { id: 'asc' }, select: { id: true, pcode: true } }), await db.positionCodeLedger.findMany({ where: { positionId: { not: null } }, orderBy: { id: 'asc' } }), await db.employeeAssignment.count()]);
    const p0 = await livePcodes(), r0 = await results();
    const list = '/structures/versions';
    await submit(list, 'name="from"', { name: 'HTTP codes', from: 'EMPTY' }, { cookie: admin });
    const draft = await db.structureVersion.findFirstOrThrow({ where: { name: 'HTTP codes', status: 'DRAFT' } });
    const base = `${list}/${draft.id}`;
    await submit(base, 'name="effectiveFrom"', { name: 'HTTP codes', effectiveFrom: '2027-01-01' }, { cookie: admin });
    check((await db.structureVersion.findUniqueOrThrow({ where: { id: draft.id } })).effectiveFrom?.toISOString().slice(0, 10) === '2027-01-01', 'draft codes: the effective date is set on the screen');
    const unit = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, level: 1, deletedAt: null, segmentCode: { not: null }, curationAssignments: { none: {} } }, orderBy: { id: 'asc' } });
    const type = await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, active: true } });
    await submit(`${base}/unit/new`, 'name="orgUnitId"', { name: unit.name, unitTypeId: String(type.id), segmentId: String(unit.segmentId), orgUnitId: String(unit.id), curation: 'INHERIT' }, { cookie: admin });
    const row = await db.unitVersion.findFirstOrThrow({ where: { versionId: draft.id, orgUnitId: unit.id } });
    await submit(`${base}/position/new`, 'name="unitRowId"', { title: 'HTTP code position', unitRowId: String(row.id), headcount: '3' }, { cookie: admin });
    const codesPage = await get(`${base}?tab=codes`, admin);
    check(/data-codes-summary="valid:0,open:2,blocks:0"/.test(codesPage) && codesPage.includes('data-code-state="TO_ISSUE"'), 'draft codes: the preview shows what would be issued; nothing is fixed yet');
    const viewerIssue = await submit(`${base}?tab=codes`, 'They are fixed and never issued again', {}, { cookie: viewer, htmlCookie: admin });
    const hrIssue = await submit(`${base}?tab=codes`, 'They are fixed and never issued again', {}, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission|denied/i.test(viewerIssue.body) && /not allowed|permission|denied/i.test(hrIssue.body) && (await db.positionCodeLedger.count({ where: { structureVersionId: draft.id } })) === 0, 'draft codes: HR and a Viewer cannot issue codes by replaying the form');
    await submit(`${base}?tab=codes`, 'They are fixed and never issued again', {}, { cookie: admin });
    const pos = await db.positionVersion.findFirstOrThrow({ where: { versionId: draft.id, title: 'HTTP code position' } });
    check(/^[0-9]{13}$/.test(pos.pcode ?? '') && pos.codeState === 'ISSUED' && (await db.positionCodeLedger.count({ where: { structureVersionId: draft.id, source: 'DRAFT', positionId: null } })) === 1, `draft codes: the Administrator issues a fixed code (${pos.pcode}), tied to the draft row, not to a live position`);
    check(/data-codes-summary="valid:1,open:0,blocks:0"/.test(await get(`${base}?tab=codes`, admin)), 'draft codes: issuing again has nothing to do');
    // the export: text cells, one row per position, the version row id for a new position
    check((await status(`/api/structure-draft/${draft.id}/export`, hr)) === 403 && (await status(`/api/structure-draft/${draft.id}/export`, viewer)) === 403, 'draft codes: the export is for the Administrator with the export right only');
    const res = await fetch(`${BASE}/api/structure-draft/${draft.id}/export`, { headers: { cookie: admin } });
    const xl = new ExcelJS.Workbook();
    await xl.xlsx.load(await res.arrayBuffer());
    const ws = xl.worksheets[0];
    const r2 = ws.getRow(2);
    const pcodeCell = r2.getCell(7);
    check(res.status === 200 && ws.rowCount === 2 && pcodeCell.value === pos.pcode && typeof pcodeCell.value === 'string' && pcodeCell.numFmt === '@' && (pos.pcode ?? '').startsWith('0'),
      `draft codes: the export has one row for the position (not 3 for its headcount), the PCODE as 13-character text with its leading zero (${String(pcodeCell.value)})`);
    check(r2.getCell(4).value === null && Number(r2.getCell(5).value) === pos.id && r2.getCell(1).value === draft.id && String(xl.getWorksheet(3)?.getRow(1).getCell(2).value ?? '').includes('not in force'), 'draft codes: a new position has no stable id (its version row id tells it apart); the file says it is a draft, not in force');
    check(/data-last-export="current"/.test(await get(`${base}?tab=codes`, admin)), 'draft codes: the last export matches the fixed codes');
    // a change of the path puts the code and the export out of date
    await submit(`${base}/unit/${row.id}`, 'name="segmentId"', { name: unit.name, unitTypeId: String(type.id), segmentId: '', curation: 'INHERIT' }, { cookie: admin });
    const after = await get(`${base}?tab=codes`, admin);
    check(after.includes('data-code-state="STALE"') && /data-last-export="stale"/.test(after), 'draft codes: a prefix change marks the code and the last export out of date');
    check((await livePcodes()) === p0 && (await results()) === r0, 'draft codes: live PCODEs, the live code history, assignments and results did not change');
    await submit(base, 'name="reason"', { reason: 'HTTP check' }, { cookie: admin });
    check((await db.positionCodeLedger.count({ where: { structureVersionId: draft.id, retireReason: 'DISCARDED' } })) === 1, 'draft codes: discarding the draft retires its code for good');
  }

  // --- employee transfers (docs/11 step D): template → New PCODE → import → preview → save; no assignment changes ---
  {
    const liveHr = async () => JSON.stringify([await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } }), await db.employee.findMany({ orderBy: { id: 'asc' }, omit: { updatedAt: true } }), await db.position.findMany({ orderBy: { id: 'asc' }, select: { id: true, pcode: true } })]);
    const h0 = await liveHr(), r0 = await results();
    const list = '/structures/versions';
    await submit(list, 'name="from"', { name: 'HTTP transfers', from: 'EMPTY' }, { cookie: admin });
    const draft = await db.structureVersion.findFirstOrThrow({ where: { name: 'HTTP transfers', status: 'DRAFT' } });
    const base = `${list}/${draft.id}`;
    await submit(base, 'name="effectiveFrom"', { name: 'HTTP transfers', effectiveFrom: '2027-01-01' }, { cookie: admin });
    const unit = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, level: 1, deletedAt: null, segmentCode: { not: null }, curationAssignments: { none: {} } }, orderBy: { id: 'asc' } });
    const type = await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, active: true } });
    await submit(`${base}/unit/new`, 'name="orgUnitId"', { name: unit.name, unitTypeId: String(type.id), segmentId: String(unit.segmentId), orgUnitId: String(unit.id), curation: 'INHERIT' }, { cookie: admin });
    const row = await db.unitVersion.findFirstOrThrow({ where: { versionId: draft.id, orgUnitId: unit.id } });
    await submit(`${base}/position/new`, 'name="unitRowId"', { title: 'HTTP transfer target', unitRowId: String(row.id), headcount: '1' }, { cookie: admin });
    await submit(`${base}?tab=codes`, 'They are fixed and never issued again', {}, { cookie: admin });
    const target = await db.positionVersion.findFirstOrThrow({ where: { versionId: draft.id, title: 'HTTP transfer target' } });
    const employee = await db.employee.findFirstOrThrow({ where: { employeeNo: 'HTTP-001' } });
    const current = await db.employeeAssignment.findFirstOrThrow({ where: { employeeId: employee.id, isPrimary: true, status: 'ACTIVE' } });
    // the template: for the Administrator with the export right on employees
    check((await status(`/api/structure-draft/${draft.id}/transfer-template`, hr)) === 403 && (await status(`/api/structure-draft/${draft.id}/transfer-template`, viewer)) === 403, 'transfers: the employee template is for the Administrator only');
    const res = await fetch(`${BASE}/api/structure-draft/${draft.id}/transfer-template`, { headers: { cookie: admin } });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const ws = wb.worksheets[0];
    const line = ws.getColumn(2).values.slice(2).map(String).indexOf('HTTP-001') + 2;
    check(res.status === 200 && line > 1 && ws.getRow(line).getCell(2).numFmt === '@' && Number(ws.getRow(line).getCell(4).value) === current.id && Number(ws.getRow(line).getCell(8).value) === draft.id, 'transfers: the template lists the employee with the current primary assignment and the target version; TabelNo as text');
    // the user writes the New PCODE of the position export next to the employee (the row id is left empty)
    ws.getRow(line).getCell(9).value = target.pcode;
    const file = new File([await wb.xlsx.writeBuffer()], 'transfers.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const hrUpload = await submit(`${base}?tab=transfers`, 'data-transfer-file', { file }, { cookie: hr, htmlCookie: admin });
    check(/not allowed|permission|denied/i.test(hrUpload.body), 'transfers: HR cannot upload a transfer file by replaying the form');
    await submit(`${base}?tab=transfers`, 'data-transfer-file', { file }, { cookie: admin });
    const run = await db.importRun.findFirstOrThrow({ where: { type: 'positionTransfers' }, orderBy: { id: 'desc' } });
    const preview = await get(`${base}?tab=transfers&run=${run.id}`, admin);
    const counts = Object.fromEntries((/data-transfer-counts="([^"]+)"/.exec(preview)?.[1] ?? '').split(',').filter(Boolean).map((x) => { const [k, n] = x.split(':'); return [k, Number(n)]; }));
    check(counts.create === 1 && counts.error === 0 && preview.includes(target.pcode!) && preview.includes('2027-01-01'), `transfers: the preview finds the target from the PCODE alone and shows the day (${JSON.stringify(counts)})`);
    check((await status(`/import/${run.id}`, admin)) === 404, 'transfers: the transfer file is not a Data import (assignments) run');
    await submit(`${base}?tab=transfers&run=${run.id}`, 'name="revision"', {}, { cookie: admin });
    const t = await db.positionTransfer.findFirst({ where: { versionId: draft.id, employeeId: employee.id, status: 'PLANNED' } });
    check(!!t && t.targetRowId === target.id && t.fromAssignmentId === current.id && t.effectiveDate.toISOString().slice(0, 10) === '2027-01-01', 'transfers: the Administrator saves the planned transfer in the draft');
    check((await liveHr()) === h0 && (await results()) === r0, 'transfers: no assignment, employee, position or result changed');
    const page = await get(`${base}?tab=transfers`, admin);
    check(page.includes(`data-transfer="${t!.id}"`) && page.includes('data-transfer-state="VALID"'), 'transfers: the planned transfer is listed as valid');
    await submit(base, 'name="reason"', { reason: 'HTTP check' }, { cookie: admin });
  }

  // --- structure activation (docs/11 step E): the check page; a blocked draft offers no approval and changes nothing ---
  {
    const liveAll = async () => JSON.stringify([await db.orgUnit.findMany({ orderBy: { id: 'asc' }, omit: { updatedAt: true } }), await db.position.findMany({ orderBy: { id: 'asc' }, omit: { updatedAt: true } }), await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } }), await db.structureVersion.findMany({ orderBy: { id: 'asc' }, select: { id: true, status: true } })]);
    const list = '/structures/versions';
    await submit(list, 'name="from"', { name: 'HTTP activation', from: 'EMPTY' }, { cookie: admin });
    const draft = await db.structureVersion.findFirstOrThrow({ where: { name: 'HTTP activation', status: 'DRAFT' } });
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    await submit(`${list}/${draft.id}`, 'name="effectiveFrom"', { name: 'HTTP activation', effectiveFrom: today }, { cookie: admin });
    const page = `${list}/${draft.id}/activate`;
    const s0 = await liveAll(), r0 = await results();
    check((await get(`${list}/${draft.id}`, admin)).includes('data-activation-link'), 'activation: the draft links to its activation check');
    check((await status(page, admin)) === 200 && (await status(page, hr)) !== 200 && (await status(page, viewer)) !== 200, 'activation: the check page is for the Administrator only');
    const html = await get(page, admin);
    // an empty draft would end every unit and position: the employees on them have no transfer → blocked
    check(html.includes('data-activation-blocks') && html.includes('data-activation-closed') && !html.includes('name="stamp"'), 'activation: a blocked draft shows its blocks and offers no approval');
    check(html.includes(`takes effect on ${today}`) && html.includes(`today: ${today}`), 'activation: the effective day and the company\'s business day are shown');
    check((await liveAll()) === s0 && (await results()) === r0, 'activation: the check changes nothing');
    await submit(`${list}/${draft.id}`, 'name="reason"', { reason: 'HTTP check' }, { cookie: admin });
  }

  check((await results()) === before, 'grading results are unchanged');
  await finish('core');
}

main().catch(async (e) => { console.error(e); await db.$disconnect(); process.exit(1); });
