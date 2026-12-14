// HTTP part of the empty-database acceptance test (started by scripts/db/test-empty.ts): everything
// through the real pages and forms of a freshly set-up installation.

import ExcelJS from 'exceljs';
import { db } from '@/server/db';
import { assertTarget, check, finish, get, signIn, status, submit } from './http-harness';

const strip = (s: string) => s.replace(/<!-- -->/g, '');

async function workbook(name: string, rows: (string | number)[][]): Promise<File> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Import');
  rows.forEach((r) => ws.addRow(r));
  return new File([new Uint8Array(await wb.xlsx.writeBuffer())], name, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/** Upload → preview → confirm, as a user would; returns the import job and the preview page. */
async function importFile(cookie: string, type: string, name: string, rows: (string | number)[][]) {
  await submit('/import', 'name="file"', { type, mode: 'SKIP', file: await workbook(name, rows) }, { cookie });
  const job = await db.importRun.findFirstOrThrow({ where: { fileName: name }, orderBy: { id: 'desc' } });
  const preview = await get(`/import/${job.id}`, cookie);
  await submit(`/import/${job.id}`, 'Confirm import', {}, { cookie });
  return { job: await db.importRun.findUniqueOrThrow({ where: { id: job.id } }), preview };
}

async function main() {
  await assertTarget();
  const roles = await db.role.findMany({ where: { system: true } });
  check(['ADMIN', 'HR', 'VIEWER', 'STRUCTURE_MANAGER'].every((c) => roles.some((r) => r.code === c)), 'system roles exist');
  check(await db.position.count() === 0 && await db.employee.count() === 0 && await db.orgUnit.count() === 0, 'no customer data was seeded (units, positions, employees are imported)');

  check((await status('/login', '')) === 200, 'the login page opens');
  const owner = await signIn('owner@acceptance.test', 'Owner#Acceptance-2026');
  const admin = await signIn('admin@acceptance.test', 'Admin#Acceptance-2026');
  check(owner.length > 40 && admin.length > 40, 'the Platform Owner and the Company Administrator from the setup sign in');
  check((await status('/platform', owner)) === 200, 'the Platform Owner area works');
  for (const page of ['/', '/core/employees', '/core/data-quality', '/positions', '/structures', '/grading', '/grade-structure', '/salary-structure', '/admin', '/admin/lookups', '/admin/users', '/audit', '/import']) {
    check((await status(page, admin)) === 200, `page ${page} works`);
  }
  // the dashboard of a company with nothing yet: real zeros and empty states, no sample data, no grading figures
  const dash = (await get('/', admin)).replace(/<!-- -->/g, '');
  check(['employees', 'positions', 'headcount', 'units'].every((k) => new RegExp(`data-dash="${k}">0<`).test(dash)) && dash.includes('data-dash-grading="none"') && dash.includes('data-header-period="none"'),
    'empty company: the dashboard shows 0 employees, positions, headcount and units, and the grading section without a period');

  // 0 · unit types are company master data (B4.1): added on the Lookups page before the structure is
  //     imported — the structure import uses existing types only and never creates one
  await submit('/import', 'name="file"', { type: 'units', mode: 'SKIP', file: await workbook('NoTypes.xlsx', [['Unit code', 'Name', 'Type', 'Level'], ['X-1', 'Before the types', 'Departament', 1]]) }, { cookie: admin });
  const noTypeJob = await db.importRun.findFirstOrThrow({ where: { fileName: 'NoTypes.xlsx' }, orderBy: { id: 'desc' } });
  const noType = { preview: await get(`/import/${noTypeJob.id}`, admin) };
  check(noType.preview.includes('UNIT_TYPE_NOT_FOUND') && (await db.orgUnit.count()) === 0 && (await db.organisationalUnitType.count()) === 0, 'without unit types the structure import refuses the row and creates no type (UNIT_TYPE_NOT_FOUND)');
  for (const [code, en] of [['Departament', 'Department'], ['Şöbə', 'Division'], ['Bölmə', 'Section']]) {
    await submit('/admin/lookups?tab=unit-types', ['name="code"', 'name="nameEn"'], { code, nameAz: code, nameEn: en }, { cookie: admin });
  }
  check((await db.organisationalUnitType.count()) === 3, 'the administrator adds the unit types on the Lookups page');

  // 1 · structure
  const units = await importFile(admin, 'units', 'Structure.xlsx', [
    ['Unit code', 'Name', 'Type', 'Level', 'Parent unit code'],
    ['FIN-DEP', 'Maliyyə departamenti', 'Departament', 1, ''],
    ['FIN-ACC', 'Mühasibatlıq şöbəsi', 'Şöbə', 2, 'FIN-DEP'],
    ['HR-SUB', 'Kadrlar bölməsi', 'Bölmə', 3, 'HR-DEP'],
  ]);
  check(units.job.status === 'COMPLETED' && units.job.rowsCreated === 2 && units.job.rowsFailed === 1, `structure import: 2 units created, the unit with an unknown parent rejected (${units.job.rowsCreated}/${units.job.rowsFailed})`);
  const acc = await db.orgUnit.findFirst({ where: { code: 'FIN-ACC' }, include: { parent: true } });
  check(acc?.parent?.code === 'FIN-DEP', 'the hierarchy is stored by foreign key');

  // 2 · positions: their PCODE is issued automatically, only on a coded structure path (B4.4/B4.5).
  //     Everything below goes through the screens, as the administrator does it — nothing is written
  //     into the coding fields directly.
  const staged = async (name: string, rows: (string | number)[][]) => {
    await submit('/import', 'name="file"', { type: 'positions', mode: 'SKIP', file: await workbook(name, rows) }, { cookie: admin });
    const job = await db.importRun.findFirstOrThrow({ where: { fileName: name }, orderBy: { id: 'desc' } });
    return { job, preview: await get(`/import/${job.id}`, admin) };
  };
  const head = ['External key', 'Position title', 'Organisational unit code', 'Headcount', 'Current budget'];
  const first = await staged('Positions.xlsx', [head, ['V-FIN100', 'Baş mühasib', 'FIN-ACC', 1, 2500], ['V-FIN200', 'Analitik', 'NO-SUCH-UNIT', 1, 1800]]);
  check(first.preview.includes('UNIT_NOT_FOUND'), 'a position whose unit does not exist is rejected (UNIT_NOT_FOUND)');
  check(first.preview.includes('PCODE_NOT_AVAILABLE') && first.preview.includes('no coding scheme') && first.preview.includes('data-import-fix-first'), 'without structure coding no PCODE can be issued: the preview says what is missing; nothing can be confirmed');
  await submit(`/import/${first.job.id}`, 'Cancel import', {}, { cookie: admin });
  check((await db.position.count()) === 0 && (await db.orgUnit.count()) === 2, 'no position and no unit were created');
  // a second, independent branch that will stay without a decision
  const deptType = await db.organisationalUnitType.findFirstOrThrow({ where: { code: 'Departament' } });
  await submit('/structures', 'name="level"', { name: 'Kadrlar departamenti', unitTypeId: String(deptType.id), level: '1', parentId: '' }, { cookie: admin });
  const hrDep = await db.orgUnit.findFirstOrThrow({ where: { name: 'Kadrlar departamenti' } });
  // structure coding on its page: scheme → draft → a decision per unit of the FIN branch → apply that branch
  const coding = '/structures/coding';
  await submit(coding, 'Prepare the approved scheme', {}, { cookie: admin });
  await submit(coding, 'Start a draft', {}, { cookie: admin });
  const level = async (code: string) => (await db.codeSegment.findFirstOrThrow({ where: { code } })).id;
  const finDep = await db.orgUnit.findFirstOrThrow({ where: { code: 'FIN-DEP' } });
  await submit(coding, [`name="unitId" value="${finDep.id}"`, 'name="decision"'], { decision: String(await level('DD')) }, { cookie: admin });
  await submit(coding, [`name="unitId" value="${acc!.id}"`, 'name="decision"'], { decision: String(await level('SS')) }, { cookie: admin });
  const branches = strip(await get(coding, admin));
  check(branches.includes(`data-branch="${finDep.id}" data-branch-state="ready"`) && branches.includes(`data-branch="${hrDep.id}" data-branch-state="blocked"`) && branches.includes('no coding level is chosen for the top unit of this branch'), 'the FIN branch is ready; the other branch is shown as blocked, with the reason');
  await submit(coding, [`name="unitId" value="${finDep.id}"`, 'Apply this branch'], {}, { cookie: admin });
  const codedDep = await db.orgUnit.findUniqueOrThrow({ where: { id: finDep.id } }), codedAcc = await db.orgUnit.findUniqueOrThrow({ where: { id: acc!.id } });
  check(codedDep.segmentCode === '01' && codedAcc.segmentCode === '01' && (await db.orgUnit.findUniqueOrThrow({ where: { id: hrDep.id } })).segmentCode === null, 'the administrator applies the FIN branch: FIN-DEP DD 01, FIN-ACC SS 01; the other branch stays as it is');
  await submit(coding, 'Switch on automatic PCODE', {}, { cookie: admin });
  check((await db.codeScheme.findFirstOrThrow()).enabled, 'the administrator switches automatic PCODE on (not every unit has to be coded)');
  // the form: a coded path gets a code, a path that is not coded is refused with the reason
  const formPage = await get('/positions/new', admin);
  check(/code\\?":\\?"0001010000001/.test(formPage) && formPage.includes('data-pcode-preview') && !formPage.includes('name="pcode"'), 'the new-position form shows the preview 00 | 01 | 01 | 00 | 00 | 001 for FIN-ACC, with no Pcode field');
  await submit('/positions/new', 'name="headcount"', { title: 'Mühasib', headcount: '1', unit1Id: String(finDep.id), unit2Id: String(acc!.id) }, { cookie: admin });
  const formMade = await db.position.findFirstOrThrow({ where: { title: 'Mühasib' } });
  check(formMade.pcode === '0001010000001', `a position created on the form gets its code from the server (${formMade.pcode})`);
  const refusedForm = await submit('/positions/new', 'name="headcount"', { title: 'Kadr mütəxəssisi', headcount: '1', unit1Id: String(hrDep.id) }, { cookie: admin });
  check(refusedForm.body.includes('have no coding level yet') && !(await db.position.findFirst({ where: { title: 'Kadr mütəxəssisi' } })), 'a position on the branch that is not coded is refused, with the unit named');
  // Excel: new positions coded in the order of the rows, per prefix (ACC, DEP, ACC)
  const second = await staged('Positions-fixed.xlsx', [head, ['V-FIN100', 'Baş mühasib', 'FIN-ACC', 1, 2500], ['V-FIN300', 'Maliyyə direktoru', 'FIN-DEP', 1, 4000], ['V-FIN101', 'Kassir', 'FIN-ACC', 1, 1200]]);
  check(second.preview.includes('data-pcode-preview="0001010000002"') && second.preview.includes('data-pcode-preview="0001000000001"') && second.preview.includes('data-pcode-preview="0001010000003"'), 'the import preview shows the codes in row order, per prefix (not reserved)');
  await submit(`/import/${second.job.id}`, 'Confirm import', {}, { cookie: admin });
  const posJob = await db.importRun.findUniqueOrThrow({ where: { id: second.job.id } });
  check(posJob.rowsCreated === 3 && posJob.rowsFailed === 0 && (await db.orgUnit.count()) === 3, 'three positions created by the import; no unit was created on the fly');
  const byKey = async (k: string) => (await db.position.findFirstOrThrow({ where: { externalRef: k } })).pcode;
  check((await byKey('V-FIN100')) === '0001010000002' && (await byKey('V-FIN300')) === '0001000000001' && (await byKey('V-FIN101')) === '0001010000003', 'the issued codes follow the rows: 0001010000002, 0001000000001, 0001010000003');
  const fin100 = await db.position.findFirstOrThrow({ where: { externalRef: 'V-FIN100' } });
  check(fin100.orgUnitId === acc!.id && fin100.unit2Id === acc!.id && fin100.unit1Id === acc!.parentId, 'the position is linked to its unit and the unit path');

  // 3 · employees validate the position
  const emp = await importFile(admin, 'employees', 'Employees.xlsx', [
    ['Employee number', 'Last name', 'First name', 'Hire date', 'Position code (Pcode)'],
    ['1001', 'Məmmədova', 'Aysel', '2026-01-15', fin100.pcode],
    ['1002', 'Əliyev', 'Rəşad', '2026-01-15', 'HR001'],
  ]);
  check(emp.preview.includes('Position not found: HR001') && emp.preview.includes('POSITION_NOT_FOUND'), 'an employee whose position does not exist is rejected (HR001)');
  check(emp.job.rowsCreated === 1 && emp.job.rowsFailed === 1 && !(await db.position.findFirst({ where: { pcode: 'HR001' } })), 'one employee created; position HR001 was NOT created');
  const a = await db.employeeAssignment.findFirst({ where: { employee: { employeeNo: '1001' } } });
  check(a?.positionId === fin100.id && a.status === 'ACTIVE', 'the employee got the position as current assignment');
  check((await db.user.count({ where: { platformOwner: false } })) === 1, 'importing employees created no login account (licence unchanged)');

  // 4 · grading works on the default methodology
  const version = await db.modelVersion.findFirstOrThrow({ where: { status: 'ACTIVE' }, include: { factors: { where: { kind: 'INDICATOR', sourceType: 'ANSWER', active: true }, include: { options: { where: { active: true }, orderBy: { sortOrder: 'asc' } } } } } });
  const answered = version.factors.filter((f) => f.options.length);
  const refusedAnswers = await submit('/import', 'name="file"', { type: 'assessments', mode: 'SKIP', file: await workbook('NoPeriod.xlsx', [['Pcode', answered[0].name], [fin100.pcode, answered[0].options[0].label]]) }, { cookie: admin });
  check(/no active evaluation period/i.test(strip(refusedAnswers.body)), 'without an active evaluation period answers are not imported (the reason is shown)');
  await submit('/grading/periods', 'name="startDate"', { name: 'Qəbul dövrü', startDate: '2026-01-01', endDate: '2026-12-31' }, { cookie: admin });
  const period = await db.evaluationPeriod.findFirstOrThrow({ where: { name: 'Qəbul dövrü' } });
  await submit('/grading/periods', [`name="id" value="${period.id}"`, 'name="modelVersionId"'], { modelVersionId: String(version.id) }, { cookie: admin });
  check((await db.evaluationPeriod.findUniqueOrThrow({ where: { id: period.id } })).status === 'ACTIVE', 'the administrator creates an evaluation period with its dates and activates it with the methodology version');
  const ans = await importFile(admin, 'assessments', 'Answers.xlsx', [['Pcode', ...answered.map((f) => f.name)], [fin100.pcode, ...answered.map((f) => f.options[0].label)]]);
  const result = await db.assessmentResult.findFirst({ where: { assessment: { positionId: fin100.id, periodId: period.id } } });
  check(ans.job.status === 'COMPLETED' && !!result && result.grade !== null && Number(result.totalScore) > 0, `grading calculated a score and grade (${result?.totalScore} → grade ${result?.grade})`);
  check((await status(`/grading/${result ? (await db.assessment.findFirstOrThrow({ where: { positionId: fin100.id } })).id : 0}`, admin)) === 200, 'the grading result page opens');

  // 5 · audit
  const imports = await db.auditLog.count({ where: { action: 'IMPORT' } });
  check(imports === 4 && (await db.auditLog.count({ where: { action: 'LOGIN' } })) >= 2, 'imports and sign-ins are in the audit trail');
  await finish('empty-database');
}

main().catch(async (e) => { console.error(e); await db.$disconnect(); process.exit(1); });
