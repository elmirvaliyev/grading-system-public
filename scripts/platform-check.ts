// End-to-end check of the platform through the real admin screens, on a copy of the database:
// sidebar preferences, menu / module / entity / field / page configuration, publish and unpublish,
// record CRUD, role and user permissions, organisational scope, export, AZ/EN and branding.

import ExcelJS from 'exceljs';
import { db } from '@/server/db';
import { saveBranding, resetBranding } from '@/server/branding';
import { readPrefs } from '@/platform/menu';
import { assertTarget, check, finish, get, signIn, status, submit, BASE } from './http-harness';

async function main() {
  await assertTarget();
  const admin = await signIn('admin@grading.local', 'Admin#2026');
  const hr = await signIn('hr@grading.local', 'HrUser#2026');
  const viewer = await signIn('viewer@grading.local', 'Viewer#2026');
  check(admin.length > 40 && hr.length > 40 && viewer.length > 40, 'administrator, HR user and viewer sign in');
  await db.user.updateMany({ data: { locale: 'en', prefs: '{}' } });
  const viewerUser = await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } });
  const gradingBefore = (await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => r.breakdown + r.grade + r.salaryMid).join('|');
  const prefs = async () => readPrefs((await db.user.findUniqueOrThrow({ where: { email: 'admin@grading.local' } })).prefs);

  // --- 1, 2 · sidebar ---------------------------------------------------------------------------
  let home = await get('/', admin);
  check(home.includes('data-sidebar="expanded"') && home.includes('data-sidebar-toggle') && home.includes('Collapse sidebar'), 'sidebar starts expanded, with its collapse control');
  await submit('/', 'data-sidebar-toggle', {}, { cookie: admin });
  home = await get('/', admin);
  check((await prefs()).collapsed && home.includes('data-sidebar="collapsed"'), 'sidebar collapses and the choice is saved to the user');
  check(home.includes('data-sidebar-toggle') && home.includes('href="/positions"') && home.includes('title="Positions"'), 'collapsed: the control is still there, links remain reachable, titles become tooltips');
  check((await get('/grading', await signIn('admin@grading.local', 'Admin#2026'))).includes('data-sidebar="collapsed"'), 'the collapsed state survives navigation and a new sign-in');
  await submit('/', 'data-sidebar-toggle', {}, { cookie: admin });
  check(!(await prefs()).collapsed && (await get('/', admin)).includes('data-sidebar="expanded"'), 'sidebar expands again');

  const gradingSection = await db.menuItem.findFirstOrThrow({ where: { type: 'SECTION', titleEn: 'Grading' } });
  check(home.includes('Administration') && (await get('/', admin)).includes(`data-section="${gradingSection.id}" data-open="true"`), 'menu sections are dropdowns, open by default');
  await submit('/', [`name="id" value="${gradingSection.id}"`, 'aria-expanded'], {}, { cookie: admin });
  home = await get('/', admin);
  check((await prefs()).closed.includes(gradingSection.id) && home.includes(`data-section="${gradingSection.id}" data-open="false"`) && !home.includes('href="/salary-structure"'), 'a section folds, hides its items and the state is saved');
  check(home.includes('href="/admin/menu"'), 'other sections stay open independently');
  await submit('/', [`name="id" value="${gradingSection.id}"`, 'aria-expanded'], {}, { cookie: admin });
  check(!(await prefs()).closed.includes(gradingSection.id) && (await get('/', admin)).includes('href="/salary-structure"'), 'the section opens again');

  // --- 4, 11 · module and menu section, created in the Admin Panel ------------------------------------
  await submit('/admin/modules', ['name="code"', 'name="nameAz"'], { code: 'training', nameAz: 'Təlim', nameEn: 'Training', icon: 'star' }, { cookie: admin });
  const mod = await db.module.findUnique({ where: { code: 'training' } });
  check(!!mod && mod.nameAz === 'Təlim', 'administrator creates a module');
  check((await db.permissionGrant.count({ where: { subjectType: 'ROLE', subjectKey: 'VIEWER', resource: 'module:training', action: 'VIEW' } })) === 1, 'the new module gets the default role permissions');
  await submit('/admin/menu', ['name="titleAz"', 'name="type"'], { type: 'SECTION', titleAz: 'Təlim', titleEn: 'Training', icon: 'star', sortOrder: '3', moduleId: String(mod!.id) }, { cookie: admin });
  const section = await db.menuItem.findFirst({ where: { type: 'SECTION', titleEn: 'Training' } });
  check(!!section, 'administrator creates a menu section');

  // --- 7, 8 · entity and its fields (form builder) ----------------------------------------------------
  const created = await submit('/admin/entities', ['name="code"', 'name="nameAz"'], { code: 'course', nameAz: 'Kurs', nameEn: 'Course', moduleId: String(mod!.id) }, { cookie: admin });
  const entity = await db.entity.findUnique({ where: { code: 'course' } });
  check(created.res.status === 303 && !!entity, 'administrator creates an entity');
  const editor = `/admin/entities/${entity!.id}`;
  const addField = (f: Record<string, string>) => submit(editor, ['name="entityId"', 'name="code"'], f, { cookie: admin });
  await addField({ code: 'title', labelAz: 'Kursun adı', labelEn: 'Course title', type: 'text', required: 'on', sortOrder: '1', maxLength: '80' });
  await addField({ code: 'hours', labelAz: 'Saat', labelEn: 'Hours', type: 'number', min: '1', max: '100', sortOrder: '2' });
  await addField({ code: 'org_unit', labelAz: 'Struktur', labelEn: 'Unit', type: 'lookup', source: 'orgUnits', required: 'on', sortOrder: '3' });
  await addField({ code: 'format', labelAz: 'Format', labelEn: 'Format', type: 'select', options: 'online | Onlayn | Online\nclassroom | Auditoriya | Classroom', sortOrder: '4' });
  await addField({ code: 'cost', labelAz: 'Xərc', labelEn: 'Cost', type: 'formula', formula: 'hours * 50', sortOrder: '5' });
  const fields = await db.entityField.findMany({ where: { entityId: entity!.id }, orderBy: { sortOrder: 'asc' } });
  check(fields.map((f) => f.code).join() === 'title,hours,org_unit,format,cost' && fields[0].required && fields[1].max === '100' && fields[2].source === 'orgUnits', 'administrator configures fields: types, required, limits, data source, options, formula');
  const unsafe = await addField({ code: 'hack', labelAz: 'x', labelEn: 'x', type: 'formula', formula: 'process.exit(1)', sortOrder: '9' });
  check(/Formula:/.test(unsafe.body) && !(await db.entityField.findFirst({ where: { entityId: entity!.id, code: 'hack' } })), 'an unsafe formula is rejected');
  await submit(editor, ['name="scopeField"', 'name="titleField"'], { scopeField: 'org_unit', titleField: 'title' }, { cookie: admin });
  check((await db.entity.findUniqueOrThrow({ where: { id: entity!.id } })).scopeField === 'org_unit', 'the entity is tied to the organisational structure through its scope field');

  // --- 5, 6, 23 · page: draft → preview → publish → unpublish -----------------------------------------
  await submit('/admin/pages', ['name="slug"', 'name="titleAz"'], { titleAz: 'Kurslar', titleEn: 'Courses', slug: 'training/courses', moduleId: String(mod!.id), menuParentId: String(section!.id) }, { cookie: admin });
  let page = await db.page.findUniqueOrThrow({ where: { slug: 'training/courses' } });
  check(page.status === 'DRAFT' && !!(await db.menuItem.findFirst({ where: { pageId: page.id, parentId: section!.id } })), 'administrator creates a page (draft) and places it in the menu');
  const layout = { rows: [{ columns: [{ width: 'full', card: false, titleAz: '', titleEn: '', components: [
    { type: 'heading', textAz: 'Kurs kataloqu', textEn: 'Course catalogue', level: '2' },
    { type: 'script', src: 'https://evil.example/x.js' },
    { type: 'datagrid', entity: 'course', search: true, filters: ['format'] },
  ] }] }] };
  await submit(`/admin/pages/${page.id}`, 'name="config"', { config: JSON.stringify(layout) }, { cookie: admin });
  page = await db.page.findUniqueOrThrow({ where: { id: page.id } });
  check(page.draftConfig.includes('datagrid') && !page.draftConfig.includes('evil') && page.config === '{"rows":[]}', 'the layout is saved as a draft; unknown components are dropped; nothing is published yet');
  check((await status('/p/training/courses', viewer)) === 404 && (await status('/p/training/courses?preview=1', viewer)) === 404, 'a draft page cannot be opened by users, not even with the preview parameter');
  check((await get('/p/training/courses?preview=1', admin)).includes('Course catalogue'), 'the administrator can preview the draft');
  await submit(`/admin/pages/${page.id}`, 'name="status" value="PUBLISHED"', {}, { cookie: admin });
  page = await db.page.findUniqueOrThrow({ where: { id: page.id } });
  check(page.status === 'PUBLISHED' && page.config === page.draftConfig, 'administrator publishes the page');
  let asViewer = await get('/p/training/courses', viewer);
  check(asViewer.includes('Course catalogue') && asViewer.includes('data-entity-grid="course"') && asViewer.includes('data-dynamic-page'), 'the published page opens for a user with permission');
  check((await get('/', viewer)).includes('href="/p/training/courses"') && (await get('/', viewer)).includes('Training'), 'its menu item appears for that user');

  // --- 9, 21 · records through the generated form, with server-side validation ---------------------
  const [unitA, unitB] = (await db.orgUnit.findMany({ where: { level: 1 }, orderBy: { id: 'asc' }, take: 2 })).map((u) => u.id);
  const createForm = ['name="entity" value="course"', 'name="f_title"', '>Save<'];
  const add = (f: Record<string, string>, cookie = hr) => submit('/p/training/courses', createForm, f, { cookie, htmlCookie: hr });
  await add({ f_title: 'Excel basics', f_hours: '8', f_org_unit: String(unitA), f_format: 'online' });
  await add({ f_title: 'Safety', f_hours: '4', f_org_unit: String(unitB), f_format: 'classroom' });
  let records = (await db.entityRecord.findMany({ where: { entityId: entity!.id }, orderBy: { id: 'asc' } })).map((r) => ({ id: r.id, orgUnitId: r.orgUnitId, data: JSON.parse(r.data) }));
  check(records.length === 2 && records[0].data.cost === 400 && records[0].orgUnitId === unitA, 'HR user creates records; the formula is calculated on the server (8 × 50 = 400) and the record is tied to its unit');
  const tooMany = await add({ f_title: 'Too long', f_hours: '500', f_org_unit: String(unitA) });
  check(tooMany.body.includes('must be at most 100') && (await db.entityRecord.count({ where: { entityId: entity!.id } })) === 2, 'validation is enforced on the server');
  await submit('/p/training/courses', [`name="id" value="${records[0].id}"`, 'name="f_title"', '>Save<'], { f_hours: '10' }, { cookie: hr });
  check(JSON.parse((await db.entityRecord.findUniqueOrThrow({ where: { id: records[0].id } })).data).cost === 500, 'HR user edits a record (cost recalculated to 500)');
  asViewer = await get('/p/training/courses', viewer);
  const asHr = await get('/p/training/courses', hr);
  check(asViewer.includes('>View<') && !asViewer.includes('>Add<') && !asViewer.includes('>Edit<') && !asViewer.includes('>Delete<') && asHr.includes('>Add<') && asHr.includes('>Edit<') && asHr.includes('>Delete<'),
    'a view-only user gets View but no Add / Edit / Delete buttons; the HR user gets them');
  const replay = await add({ f_title: 'By viewer', f_hours: '2', f_org_unit: String(unitA) }, viewer);
  check(replay.body.includes('You do not have permission') && (await db.entityRecord.count({ where: { entityId: entity!.id } })) === 2, 'and replaying the create form as that user is refused by the server');

  // --- 13, 14, 19 · access matrix: user override and role level ------------------------------------------
  const matrix = (subject: string, f: Record<string, string>, omit: string[] = []) => submit(`/admin/access?${subject}`, 'name="subjectKey"', f, { cookie: admin, omit });
  await matrix(`user=${viewerUser.id}`, { 'g|entity:course|CREATE': 'allow' });
  await add({ f_title: 'By viewer', f_hours: '2', f_org_unit: String(unitA) }, viewer);
  check((await db.entityRecord.count({ where: { entityId: entity!.id } })) === 3, 'a user-specific grant (Create on the entity) overrides the role');
  await matrix(`user=${viewerUser.id}`, { 'g|entity:course|CREATE': 'inherit', 'g|module:training|VIEW': 'deny' });
  check((await status('/p/training/courses', viewer)) === 307 && (await status('/e/course', viewer)) === 307, 'a user-specific deny closes the page and the entity screen (direct URL refused)');
  check(!(await get('/', viewer)).includes('Training') && (await get('/', hr)).includes('Training'), 'the menu section disappears for that user only');
  check((await status('/api/records/export?entity=course', viewer)) === 403, 'and the export is refused');
  await matrix(`user=${viewerUser.id}`, { 'g|module:training|VIEW': 'inherit' });
  await matrix('role=VIEWER', {}, ['g|module:training|VIEW']);
  check((await status('/p/training/courses', viewer)) === 307 && (await status('/p/training/courses', hr)) === 200, 'role-level permission: unticking View for the Viewer role closes the page for that role');
  await matrix('role=VIEWER', { 'g|module:training|VIEW': 'allow' });
  check((await status('/p/training/courses', viewer)) === 200, 'ticking it again restores access');
  const plog = await db.auditLog.findMany({ where: { entity: { startsWith: 'Permission' } } });
  check(plog.some((l) => l.field === 'module:training VIEW' && l.oldValue === 'inherit' && l.newValue === 'deny') && plog.filter((l) => !/^(B1|G1|G2):/.test(l.description ?? '')) /* setup rows: B1 core split, G1 competency rights (2026-10-30) */.every((l) => l.userName === 'Administrator'), 'permission changes are in the audit log');

  // built-in grading screens obey the same matrix
  await matrix(`user=${viewerUser.id}`, { 'g|module:grading|VIEW': 'deny' });
  const noGrading = await get('/', viewer);
  // since B1 the positions are Core HR data with their own right: only the grading screens close
  check((await status('/grading', viewer)) === 307 && (await status('/evaluation', viewer)) === 307 && !noGrading.includes('href="/evaluation"') && (await status('/positions', viewer)) === 200 && noGrading.includes('data-dashboard-core') && !noGrading.includes('data-dash-grading'), 'Grading can be withdrawn from a user: grading screens refuse, the menu items and the grading section of the dashboard disappear; positions and the HR overview stay (own rights)');
  check((await status('/api/export?type=grading', viewer)) === 403, 'and the grading export is refused');
  await matrix(`user=${viewerUser.id}`, { 'g|module:grading|VIEW': 'inherit' });
  check((await status('/positions', viewer)) === 200, 'restoring the permission restores access');

  // --- 15, 16, 17 · organisational scope on configurable data --------------------------------------
  const sm = await db.user.create({ data: { email: 'sm.platform@grading.local', name: 'SM Platform', role: 'STRUCTURE_MANAGER', passwordHash: (await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } })).passwordHash } });
  await db.userStructureAccess.create({ data: { userId: sm.id, orgUnitId: unitA, includeChildren: true } });
  await db.permissionGrant.createMany({ data: ['VIEW', 'EXPORT'].map((action) => ({ subjectType: 'ROLE', subjectKey: 'STRUCTURE_MANAGER', resource: 'module:training', action })) }).catch(() => undefined);
  const smCookie = await signIn('sm.platform@grading.local', 'Viewer#2026');
  const smPage = await get('/p/training/courses', smCookie);
  check(smPage.includes('Excel basics') && !smPage.includes('Safety') && smPage.includes('Access scope:'), 'Structure Manager sees only the records of their structure on a dynamic page');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await (await fetch(`${BASE}/api/records/export?entity=course`, { headers: { cookie: smCookie } })).arrayBuffer());
  const exported: string[] = [];
  wb.worksheets[0].eachRow((row, n) => { if (n > 1) exported.push(String(row.getCell(2).value)); });
  check(exported.includes('Excel basics') && !exported.includes('Safety'), 'the export contains only records inside the scope');
  records = (await db.entityRecord.findMany({ where: { entityId: entity!.id }, orderBy: { id: 'asc' } })).map((r) => ({ id: r.id, orgUnitId: r.orgUnitId, data: JSON.parse(r.data) }));
  const outside = records.find((r) => r.orgUnitId === unitB)!;
  const smEdit = await submit('/p/training/courses', [`name="id" value="${outside.id}"`, 'name="f_title"', '>Save<'], { f_title: 'Changed by SM' }, { cookie: smCookie, htmlCookie: hr });
  check(/do not have permission|not found/i.test(smEdit.body) && JSON.parse((await db.entityRecord.findUniqueOrThrow({ where: { id: outside.id } })).data).title === 'Safety', 'a record outside the hierarchy cannot be changed by replaying a form');
  check((await status('/admin/menu', smCookie)) === 307 && (await status('/positions', smCookie)) === 200, 'Structure Manager keeps the existing restrictions (no Admin Panel) and scoped grading access');
  // the account has audit history (sign-ins): it is deactivated, never deleted — the database refuses the delete
  await db.userStructureAccess.deleteMany({ where: { userId: sm.id } });
  await db.user.update({ where: { id: sm.id }, data: { active: false } });

  // --- 18 · AZ / EN on dynamic pages -------------------------------------------------------------------
  await db.user.update({ where: { id: viewerUser.id }, data: { locale: 'az' } });
  const az = await get('/p/training/courses', viewer);
  check(az.includes('Kurslar') && az.includes('Kurs kataloqu') && az.includes('Kursun adı') && az.includes('Təlim') && az.includes('Onlayn'), 'AZ: page title, heading, field labels, option labels and menu are Azerbaijani');
  await db.user.update({ where: { id: viewerUser.id }, data: { locale: 'en' } });
  const en = await get('/p/training/courses', viewer);
  check(en.includes('Courses') && en.includes('Course catalogue') && en.includes('Course title') && en.includes('Online'), 'EN: the same page in English');

  // --- 19 (branding) -----------------------------------------------------------------------------------
  await saveBranding({ colors: { primaryColor: '#a22a2c', buttonColor: '#0a7a3d' } }, { name: 'Platform check' });
  const branded = await get('/p/training/courses', hr);
  check(branded.includes('--color-primary:#a22a2c') && branded.includes('--color-button:#0a7a3d') && branded.includes('btn-primary') && branded.includes('class="tbl"'), 'branding applies to dynamic pages: same theme variables, same button and table styles');
  await resetBranding({ name: 'Platform check' });

  // --- delete / archive rules, unpublish, module deactivation ------------------------------------------------
  const delRec = records.find((r) => r.data.title === 'By viewer')!;
  await submit('/p/training/courses', [`value="${delRec.id}"`, 'This cannot be undone.'], {}, { cookie: hr });
  check(!(await db.entityRecord.findUnique({ where: { id: delRec.id } })), 'HR user deletes a record');
  const delEntity = await submit(editor, [`name="id" value="${entity!.id}"`, 'This cannot be undone.'], {}, { cookie: admin });
  check(delEntity.body.includes('cannot be deleted') && !!(await db.entity.findUnique({ where: { id: entity!.id } })), 'an entity with records cannot be deleted (deactivate instead)');
  const delModule = await submit('/admin/modules', [`name="id" value="${mod!.id}"`, 'This cannot be undone.'], {}, { cookie: admin });
  check(delModule.body.includes('cannot be deleted') && !!(await db.module.findUnique({ where: { id: mod!.id } })), 'a module with pages and entities cannot be deleted (deactivate instead)');
  await submit(`/admin/pages/${page.id}`, 'name="status" value="DRAFT"', {}, { cookie: admin });
  check((await status('/p/training/courses', hr)) === 404 && !(await get('/', hr)).includes('href="/p/training/courses"'), 'unpublishing closes the page and removes it from the menu');
  await submit(`/admin/pages/${page.id}`, 'name="status" value="PUBLISHED"', {}, { cookie: admin });
  await submit('/admin/modules', [`name="id" value="${mod!.id}"`, 'Deactivate'], {}, { cookie: admin });
  check(!(await db.module.findUniqueOrThrow({ where: { id: mod!.id } })).active && (await status('/p/training/courses', hr)) === 404 && !(await get('/', hr)).includes('Training'), 'deactivating a module closes its pages and menu for everyone');
  const hrAdmin = await submit('/admin/menu', ['name="titleAz"', 'name="type"'], { type: 'SECTION', titleAz: 'x', titleEn: 'By HR' }, { cookie: hr, htmlCookie: admin });
  check(hrAdmin.body.includes('Your role is not allowed') && !(await db.menuItem.findFirst({ where: { titleEn: 'By HR' } })), 'configuration is administrator-only: an HR user replaying an admin form is refused');

  // --- 22 · audit of configuration; grading untouched ---------------------------------------------------
  const audited = new Set((await db.auditLog.findMany({ where: { userName: 'Administrator' }, select: { entity: true } })).map((l) => l.entity.split(' · ')[0]));
  check(['Module', 'Menu item', 'Entity', 'Field', 'Page', 'Permission'].every((e) => audited.has(e)), 'module, menu, entity, field, page and permission changes are all in the audit log');
  check(!!(await db.auditLog.findFirst({ where: { entity: 'Page', action: 'PUBLISH' } })), 'publishing is recorded');
  const gradingAfter = (await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => r.breakdown + r.grade + r.salaryMid).join('|');
  check(gradingAfter === gradingBefore, 'stored grading results are unchanged by everything above');
  await finish('platform');
}

main().catch(async (e) => { console.error(e); await db.$disconnect(); process.exit(1); });
