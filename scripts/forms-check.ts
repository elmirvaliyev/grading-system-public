// Posts the application's real forms over HTTP (the no-JavaScript path of server actions) and
// verifies the effect in the database: sign-in, evaluations, CRUD for positions, structures,
// users, roles and draft rules, the read-only active version, role restrictions and language.
// Needs a running server. It removes or restores everything it creates; the audit log keeps the entries.

import { db } from '@/server/db';

import { assertTarget } from './target';
import { hashPassword } from '@/server/auth';
// on the isolated copy only: stands in for the structure map that cannot be applied in the application yet
import { enableTestCoding } from '../tests/helpers/coding';

let BASE = '';
let failed = 0;
const check = (ok: boolean, msg: string) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };
const decode = (s: string) => s.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const get = async (page: string, cookie: string) => decode(await (await fetch(BASE + page, { headers: { cookie }, redirect: 'manual' })).text());

/** Finds the first form containing every marker, and posts it with `fields` overriding its inputs. */
async function submit(page: string, markers: string | string[], fields: Record<string, string | string[] | File>, cookie = '', buttonText?: string, htmlCookie = cookie) {
  const html = await (await fetch(BASE + page, { headers: { cookie: htmlCookie } })).text();
  const list = Array.isArray(markers) ? markers : [markers];
  const form = [...html.matchAll(/<form[\s\S]*?<\/form>/g)].map((m) => m[0]).find((f) => list.every((mk) => f.includes(mk)));
  if (!form) throw new Error(`No form containing ${list.join(' + ')} on ${page}`);
  const fd = new FormData();
  const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  for (const [tag] of form.matchAll(/<input[^>]*>/g)) {
    const name = attr(tag, 'name'), type = attr(tag, 'type') ?? 'text';
    if (!name || decode(name) in fields || /\sdisabled/.test(tag) || type === 'file') continue;
    if ((type === 'checkbox' || type === 'radio') && !/\schecked/.test(tag)) continue;
    fd.append(decode(name), decode(attr(tag, 'value') ?? (type === 'checkbox' ? 'on' : '')));
  }
  for (const [, open, inner] of form.matchAll(/<select([^>]*)>([\s\S]*?)<\/select>/g)) {
    const name = attr(open, 'name');
    if (!name || name in fields || /\sdisabled/.test(open)) continue;
    const chosen = /<option[^>]*\sselected[^>]*>/.exec(inner)?.[0] ?? /<option[^>]*>/.exec(inner)?.[0] ?? '';
    fd.append(decode(name), decode(attr(chosen, 'value') ?? ''));
  }
  for (const [, open, inner] of form.matchAll(/<textarea([^>]*)>([\s\S]*?)<\/textarea>/g)) {
    const name = attr(open, 'name');
    if (name && !(name in fields)) fd.append(decode(name), decode(inner));
  }
  if (buttonText) {
    // a submit button with its own formAction carries the action reference in its name
    const btn = [...form.matchAll(/<button[^>]*>[\s\S]*?<\/button>/g)].map((m) => m[0]).find((b) => b.includes(buttonText));
    const name = btn && attr(btn, 'name');
    if (!name) throw new Error(`No button "${buttonText}"`);
    fd.append(decode(name), '');
  }
  for (const [k, v] of Object.entries(fields)) (Array.isArray(v) ? v : [v]).forEach((x) => (x instanceof File ? fd.append(k, x, x.name) : fd.append(k, x)));
  const res = await fetch(BASE + page, { method: 'POST', body: fd, headers: { cookie }, redirect: 'manual' });
  return { res, body: decode(await res.text()) };
}

async function signIn(email: string, password: string) {
  const { res } = await submit('/login', 'name="email"', { email, password });
  return /grading_session=[^;]+/.exec(res.headers.get('set-cookie') ?? '')?.[0] ?? '';
}

async function main() {
  BASE = await assertTarget();
  // These checks create, change and delete records. They must never run against the database
  // people are working in: "npm run check:forms" starts a separate server on a copy.
  if (process.env.CHECK_ISOLATED !== '1') {
    console.error('Refusing to run against the live database. Use "npm run check:forms" (it runs on a copy).');
    process.exit(2);
  }
  // the copy may carry branding and languages chosen by real users; start from a known state
  await db.systemBranding.deleteMany();

  // --- sign-in ---------------------------------------------------------------------------------
  const bad = await submit('/login', 'name="email"', { email: 'admin@grading.local', password: 'wrong-password' });
  check(!bad.res.headers.get('set-cookie')?.includes('grading_session=ey') && bad.body.includes('Wrong e-mail or password'), 'wrong password is rejected with a message');
  const admin = await signIn('admin@grading.local', 'Admin#2026');
  check(admin.length > 40, 'admin signs in');
  const hr = await signIn('hr@grading.local', 'HrUser#2026');
  const viewer = await signIn('viewer@grading.local', 'Viewer#2026');
  check(hr.length > 40 && viewer.length > 40, 'HR user and viewer sign in');
  await db.user.updateMany({ where: { email: { in: ['admin@grading.local', 'hr@grading.local', 'viewer@grading.local'] } }, data: { locale: 'en' } });

  // --- evaluation --------------------------------------------------------------------------------
  const active = await db.modelVersion.findFirstOrThrow({ where: { status: 'ACTIVE' } });
  const a = await db.assessment.findFirstOrThrow({ where: { modelVersionId: active.id }, include: { inputs: true, result: true, position: true }, orderBy: { id: 'asc' } });
  const original = a.inputs.find((i) => i.factorCode === 'experience')!.value!;
  const changed = original === '5 il və yuxarı' ? '1 il' : '5 il və yuxarı';
  const save = await submit(`/evaluation/${a.positionId}`, 'answer_experience', { answer_experience: changed }, admin, 'Save evaluation');
  const after = await db.assessment.findUniqueOrThrow({ where: { id: a.id }, include: { inputs: true, result: true } });
  check(after.inputs.find((i) => i.factorCode === 'experience')!.value === changed, `evaluation saved: experience "${original}" → "${changed}"`);
  check(after.result!.totalScore !== a.result!.totalScore, `score recalculated on the server: ${a.result!.totalScore} → ${after.result!.totalScore}`);
  check(save.body.includes('Saved. Score'), 'the form shows the confirmation message');
  const log = await db.auditLog.findFirst({ where: { entity: 'Assessment', entityLabel: a.position.pcode, action: 'UPDATE' }, orderBy: { id: 'desc' } });
  check(!!log && log.oldValue === original && log.newValue === changed && log.userName === 'Administrator', 'audit entry has user, old and new value');
  const tampered = await submit(`/evaluation/${a.positionId}`, 'answer_experience', { answer_experience: '99 il (invented)' }, admin, 'Save evaluation');
  check(tampered.body.includes('is not a valid option'), 'an answer outside the option list is rejected by the server');
  const asViewer = await submit(`/evaluation/${a.positionId}`, 'answer_experience', { answer_experience: changed }, viewer, 'Save evaluation', admin);
  check(asViewer.body.includes('Your role is not allowed') && (await db.assessmentInput.findFirstOrThrow({ where: { assessmentId: a.id, factorCode: 'experience' } })).value === changed, 'a viewer cannot save an evaluation, even by replaying the form');
  await submit(`/evaluation/${a.positionId}`, 'answer_experience', { answer_experience: original }, admin, 'Save evaluation');
  const restored = await db.assessmentResult.findUniqueOrThrow({ where: { assessmentId: a.id } });
  check(restored.totalScore === a.result!.totalScore && restored.breakdown === a.result!.breakdown, 'restoring the answer restores the identical result');

  // --- positions: create, edit, deactivate, delete ------------------------------------------------
  // B4.5: the code of a new position is issued by the server; a mapped structure stands in for the applied map
  await enableTestCoding(db);
  // the structure is chosen from existing units (B2): the form never creates one
  const level1 = await db.orgUnit.findFirstOrThrow({ where: { level: 1, active: true }, orderBy: { id: 'asc' } });
  const unitsBefore = await db.orgUnit.count();
  await submit('/positions/new', 'name="headcount"', { title: 'Test position', headcount: '1', unit1Id: String(level1.id) }, admin);
  let pos = await db.position.findFirst({ where: { title: 'Test position' }, orderBy: { id: 'desc' } });
  const pcode = pos?.pcode ?? '—';
  check(/^\d{13}$/.test(pcode), `the new position got an automatic PCODE (${pcode})`);
  check(!!pos && pos.title === 'Test position' && pos.unit1Id === level1.id && pos.orgUnitId === level1.id && (await db.orgUnit.count()) === unitsBefore, 'position created on an existing unit; no unit created');
  if (pos) {
    await submit(`/positions/${pos.id}`, 'name="headcount"', { title: 'Test position (edited)', headcount: '3' }, admin);
    pos = await db.position.findFirstOrThrow({ where: { pcode } });
    check(pos.title === 'Test position (edited)' && pos.headcount === 3 && pos.pcode === pcode, 'position edited; a new title and headcount keep the code');
    await submit(`/positions/${pos.id}`, ['name="active"', 'Deactivate'], {}, admin);
    check(!(await db.position.findFirstOrThrow({ where: { pcode } })).active, 'position deactivated');
    // (F, 2026-10-27: a position with an automatic PCODE belongs to the code history: deactivated, not deleted)
    const noDelete = await submit(`/positions/${pos.id}`, 'This cannot be undone.', {}, admin);
    check(noDelete.body.includes('code history') && !!(await db.position.findFirst({ where: { pcode } })), 'a position with an automatic PCODE is not deleted; the reason says to deactivate it');
    const legacy = await db.position.create({ data: { pcode: 'FORMS-LEGACY-DEL', title: 'Legacy test position', unit1Id: level1.id, orgUnitId: level1.id } });
    await submit(`/positions/${legacy.id}`, 'This cannot be undone.', {}, admin);
    check(!(await db.position.findUnique({ where: { id: legacy.id } })), 'a position without evaluations, assignments or code history is deleted');
  }
  const refused = await submit(`/positions/${a.positionId}`, 'This cannot be undone.', {}, admin);
  check(refused.body.includes('cannot be deleted. Deactivate it instead') && !!(await db.position.findUnique({ where: { id: a.positionId } })), 'a position with evaluations cannot be deleted (history); the UI says to deactivate');

  // --- organisational units -------------------------------------------------------------------------
  // the unit type is chosen from the list (B4.1)
  const divisionType = await db.organisationalUnitType.findFirstOrThrow({ where: { code: 'Şöbə' } });
  await submit('/structures', 'name="level"', { name: 'Test unit', unitTypeId: String(divisionType.id), level: '1', parentId: '' }, admin);
  const unit = await db.orgUnit.findFirst({ where: { name: 'Test unit' } });
  check(!!unit, 'organisational unit created');
  if (unit) {
    await submit('/structures', [`name="id" value="${unit.id}"`, 'name="level"'], { name: 'Test unit (edited)' }, admin);
    check((await db.orgUnit.findUniqueOrThrow({ where: { id: unit.id } })).name === 'Test unit (edited)', 'organisational unit edited');
    await submit('/structures', [`value="${unit.id}"`, 'Deactivate'], {}, admin);
    check(!(await db.orgUnit.findUniqueOrThrow({ where: { id: unit.id } })).active, 'organisational unit deactivated');
    await submit('/structures', [`value="${unit.id}"`, 'This cannot be undone.'], {}, admin);
    check(!(await db.orgUnit.findUnique({ where: { id: unit.id } })), 'unused organisational unit deleted');
  }
  const usedUnit = await db.orgUnit.findFirstOrThrow({ where: { positions1: { some: {} } } });
  const unitRefused = await submit('/structures', [`value="${usedUnit.id}"`, 'This cannot be undone.'], {}, admin);
  check(unitRefused.body.includes('cannot be deleted') && !!(await db.orgUnit.findUnique({ where: { id: usedUnit.id } })), 'a unit with positions cannot be deleted');

  // --- users and roles ----------------------------------------------------------------------------
  // a company administrator manages provisioned accounts but has no way to create one
  const usersPage = await get('/admin/users', admin);
  check(!usersPage.includes('name="email"') && !usersPage.includes('Add user') && usersPage.includes('Licensed users'), 'the company administrator has no form to create a user; the license indicator is shown');
  // (the account for the next checks is put straight into the copy; provisioning itself is covered by check:license)
  const tu = await db.user.create({ data: { email: 'crud.test@grading.local', name: 'CRUD Test', role: 'VIEWER', passwordHash: 'x' } });
  if (tu) {
    await submit('/admin/users', [`name="id" value="${tu.id}"`, 'name="role"'], { name: 'CRUD Test (edited)' }, admin);
    check((await db.user.findUniqueOrThrow({ where: { id: tu.id } })).name === 'CRUD Test (edited)', 'user edited');
    await submit('/admin/users', [`value="${tu.id}"`, 'Deactivate'], {}, admin);
    check(!(await db.user.findUniqueOrThrow({ where: { id: tu.id } })).active, 'user deactivated');
    await submit('/admin/users', [`value="${tu.id}"`, 'This cannot be undone.'], {}, admin);
    check(!(await db.user.findUnique({ where: { id: tu.id } })), 'user without history deleted');
  }
  const hrUser = await db.user.findUniqueOrThrow({ where: { email: 'hr@grading.local' } });
  const userRefused = await submit('/admin/users', [`value="${hrUser.id}"`, 'This cannot be undone.'], {}, admin);
  check(userRefused.body.includes('cannot be deleted') && !!(await db.user.findUnique({ where: { id: hrUser.id } })), 'a user who appears in the audit log cannot be deleted');

  await submit('/admin/users', ['name="code"', 'name="permission"'], { code: 'crud_role', nameAz: 'Test rolu', nameEn: 'Test role', permission: 'VIEWER' }, admin);
  const role = await db.role.findUnique({ where: { code: 'CRUD_ROLE' } });
  check(!!role && role.permission === 'VIEWER', 'role created');
  if (role) {
    await submit('/admin/users', [`name="id" value="${role.id}"`, 'name="permission"'], { nameEn: 'Test role (edited)' }, admin);
    check((await db.role.findUniqueOrThrow({ where: { id: role.id } })).nameEn === 'Test role (edited)', 'role edited');
    await submit('/admin/users', [`value="${role.id}"`, 'Deactivate', 'Test role (edited)'], {}, admin);
    check(!(await db.role.findUniqueOrThrow({ where: { id: role.id } })).active, 'role deactivated');
    await submit('/admin/users', [`value="${role.id}"`, 'This cannot be undone.', 'Test role (edited)'], {}, admin);
    check(!(await db.role.findUnique({ where: { id: role.id } })), 'role deleted');
  }

  // --- active version: rules read-only, display names editable ------------------------------------
  const ro = await get(`/admin/models/${active.id}?tab=parameters`, admin);
  check(ro.includes('read-only') && !ro.includes('name="value"'), 'active version offers no rule editing (parameter values)');
  const factor = await db.factor.findFirstOrThrow({ where: { modelVersionId: active.id, code: 'responsibility' } });
  await submit(`/admin/models/${active.id}?tab=factors`, ['name="kind" value="factor"', `name="id" value="${factor.id}"`], { nameEn: 'Responsibility (test label)' }, admin);
  check((await db.factor.findUniqueOrThrow({ where: { id: factor.id } })).nameEn === 'Responsibility (test label)', 'display name of an active-version factor edited (labels are not rules)');
  check((await get(`/admin/models/${active.id}?tab=factors`, admin)).includes('Responsibility (test label)'), 'the edited English label is shown');
  await db.factor.update({ where: { id: factor.id }, data: { nameEn: factor.nameEn } });

  // --- draft version: clone, rule CRUD, delete -----------------------------------------------------
  const clone = await submit('/admin', 'name="sourceId"', { sourceId: String(active.id), name: 'Forms check draft' }, admin);
  const draft = await db.modelVersion.findFirst({ where: { name: 'Forms check draft' } });
  check(clone.res.status === 303 && draft?.status === 'DRAFT', 'clone creates a draft version');
  if (draft) {
    const tab = (t: string) => `/admin/models/${draft.id}?tab=${t}`;
    const p = await db.parameter.findFirstOrThrow({ where: { modelVersionId: draft.id, code: 'inflation_rate' } });
    await submit(tab('parameters'), [`name="id" value="${p.id}"`, 'name="value"'], { value: '4%' }, admin);
    const edited = await db.parameter.findUniqueOrThrow({ where: { id: p.id } });
    check(edited.value === '0.04', `draft parameter edited: inflation ${p.value} → ${edited.value}`);
    const plog = await db.auditLog.findFirst({ where: { entity: 'Parameter', modelVersionId: draft.id, field: 'value' }, orderBy: { id: 'desc' } });
    check(plog?.oldValue === '0.03' && plog?.newValue === '0.04', 'parameter change is audited with old and new value');

    await submit(tab('parameters'), ['name="code"', 'name="value"'], { code: 'test_param', name: 'Test parameter', value: '1' }, admin);
    const tp = await db.parameter.findFirst({ where: { modelVersionId: draft.id, code: 'test_param' } });
    check(!!tp, 'draft parameter added');
    if (tp) {
      await submit(tab('parameters'), [`value="${tp.id}"`, 'This cannot be undone.'], {}, admin);
      check(!(await db.parameter.findUnique({ where: { id: tp.id } })), 'unused draft parameter deleted');
    }
    const usedParam = await db.parameter.findFirstOrThrow({ where: { modelVersionId: draft.id, code: 'min_wage' } });
    const paramRefused = await submit(tab('parameters'), [`value="${usedParam.id}"`, 'This cannot be undone.'], {}, admin);
    check(paramRefused.body.includes('cannot be deleted') && !!(await db.parameter.findUnique({ where: { id: usedParam.id } })), 'a parameter used by a formula cannot be deleted');

    const ind = await db.factor.findFirstOrThrow({ where: { modelVersionId: draft.id, code: 'experience' } });
    await submit(`${tab('options')}&f=experience`, [`name="factorId" value="${ind.id}"`, 'name="coefficient"'], { label: '10 il', coefficient: '1', sortOrder: '9' }, admin);
    const opt = await db.factorOption.findFirst({ where: { factorId: ind.id, label: '10 il' } });
    check(!!opt, 'draft option added');
    if (opt) {
      await submit(`${tab('options')}&f=experience`, [`name="id" value="${opt.id}"`, 'name="coefficient"'], { coefficient: '0.9', labelEn: '10 years' }, admin);
      const eo = await db.factorOption.findUniqueOrThrow({ where: { id: opt.id } });
      check(eo.coefficient === '0.9' && eo.labelEn === '10 years', 'draft option edited (coefficient and English label)');
      await submit(`${tab('options')}&f=experience`, [`value="${opt.id}"`, 'Deactivate'], {}, admin);
      check(!(await db.factorOption.findUniqueOrThrow({ where: { id: opt.id } })).active, 'draft option deactivated');
      await submit(`${tab('options')}&f=experience`, [`value="${opt.id}"`, 'This cannot be undone.'], {}, admin);
      check(!(await db.factorOption.findUnique({ where: { id: opt.id } })), 'draft option deleted');
    }

    await submit(tab('factors'), ['name="code"', 'name="weight"'], { kind: 'INDICATOR', code: 'test_indicator', name: 'Test indicator', parentCode: 'edu_exp', weight: '0' }, admin);
    const tf = await db.factor.findFirst({ where: { modelVersionId: draft.id, code: 'test_indicator' } });
    check(!!tf && tf.parentCode === 'edu_exp', 'draft indicator added');
    if (tf) {
      await submit(tab('factors'), [`value="${tf.id}"`, 'This cannot be undone.'], {}, admin);
      check(!(await db.factor.findUnique({ where: { id: tf.id } })), 'draft indicator deleted');
    }

    await submit(tab('grades'), ['name="versionId"', 'Save table'], { grade: ['1', '2'], minScore_1: '10', minScore_2: '20' }, admin);
    const bounds = await db.gradeBoundary.findMany({ where: { modelVersionId: draft.id }, orderBy: { grade: 'asc' } });
    check(bounds.length === 2 && bounds[1].minScore === '20', 'grade boundaries saved');
    const badBounds = await submit(tab('grades'), ['name="versionId"', 'Save table'], { grade: ['1', '2'], minScore_1: '30', minScore_2: '20' }, admin);
    check(badBounds.body.includes('must start above grade'), 'inconsistent grade boundaries are rejected');

    const bad2 = await submit(tab('formulas'), ['name="expression"', 'name="id"'], { expression: 'process.exit(1)' }, admin);
    const stored = await db.formula.findMany({ where: { modelVersionId: draft.id } });
    check(/Invalid|Unexpected|not allowed|Unknown/.test(bad2.body) && !stored.some((f) => f.expression.includes('process')), 'an unsafe formula is rejected and not stored');

    // role restriction: an HR user replaying an administrator form is refused by the server
    const hrTry = await submit(tab('parameters'), [`name="id" value="${p.id}"`, 'name="value"'], { value: '9%' }, hr, undefined, admin);
    check(hrTry.body.includes('Your role is not allowed') && (await db.parameter.findUniqueOrThrow({ where: { id: p.id } })).value === '0.04', 'HR user cannot change rules, even by replaying an admin form');
    const hrPage = await fetch(`${BASE}/admin`, { headers: { cookie: hr }, redirect: 'manual' });
    check(hrPage.status === 307, 'HR user is redirected away from the Admin Panel');

    const untouched = await db.parameter.findFirstOrThrow({ where: { modelVersionId: active.id, code: 'inflation_rate' } });
    check(untouched.value === '0.03', 'the active version was not affected');
    await submit(`/admin/models/${draft.id}`, 'This cannot be undone.', {}, admin);
    check(!(await db.modelVersion.findUnique({ where: { id: draft.id } })), 'draft deleted');
  }

  // --- structure manager: scope enforced on the server ------------------------------------------
  const units = await db.orgUnit.findMany();
  const positions = await db.position.findMany({ where: { active: true }, orderBy: { rowNo: 'asc' } });
  const homeOf = (p: { unit1Id: number | null; unit2Id: number | null; unit3Id: number | null }) => p.unit3Id ?? p.unit2Id ?? p.unit1Id;
  const inUnit = (id: number) => positions.filter((p) => homeOf(p) === id).length;
  const target = units.find((u) => u.level === 2 && inUnit(u.id) > 0 && units.some((c) => c.parentId === u.id && inUnit(c.id) > 0))!;
  const allowedUnits = new Set([target.id, ...units.filter((u) => u.parentId === target.id).map((u) => u.id)]);
  const inside = positions.filter((p) => allowedUnits.has(homeOf(p)!));
  const insideCodes = new Set(inside.map((p) => p.pcode));
  const outside = positions.find((p) => !allowedUnits.has(homeOf(p)!))!;
  const assessmentOf = async (positionId: number) => (await db.assessment.findFirstOrThrow({ where: { positionId, modelVersionId: active.id } })).id;

  const smFields = { email: 'sm.test@grading.local', name: 'SM Test', role: 'STRUCTURE_MANAGER', password: 'Test#12345' };
  // the account exists already (provisioned); the company administrator gives it the role and the unit
  const smRow = await db.user.create({ data: { email: smFields.email, name: smFields.name, role: 'VIEWER', passwordHash: await hashPassword(smFields.password) } });
  const smForm = [`name="id" value="${smRow.id}"`, 'name="role"'];
  const noUnit = await submit('/admin/users', smForm, { role: smFields.role, orgUnitId: '' }, admin);
  check(noUnit.body.includes('Assigned organisational unit is required') && (await db.user.findUniqueOrThrow({ where: { id: smRow.id } })).role === 'VIEWER', 'the Structure Manager role cannot be given without an assigned unit');
  await submit('/admin/users', smForm, { role: smFields.role, orgUnitId: String(target.id) }, admin);
  const smUser = await db.user.findUnique({ where: { email: smFields.email }, include: { structureAccess: true } });
  check(!!smUser && smUser.structureAccess.length === 1 && smUser.structureAccess[0].orgUnitId === target.id && smUser.structureAccess[0].includeChildren, `Structure Manager role and unit "${target.name}" (with child units) assigned by the company administrator`);
  const sm = await signIn(smFields.email, smFields.password);
  check(sm.length > 40, 'Structure Manager signs in');

  const status = async (page: string, cookie: string) => (await fetch(BASE + page, { headers: { cookie }, redirect: 'manual' })).status;
  const dash = await get('/', sm);
  check(dash.includes('Access scope:') && dash.includes(target.name) && dash.includes('+ child units'), 'the access scope is shown in the header');
  const smList = await get('/positions', sm);
  check(smList.includes(inside[0].pcode) && !smList.includes(`>${outside.pcode}<`), 'position list shows only the permitted structure');
  check(!(await get(`/grading?unit=${encodeURIComponent(units.find((u) => u.id === outside.unit1Id)?.name ?? '')}`, sm)).includes(`>${outside.pcode}<`), 'a unit name in the URL does not widen the scope');
  check((await status(`/positions/${inside[0].id}`, sm)) === 200 && (await status(`/grading/${await assessmentOf(inside[0].id)}`, sm)) === 200, 'own positions and their calculation details open');
  const refusedUrls = [`/positions/${outside.id}`, `/evaluation/${outside.id}`, `/grading/${await assessmentOf(outside.id)}`];
  const codes = await Promise.all(refusedUrls.map((u) => status(u, sm)));
  check(codes.every((c) => c === 404), `direct URLs to another structure are refused (${codes.join(', ')})`);
  const closed = ['/admin', '/admin/users', '/admin/branding', '/audit', '/what-if', '/what-if/compare', '/positions/new'];
  const closedCodes = await Promise.all(closed.map((u) => status(u, sm)));
  check(closedCodes.every((c) => c === 307 || c === 404), `Admin Panel, Audit, What-If and "new position" are closed to the role (${closedCodes.join(', ')})`);

  const ExcelJS = (await import('exceljs')).default;
  const exportCodes = async (type: string, cookie: string) => {
    const res = await fetch(`${BASE}/api/export?type=${type}&v=${active.id}`, { headers: { cookie } });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    const out: string[] = [];
    wb.worksheets[0].eachRow((row, n) => { if (n > 1) out.push(String(row.getCell(1).value)); });
    return out;
  };
  for (const type of ['grading', 'positions', 'assessments', 'breakdowns']) {
    const codesOut = [...new Set(await exportCodes(type, sm))];
    check(codesOut.length === inside.length && codesOut.every((c) => insideCodes.has(c)), `export "${type}" contains only the ${inside.length} permitted positions`);
  }
  check((await status(`/api/export?type=breakdown&assessment=${await assessmentOf(outside.id)}`, sm)) === 404, 'the breakdown export of another structure is refused');
  check((await status(`/api/export?type=answers-template&v=${active.id}&indicator=experience`, sm)) === 403, 'what-if templates are not available to the role');
  const smSave = await submit(`/evaluation/${inside[0].id}`, 'answer_experience', {}, sm, 'Save evaluation', admin);
  check(smSave.body.includes('Your role is not allowed'), 'a Structure Manager is view-only: saving an evaluation is refused');
  const smToggle = await submit(`/positions/${inside[0].id}`, ['name="active"', 'Deactivate'], {}, sm, undefined, admin);
  check(smToggle.body.includes('Your role is not allowed') && (await db.position.findUniqueOrThrow({ where: { id: inside[0].id } })).active, 'a Structure Manager cannot deactivate a position by replaying a form');
  // unchanged roles
  // the list shows one page of rows: each position is looked up by its Pcode
  const viewerList = await get(`/positions?q=${encodeURIComponent(inside[0].pcode)}`, viewer);
  const viewerOutside = await get(`/positions?q=${encodeURIComponent(outside.pcode)}`, viewer);
  check(viewerList.includes(inside[0].pcode) && viewerOutside.includes(`>${outside.pcode}<`) && !viewerList.includes('Access scope:'), 'Viewer still sees the whole organisation');
  check((await exportCodes('grading', viewer)).length === positions.length && (await exportCodes('grading', hr)).length === positions.length, 'Viewer and HR exports are unchanged (all positions)');
  // the account has audit history, so it is deactivated (the database refuses to delete it)
  if (smUser) { await db.userStructureAccess.deleteMany({ where: { userId: smUser.id } }); await db.user.update({ where: { id: smUser.id }, data: { active: false } }); }

  // --- branding ---------------------------------------------------------------------------------
  const fingerprint = async () => (await db.assessmentResult.findMany({ where: { assessment: { modelVersionId: active.id } }, orderBy: { id: 'asc' } })).map((r) => r.breakdown + r.grade + r.salaryMid).join('|');
  const resultsBefore = await fingerprint();
  const png = new File([Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(400, 3)])], 'test-logo.png', { type: 'image/png' });
  await submit('/admin/branding', 'name="primaryColor"', { primaryColor: '#A22A2C', logo: png }, admin);
  let brand = await db.systemBranding.findUnique({ where: { id: 1 } });
  check(brand?.primaryColor === '#a22a2c' && brand.logoName === 'test-logo.png' && brand.updatedBy === 'Administrator', 'administrator saves a color and uploads a logo');
  const themed = await get('/', admin);
  check(themed.includes('--color-primary:#a22a2c') && themed.includes('/api/branding/logo'), 'pages use the saved color and show the logo');
  const loginPage = await get('/login', '');
  check(loginPage.includes('--color-primary:#a22a2c') && loginPage.includes('/api/branding/logo'), 'the login page is branded too');
  const logoRes = await fetch(`${BASE}/api/branding/logo`);
  check(logoRes.status === 200 && logoRes.headers.get('content-type') === 'image/png' && logoRes.headers.get('x-content-type-options') === 'nosniff', 'the logo is served as an image');
  const badColor = await submit('/admin/branding', 'name="primaryColor"', { primaryColor: 'red;}body{display:none' }, admin);
  check(badColor.body.includes('is not a valid color') && (await db.systemBranding.findUniqueOrThrow({ where: { id: 1 } })).primaryColor === '#a22a2c', 'an invalid color is rejected');
  const hrBrand = await submit('/admin/branding', 'name="primaryColor"', { primaryColor: '#00ff00' }, hr, undefined, admin);
  check(hrBrand.body.includes('Your role is not allowed') && (await db.systemBranding.findUniqueOrThrow({ where: { id: 1 } })).primaryColor === '#a22a2c', 'a non-administrator cannot change the branding, even by replaying the form');
  check((await status('/admin/branding', viewer)) === 307 && (await status('/admin/branding', hr)) === 307, 'the Branding page is closed to non-administrators');
  await submit('/admin/branding', 'name="primaryColor"', { removeLogo: 'on' }, admin);
  brand = await db.systemBranding.findUniqueOrThrow({ where: { id: 1 } });
  check(brand.logoName === null && brand.logoData === null && (await fetch(`${BASE}/api/branding/logo`)).status === 404, 'logo removed');
  const blog = await db.auditLog.findMany({ where: { entity: 'Branding', userName: 'Administrator' }, orderBy: { id: 'desc' }, take: 3 });
  check(blog.some((l) => l.field === 'primaryColor' && l.newValue === '#a22a2c') && blog.some((l) => l.field === 'logo' && l.action === 'BRANDING_CHANGE') && blog.every((l) => (l.newValue ?? '').length < 200), 'branding changes are in the audit log, without image data');
  await submit('/admin/branding', 'Restore the original colors', {}, admin);
  brand = await db.systemBranding.findUniqueOrThrow({ where: { id: 1 } });
  check(brand.primaryColor === '#2a5bd0' && (await get('/', admin)).includes('--color-primary:#2a5bd0'), 'reset to default restores the original theme');
  check((await fingerprint()) === resultsBefore, 'branding changes did not touch any calculation result');

  // --- language ---------------------------------------------------------------------------------
  await submit('/positions', 'aria-label="Language"', { locale: 'az' }, admin);
  check((await db.user.findUniqueOrThrow({ where: { email: 'admin@grading.local' } })).locale === 'az', 'language switch is saved to the user profile');
  const azPage = await get('/positions', admin);
  check(azPage.includes('lang="az"') && azPage.includes('Vəzifələr') && azPage.includes('Əməliyyatlar'), 'pages render in Azerbaijani');
  const again = await signIn('admin@grading.local', 'Admin#2026');
  check((await get('/', again)).includes('Əsas panel'), 'the language persists into a new session');
  const azEval = await get(`/evaluation/${a.positionId}`, again);
  check(azEval.includes('Cavabdehliyin növü') && azEval.includes('Qiymətləndirməni yadda saxla'), 'AZ: indicator names and buttons in Azerbaijani');
  const hrPageEn = await get('/positions', hr);
  check(hrPageEn.includes('lang="en"'), 'another user keeps their own language');
  await submit('/positions', 'aria-label="Language"', { locale: 'en' }, admin);
  const enEval = await get(`/evaluation/${a.positionId}`, admin);
  check(enEval.includes('Type of responsibility') && enEval.includes('Save evaluation') && enEval.includes('lang="en"'), 'EN: English indicator labels and buttons');

  console.log(failed ? `\n${failed} check(s) failed` : '\nAll form checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
