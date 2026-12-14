// Drives the Excel import through the real pages and forms, on the isolated database copy:
// upload → preview → confirm → history, the error report and template downloads, and the refusals
// for roles without the import permission. Run with "npm run check:import".

import ExcelJS from 'exceljs';
import { db } from '@/server/db';
import { hashPassword } from '@/server/auth';
import { assertTarget, BASE, check, finish, get, signIn, status, submit } from './http-harness';
// on the isolated copy only: stands in for the structure map that cannot be applied in the application yet
import { enableTestCoding } from '../tests/helpers/coding';

async function workbook(rows: (string | number)[][]): Promise<File> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Import');
  rows.forEach((r) => ws.addRow(r));
  return new File([new Uint8Array(await wb.xlsx.writeBuffer())], 'check-positions.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
const grading = async () => (await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => `${r.assessmentId}|${r.totalScore}|${r.grade}`).join('\n');
const methodology = async () => JSON.stringify([await db.modelVersion.findMany({ orderBy: { id: 'asc' } }), await db.factor.findMany({ orderBy: { id: 'asc' } }), await db.parameter.findMany({ orderBy: { id: 'asc' } }), await db.formula.findMany({ orderBy: { id: 'asc' } })]);

async function main() {
  await assertTarget();
  await db.user.updateMany({ data: { locale: 'en' } });
  const unit = await db.orgUnit.findFirstOrThrow({ where: { level: 1 } });
  await db.user.upsert({ where: { email: 'import.sm@grading.local' }, update: {}, create: { email: 'import.sm@grading.local', name: 'Import SM', role: 'STRUCTURE_MANAGER', passwordHash: await hashPassword('Import#Check1'), structureAccess: { create: { orgUnitId: unit.id } } } });
  const hr = await signIn('hr@grading.local', 'HrUser#2026'), viewer = await signIn('viewer@grading.local', 'Viewer#2026'), sm = await signIn('import.sm@grading.local', 'Import#Check1');
  check(hr.length > 40 && viewer.length > 40 && sm.length > 40, 'HR user, viewer and structure manager sign in');
  const before = { grading: await grading(), methodology: await methodology(), positions: await db.position.count(), runs: await db.importRun.count() };

  // --- page, templates ---------------------------------------------------------------------------
  const page = await get('/import', hr);
  check(page.includes('Data import') && page.includes('Excel import does not change the grading rules') && page.includes('Download template'), 'HR opens the import page with the methodology warning and the templates');
  for (const type of ['positions', 'units', 'headcount', 'assessments']) {
    const res = await fetch(`${BASE}/api/import/template?type=${type}`, { headers: { cookie: hr } });
    check(res.status === 200 && (await res.arrayBuffer()).byteLength > 2000, `template download: ${type}`);
  }

  // --- refusals: page, template and a replayed upload ---------------------------------------------
  for (const [name, cookie] of [['viewer', viewer], ['structure manager', sm]] as const) {
    check((await status('/import', cookie)) === 307, `${name} is refused the import page`);
    check((await status('/import/history', cookie)) === 307, `${name} is refused the import history`);
    check((await fetch(`${BASE}/api/import/template?type=positions`, { headers: { cookie } })).status === 403, `${name} is refused a template`);
    const menu = await get('/', cookie);
    check(!menu.includes('href="/import"'), `${name} does not see the import menu item`);
    // the form of an HR session, posted with this user's session
    const replay = await submit('/import', 'name="file"', { type: 'positions', mode: 'SKIP', file: await workbook([['Pcode', 'Position title', 'Structure 1 — name'], ['CHK-DENIED', 'Denied', 'Check unit']]) }, { cookie, htmlCookie: hr });
    check(replay.body.includes('not allowed') || replay.body.includes('permission') || replay.res.status === 307 || replay.res.status === 303, `${name} cannot upload by replaying the form`);
  }
  check((await db.importRun.count()) === before.runs && (await db.position.count({ where: { pcode: 'CHK-DENIED' } })) === 0, 'the refused uploads created nothing');

  // --- upload → preview --------------------------------------------------------------------------
  const existing = await db.position.findFirstOrThrow({ where: { active: true } });
  // a position import never creates units: the unit is there first (normally via the units import)
  const checkUnit = await db.orgUnit.create({ data: { name: 'Check import unit', type: 'Departament', level: 1 } });
  // with its code and type reference, as the application creates units (keeps the text/ID check clean)
  await (await import('@/core/units')).syncUnitCore(db, checkUnit.id);
  // B4.5: new positions get an automatic PCODE; the rows carry an external key instead
  await enableTestCoding(db);
  const head = ['Pcode', 'Xarici açar', 'Vəzifə adı', 'Struktur', 'Struktur 1 növ', 'İşçi sayı', 'Cari büdcə', 'Qeyd'];
  const file = await workbook([
    head,
    ['', 'CHK-IMP-1', 'Check analyst', 'Check import unit', 'Departament', 2, 2400, 'a'],
    ['', 'CHK-IMP-2', 'Check clerk', 'Check import unit', 'Departament', 1, 900, 'b'],
    ['', 'CHK-IMP-3', '', 'Check import unit', 'Departament', 1, 500, 'missing title'],
    ['', 'CHK-IMP-4', 'Check bad number', 'Check import unit', 'Departament', 'two', 500, 'bad headcount'],
    [existing.pcode, '', 'Already there', 'Check import unit', 'Departament', 1, 1, 'existing'],
  ]);
  const up = await submit('/import', 'name="file"', { type: 'positions', mode: 'SKIP', file }, { cookie: hr });
  const run = await db.importRun.findFirst({ orderBy: { id: 'desc' } });
  check(!!run && run.status === 'PREVIEW' && run.rowsRead === 5 && (up.res.status === 303 || up.res.status === 307 || up.body.includes(`/import/${run?.id}`)), 'upload stages the file and opens the preview');
  check((await db.position.count()) === before.positions, 'nothing is saved before confirmation');
  const preview = await get(`/import/${run!.id}`, hr);
  check(preview.includes('Import preview') && preview.includes('Column mapping') && preview.includes('Check analyst'), 'preview shows the mapping and the first rows');
  check(preview.includes('Required field') && preview.includes('Must be a whole number, 0 or more') && preview.includes('Already exists — skipped'), 'validation lists the errors and the skipped duplicate');
  check(preview.includes('Qeyd') && preview.includes('Columns of the file that are not used'), 'unmatched columns are reported');
  const report = await fetch(`${BASE}/api/import/${run!.id}/report`, { headers: { cookie: hr } });
  const rep = new ExcelJS.Workbook(); await rep.xlsx.load(await report.arrayBuffer());
  const repRows: string[] = []; rep.worksheets[0].eachRow((r) => repRows.push((r.values as unknown[]).slice(1).join(' | ')));
  check(report.status === 200 && repRows.some((r) => r.startsWith('4 | ') && r.includes('Required field')), 'error report download: row, field, value, reason');
  check((await status(`/import/${run!.id}`, viewer)) === 307 && (await fetch(`${BASE}/api/import/${run!.id}/report`, { headers: { cookie: viewer } })).status === 403, 'another role cannot open the staged import or its report');

  // --- all-or-nothing for new positions, then confirm -------------------------------------------
  check(preview.includes('data-import-autocode') && preview.includes('data-import-fix-first') && !preview.includes('Confirm import</button>') && /data-pcode-preview="\d{13}"/.test(preview), 'B4.5: a file that creates positions shows the PCODE preview, is all-or-nothing and asks to fix the errors first');
  await submit(`/import/${run!.id}`, 'Cancel import', {}, { cookie: hr });
  const fixed = await workbook([head,
    ['', 'CHK-IMP-1', 'Check analyst', 'Check import unit', 'Departament', 2, 2400, 'a'],
    ['', 'CHK-IMP-2', 'Check clerk', 'Check import unit', 'Departament', 1, 900, 'b'],
    [existing.pcode, '', 'Already there', 'Check import unit', 'Departament', 1, 1, 'existing'],
  ]);
  await submit('/import', 'name="file"', { type: 'positions', mode: 'SKIP', file: fixed }, { cookie: hr });
  const good = await db.importRun.findFirstOrThrow({ orderBy: { id: 'desc' } });
  const confirmReplay = await submit(`/import/${good.id}`, 'Confirm import', {}, { cookie: viewer, htmlCookie: hr });
  check((await db.importRun.findUniqueOrThrow({ where: { id: good.id } })).status === 'PREVIEW' && (await db.position.count()) === before.positions, `a viewer replaying the confirmation changes nothing (${confirmReplay.res.status})`);
  await submit(`/import/${good.id}`, 'Confirm import', {}, { cookie: hr });
  const done = await db.importRun.findUniqueOrThrow({ where: { id: good.id } });
  check(done.status === 'COMPLETED' && done.rowsCreated === 2 && done.rowsSkipped === 1 && done.rowsFailed === 0 && done.staged === null, `import summary: 3 read, ${done.rowsCreated} created, ${done.rowsSkipped} skipped, ${done.rowsFailed} failed`);
  const made = await db.position.findMany({ where: { externalRef: { in: ['CHK-IMP-1', 'CHK-IMP-2'] } }, orderBy: { id: 'asc' } });
  check(made.length === 2 && made.every((x) => /^\d{13}$/.test(x.pcode)) && Number(made[1].pcode.slice(10)) === Number(made[0].pcode.slice(10)) + 1 && (await db.position.count({ where: { externalRef: { in: ['CHK-IMP-3', 'CHK-IMP-4'] } } })) === 0, `the rows got consecutive automatic codes in file order (${made.map((x) => x.pcode).join(', ')})`);
  check((await db.position.findUniqueOrThrow({ where: { id: existing.id } })).title === existing.title, 'the existing position was not overwritten');
  const log = await db.auditLog.findFirst({ where: { action: 'IMPORT' }, orderBy: { id: 'desc' } });
  check(!!log && log.userName === 'HR User' && log.entityLabel === 'check-positions.xlsx' && log.newValue === 'read 3, created 2, updated 0, skipped 1, failed 0' && !JSON.stringify(log).includes('Check analyst'), 'the import is audited with counts and without file content');
  check((await grading()) === before.grading, 'stored grading results of the evaluated positions are unchanged');
  check((await methodology()) === before.methodology, 'model versions, factors, parameters and formulas are unchanged');
  const summary = await get(`/import/${good.id}`, hr), history = await get('/import/history', hr);
  check(summary.includes('The import is finished') && summary.includes('data-import-codes') && made.every((x) => summary.includes(x.pcode)) && history.includes('check-positions.xlsx') && history.includes('Completed'), 'summary page lists the codes actually issued; import history shows the result');
  // the same file again: the external keys find the positions — nothing is created twice
  await submit('/import', 'name="file"', { type: 'positions', mode: 'SKIP', file: fixed }, { cookie: hr });
  const again = await db.importRun.findFirstOrThrow({ orderBy: { id: 'desc' } });
  const againPage = await get(`/import/${again.id}`, hr);
  check(againPage.includes('Already exists — skipped') && !againPage.includes('data-import-autocode'), 'B4.5: importing the same file again finds the positions by their external key and creates none');
  await submit(`/import/${again.id}`, 'Cancel import', {}, { cookie: hr });

  // --- cancel ----------------------------------------------------------------------------------
  await submit('/import', 'name="file"', { type: 'positions', mode: 'SKIP', file: await workbook([['Pcode', 'Position title', 'Structure 1 — name'], ['CHK-CANCEL', 'Cancelled', 'Check import unit']]) }, { cookie: hr });
  const second = await db.importRun.findFirstOrThrow({ orderBy: { id: 'desc' } });
  await submit(`/import/${second.id}`, 'Cancel import', {}, { cookie: hr });
  const cancelled = await db.importRun.findUniqueOrThrow({ where: { id: second.id } });
  check(cancelled.status === 'CANCELLED' && cancelled.staged === null && (await db.position.count({ where: { pcode: 'CHK-CANCEL' } })) === 0, 'a cancelled import saves nothing');

  // --- dependencies: nothing is created on the fly ----------------------------------------------
  const unitsBefore = await db.orgUnit.count();
  await submit('/import', 'name="file"', { type: 'positions', mode: 'SKIP', file: await workbook([['External key', 'Position title', 'Structure 1 — name'], ['CHK-NOUNIT', 'No unit', 'Unit that does not exist']]) }, { cookie: hr });
  const noUnit = await db.importRun.findFirstOrThrow({ orderBy: { id: 'desc' } });
  const noUnitPage = await get('/import/' + noUnit.id, hr);
  check(noUnitPage.includes('Organisational unit not found') && noUnitPage.includes('UNIT_NOT_FOUND') && !noUnitPage.includes('Confirm import</button>'), 'a position whose unit does not exist is an error (UNIT_NOT_FOUND); no unit is created');
  await submit('/import/' + noUnit.id, 'Cancel import', {}, { cookie: hr });
  const target = await db.position.findFirstOrThrow({ where: { active: true, orgUnitId: { not: null } } });
  await submit('/import', 'name="file"', { type: 'employees', mode: 'SKIP', file: await workbook([['Employee number', 'Last name', 'First name', 'Hire date', 'Position code (Pcode)'], ['CHK-E1', 'Check', 'One', '2026-02-01', target.pcode], ['CHK-E2', 'Check', 'Two', '2026-02-01', 'FIN009']]) }, { cookie: hr });
  const emp = await db.importRun.findFirstOrThrow({ orderBy: { id: 'desc' } });
  const empPage = await get('/import/' + emp.id, hr);
  check(empPage.includes('Position not found: FIN009') && empPage.includes('POSITION_NOT_FOUND'), 'an employee whose position does not exist (FIN009) is an error');
  await submit('/import/' + emp.id, 'Confirm import', {}, { cookie: hr });
  const empDone = await db.importRun.findUniqueOrThrow({ where: { id: emp.id } });
  check(empDone.status === 'COMPLETED' && empDone.rowsCreated === 1 && empDone.rowsFailed === 1 && (await db.employeeAssignment.count({ where: { employee: { employeeNo: 'CHK-E1' }, positionId: target.id } })) === 1 && !(await db.employee.findFirst({ where: { employeeNo: 'CHK-E2' } })), 'the valid employee is created with its assignment; the invalid one is not');
  check((await db.importRowError.count({ where: { importRunId: emp.id, errorCode: 'POSITION_NOT_FOUND' } })) === 1, 'the row error is stored with its error code');
  check((await db.orgUnit.count()) === unitsBefore && (await grading()) === before.grading, 'no unit was created and grading results are unchanged');

  // --- permission from Access Management ---------------------------------------------------------
  await db.permissionGrant.create({ data: { subjectType: 'ROLE', subjectKey: 'HR', resource: 'import:positions', action: 'CREATE', allow: false } });
  await submit('/import', 'name="file"', { type: 'positions', mode: 'SKIP', file: await workbook([['External key', 'Position title', 'Structure 1 — name'], ['CHK-NOCREATE', 'No create', 'Check import unit']]) }, { cookie: hr });
  const third = await db.importRun.findFirstOrThrow({ orderBy: { id: 'desc' } });
  const refused = await submit(`/import/${third.id}`, 'Confirm import', {}, { cookie: hr });
  check((await db.position.count({ where: { externalRef: 'CHK-NOCREATE' } })) === 0 && (await db.importRun.findUniqueOrThrow({ where: { id: third.id } })).status === 'PREVIEW', `without the Create permission the confirmation is refused on the server (${refused.res.status})`);

  await finish('import');
}

main().catch(async (e) => { console.error(e); await db.$disconnect(); process.exit(1); });
