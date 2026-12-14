// Structure archive (docs/11 step F) over HTTP, on its own isolated database copy ("npm run check:archive"): the whole
// use on the screens — employees and their assignments, a new draft, its Excel import, codes, the export, the employee
// transfer file, the activation — then the archive: the list, the date lookup, the frozen tree, the position dialog
// (loaded on demand), the Excel export, rights, scope and other companies' records, reads that write nothing. Then live
// names, PCODEs, curation and assignments change on the screens: the archive and its export do not. Run in two phases:
//   first  — business day = today (Baku): version 1 → version 2;
//   second — the check server restarted with the next day: version 2 → version 3; version 2 is archived as well and
//            version 1 is still what it was.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { createHash } from 'node:crypto';
import { db } from '@/server/db';
import { assertTarget, BASE, check, finish, get, signIn, status, submit } from './http-harness';
import { CORE_STRUCTURE, moduleRes, setGrants } from '@/platform/permissions';
import { enableTestCoding } from '../tests/helpers/coding';
import { planRecalculation } from '@/server/evaluation';

const phase = process.argv[2] === 'second' ? 'second' : 'first';
const strip = (s: string) => s.replace(/<!-- -->/g, '');
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
const baku = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baku', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const prev = (s: string) => new Date(new Date(`${s}T00:00:00Z`).getTime() - 86_400_000).toISOString().slice(0, 10);
const next = (s: string) => new Date(new Date(`${s}T00:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
const results = async () => hash((await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => `${r.totalScore}|${r.grade}|${r.salaryMid}`));
const snapshots = async () => hash(await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }));
/** Business data an archive read must never write (the audit is counted apart). */
const business = async () => hash([
  await db.orgUnit.findMany({ orderBy: { id: 'asc' } }), await db.position.findMany({ orderBy: { id: 'asc' } }), await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } }),
  await db.structureVersion.findMany({ orderBy: { id: 'asc' } }), await db.unitVersion.findMany({ orderBy: { id: 'asc' } }), await db.positionVersion.findMany({ orderBy: { id: 'asc' } }),
  await db.assignmentVersion.findMany({ orderBy: { id: 'asc' } }), await db.curationAssignment.findMany({ orderBy: { id: 'asc' } }),
]);
const state = path.join(os.tmpdir(), `nexora-archive-check-${new URL(process.env.DATABASE_URL!).pathname.slice(1)}.json`);
const timed = async <T>(label: string, f: () => Promise<T>, times: Record<string, number>) => { const t0 = Date.now(); const r = await f(); times[label] = Date.now() - t0; return r; };

async function workbook(url: string, cookie: string) {
  const res = await fetch(`${BASE}${url}`, { headers: { cookie } });
  if (res.status !== 200) return { status: res.status, wb: null as ExcelJS.Workbook | null };
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await res.arrayBuffer());
  return { status: res.status, wb };
}
/** The content of an export without the moment it was made. */
const exportContent = (wb: ExcelJS.Workbook) => wb.worksheets.map((ws) => ({ name: ws.name, rows: (ws.getSheetValues() as unknown[]).filter((r, i) => !(ws.name === wb.worksheets[0].name && i === ws.rowCount)).map((r) => JSON.stringify(r)) }));
const treeOf = (html: string) => /<table[^>]*data-archive-tree[\s\S]*?<\/table>/.exec(strip(html))?.[0] ?? '';
async function popup(versionId: number, rowId: number, cookie: string, extra = '') {
  const res = await fetch(`${BASE}/api/structure-archive/${versionId}/positions?unit=${rowId}&page=1${extra}`, { headers: { cookie } });
  return { status: res.status, body: res.status === 200 ? await res.json() as { day: string; items: { positionId: number | null; pcode: string; employees?: { employeeNo: string }[] }[]; total: number; more: boolean } : null };
}

async function first() {
  await assertTarget();
  await db.user.updateMany({ data: { locale: 'en', prefs: '{}' } });
  const D1 = baku();
  const admin = await signIn('admin@grading.local', 'Admin#2026'), hr = await signIn('hr@grading.local', 'HrUser#2026'), viewer = await signIn('viewer@grading.local', 'Viewer#2026');
  const r0 = await results(), s0 = await snapshots();

  // --- the menu, and the empty archive ------------------------------------------------------------
  const home = await get('/', admin);
  const at = (h: string) => home.indexOf(`href="${h}"`);
  check(home.split('href="/structures/archive"').length === 2 && at('/structures') < at('/structures/archive') && at('/structures/archive') < at('/positions'), 'menu: "Structure archive" under Core HR, once, right after the Organisational Structure');
  const { ensurePlatformDefaults } = await import('@/platform/defaults');
  const items0 = await db.menuItem.count({ where: { route: '/structures/archive' } });
  await ensurePlatformDefaults();
  check(items0 === 1 && (await db.menuItem.count({ where: { route: '/structures/archive' } })) === 1, 'menu: running the platform update again adds no duplicate');
  const empty = await get('/structures/archive', admin);
  check(empty.includes('data-archive-empty') && empty.includes('data-archive-active='), 'archive: nothing replaced yet — the empty state, and the active version named as the current structure');
  check(strip(await get(`/structures/archive?date=${prev(D1)}`, admin)).includes('data-archive-date-result="active"'), 'archive: before any change a day belongs to the active version — said so, not shown as an archive');

  // --- preparation on the screens: employees on positions of two coded units ----------------------
  await enableTestCoding(db); // stands in for the structure map (as in check:core)
  const coded = await db.orgUnit.findMany({ where: { companyId: 1, level: 1, segmentCode: { not: null }, homePositions: { some: {} } }, orderBy: { id: 'asc' }, include: { _count: { select: { homePositions: true } } } });
  const unitA = coded.find((u) => u._count.homePositions >= 2)!, unitB = coded.find((u) => u.id !== unitA.id)!;
  const kept = await db.position.findFirstOrThrow({ where: { orgUnitId: unitA.id }, orderBy: { id: 'asc' } });
  const keptB = await db.position.findFirstOrThrow({ where: { orgUnitId: unitB.id }, orderBy: { id: 'asc' } });
  const gone = await db.position.findFirstOrThrow({ where: { orgUnitId: unitA.id, NOT: { id: kept.id } }, orderBy: { id: 'asc' } });
  const hire = async (no: string, last: string, positionId: number) => {
    await submit('/core/employees/new', 'name="employeeNo"', { employeeNo: no, lastName: last, firstName: 'Arxiv', hireDate: '2026-01-10' }, { cookie: hr });
    const e = await db.employee.findFirstOrThrow({ where: { employeeNo: no } });
    await submit(`/core/employees/${e.id}`, ['name="positionId"', 'name="startDate"'], { positionId: String(positionId), startDate: '2026-01-10' }, { cookie: hr });
    return e;
  };
  const stay = await hire('ARC-1', 'Qalan', kept.id), stayB = await hire('ARC-2', 'Bdə', keptB.id), move = await hire('ARC-3', 'Keçən', gone.id);
  check((await db.employeeAssignment.count({ where: { employeeId: { in: [stay.id, stayB.id, move.id] }, status: 'ACTIVE', isPrimary: true } })) === 3, 'preparation: HR adds three employees and places them on positions (screens)');

  // --- version 2 on the screens: draft, Excel import, codes, export, transfer file, activation --------
  const list = '/structures/versions';
  await submit(list, 'name="from"', { name: 'HTTP archive v2', from: 'EMPTY' }, { cookie: admin });
  const v2 = await db.structureVersion.findFirstOrThrow({ where: { name: 'HTTP archive v2', status: 'DRAFT' } });
  const base = `${list}/${v2.id}`;
  await submit(base, 'name="effectiveFrom"', { name: 'HTTP archive v2', effectiveFrom: D1 }, { cookie: admin });
  const typeCode = (await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, active: true } })).code;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Import');
  ws.addRow(['Record type', 'External key', 'Existing ID', 'Action', 'Name', 'Name (EN)', 'Parent unit (external key)', 'Reports to (external key)', 'Organisational unit type', 'Coding level', 'Job family', 'Position category', 'Headcount', 'Source row number']);
  for (const r of [
    ['Unit', 'A', unitA.code, '', unitA.name, '', '', '', '', '', '', '', '', ''],
    ['Unit', 'B', unitB.code, '', unitB.name, '', 'A', '', '', 'SS', '', '', '', ''],
    ['Unit', 'N', '', '', 'Archive section', '', 'A', '', typeCode, 'SS', '', '', '', ''],
    ['Position', 'PK', kept.pcode, '', 'Kept position', '', 'B', '', '', '', '', '', '2', ''],
    ['Position', 'PB', keptB.pcode, '', 'Kept in B', '', 'B', '', '', '', '', '', '1', ''],
    ['Position', 'N1', '', '', 'Archive new one', '', 'N', 'PK', '', '', '', '', '1', ''],
  ]) ws.addRow(r);
  // the live structure, before the draft import: the import changes the draft only
  const live = async () => hash([await db.orgUnit.findMany({ orderBy: { id: 'asc' } }), await db.position.findMany({ orderBy: { id: 'asc' } }), await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } }), await db.structureVersion.findMany({ where: { status: 'ACTIVE' } })]);
  const live0 = await live();
  check(strip(await get(`${base}?tab=import`, admin)).includes('This import changes only the draft. The current structure stays in force until a new version is activated.'), 'version 2: the import tab says that it changes the draft only');
  await submit(`${base}?tab=import`, 'name="file"', { file: new File([await wb.xlsx.writeBuffer()], 'archive-v2.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) }, { cookie: admin });
  const run = await db.importRun.findFirstOrThrow({ where: { type: 'structureDraft' }, orderBy: { id: 'desc' } });
  await submit(`${base}?tab=import&run=${run.id}`, 'name="revision"', {}, { cookie: admin });
  check((await db.unitVersion.count({ where: { versionId: v2.id } })) > 0 && (await live()) === live0, 'version 2: the draft import is saved in the draft; the active structure (units, positions, assignments, active version) did not change');
  const rowA = await db.unitVersion.findFirstOrThrow({ where: { versionId: v2.id, externalRef: 'A' } });
  await submit(`${base}/unit/${rowA.id}`, 'name="segmentId"', { curation: 'NONE' }, { cookie: admin });
  await submit(`${base}?tab=codes`, 'They are fixed and never issued again', {}, { cookie: admin });
  check((await fetch(`${BASE}/api/structure-draft/${v2.id}/export`, { headers: { cookie: admin } })).status === 200, 'version 2: imported from Excel, codes issued and exported on the screens');
  const n1 = await db.positionVersion.findFirstOrThrow({ where: { versionId: v2.id, externalRef: 'N1' } });
  const tpl = (await workbook(`/api/structure-draft/${v2.id}/transfer-template`, admin)).wb!;
  const tws = tpl.worksheets[0];
  const line = tws.getColumn(2).values.slice(2).map(String).indexOf('ARC-3') + 2;
  tws.getRow(line).getCell(9).value = n1.pcode;
  await submit(`${base}?tab=transfers`, 'data-transfer-file', { file: new File([await tpl.xlsx.writeBuffer()], 'archive-transfers.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }) }, { cookie: admin });
  const trun = await db.importRun.findFirstOrThrow({ where: { type: 'positionTransfers' }, orderBy: { id: 'desc' } });
  await submit(`${base}?tab=transfers&run=${trun.id}`, 'name="revision"', {}, { cookie: admin });
  check((await db.positionTransfer.count({ where: { versionId: v2.id, status: 'PLANNED' } })) === 1, 'version 2: the employee transfer file (New PCODE filled in) is imported and saved');
  const act = await get(`${base}/activate`, admin);
  check(strip(act).includes('The new structure and the planned employee transfers will be applied, and the previous structure version will be archived.'), 'version 2: the activation preview says what is applied and that the previous version is archived');
  check(act.includes('name="stamp"') && !act.includes('data-activation-closed'), `version 2: the activation check has no blocks${act.includes('data-activation-closed') ? ` (${/data-activation-blocks[\s\S]{0,600}/.exec(strip(act))?.[0]})` : ''}`);
  await submit(`${base}/activate`, 'name="stamp"', { gradingAck: 'on' }, { cookie: admin });
  const v1 = await db.structureVersion.findFirstOrThrow({ where: { companyId: 1, status: 'ARCHIVED' } });
  check((await db.structureVersion.findUniqueOrThrow({ where: { id: v2.id } })).status === 'ACTIVE' && v1.effectiveTo?.toISOString().slice(0, 10) === prev(D1) && v1.frozenDetail, 'version 2 activated on the screen; version 1 archived up to the day before, with its details');
  const marks = () => db.assessment.count({ where: { reviewReason: { not: null } } });
  const m0 = await marks();
  check((await results()) === r0 && (await snapshots()) === s0, `grading: the activation changed no result and no period snapshot (it marked ${m0} result(s) for a review)`);

  // --- the archive list, the date lookup, the version page ---------------------------------------------
  const lst = strip(await get('/structures/archive', admin));
  check(lst.includes(`data-archive-version="${v1.id}"`) && /data-archive-span[^>]*>start unknown – /.test(lst) && lst.includes(prev(D1)), 'archive: the list shows version 1, its start as unknown (not invented) and its last day');
  const counts = /data-archive-version="\d+"[\s\S]*?data-archive-units[^>]*>([\d,]+)<[\s\S]*?data-archive-positions[^>]*>([\d,]+)<[\s\S]*?data-archive-headcount[^>]*>([\d,]+)</.exec(lst);
  const frozenUnits = await db.unitVersion.count({ where: { versionId: v1.id } }), frozenPositions = await db.positionVersion.count({ where: { versionId: v1.id } });
  check(!!counts && Number(counts[1].replace(/,/g, '')) === frozenUnits && Number(counts[2].replace(/,/g, '')) === frozenPositions, `archive: the counts of the list are those of the frozen version (${counts?.slice(1).join('/')})`);
  const dBefore = strip(await get(`/structures/archive?date=${prev(D1)}`, admin)), dOn = strip(await get(`/structures/archive?date=${D1}`, admin));
  check(dBefore.includes('data-archive-date-result="archived"') && dBefore.includes(`data-archive-date-open="${v1.id}"`) && dBefore.includes('data-archive-start-unknown'), 'date: the day before the change finds version 1, with the warning that its start is not known');
  check(dOn.includes('data-archive-date-result="active"') && !dOn.includes('data-archive-date-open'), 'date: the day of the change is the active version — not shown as an archive');
  check(strip(await get(`/structures/archive?date=${next(D1)}`, admin)).includes('data-archive-date-result="future"') && strip(await get('/structures/archive?date=2026-02-30', admin)).includes('data-archive-date-result="invalid"'), 'date: a future day and an impossible day are said as such');
  const page1 = `/structures/archive/${v1.id}`;
  const html1 = strip(await get(`${page1}?day=${prev(D1)}`, admin));
  check(html1.includes('data-archive-start-unknown') && html1.includes('data-archive-limits') && html1.includes('data-archive-tree') && !html1.includes('data-archive-no-detail'), 'version page: the unknown start, what the archive is (its last day), the frozen tree');
  check(!/data-(unit-dialog|delete|toggle)|>Edit<|>Deactivate<|>Delete</.test(html1), 'version page: no edit, deactivate or delete');
  const rowA1 = await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: unitA.id } }), rowB1 = await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: unitB.id } });
  check(html1.includes(`data-archive-unit="${rowA1.id}"`) && html1.includes(`data-archive-dialog="${rowA1.id}"`), 'version page: unit names open the position dialog of this version');
  // --- the dialog: loaded on demand, this version only, employees of the day --------------------------
  const pa = await popup(v1.id, rowA1.id, admin, `&day=${prev(D1)}`);
  const people = (pa.body?.items ?? []).flatMap((p) => (p.employees ?? []).map((e) => `${p.positionId}:${e.employeeNo}`)).sort();
  check(pa.status === 200 && people.join() === [`${gone.id}:ARC-3`, `${kept.id}:ARC-1`].sort().join() && pa.body!.items.every((i) => i.pcode !== null), `dialog: the day before, A of version 1 holds the employee who stays and the one transferred (${people.join(' ')})`);
  const pq = await popup(v1.id, rowA1.id, admin, `&q=${encodeURIComponent(kept.pcode)}`);
  check(pq.body?.total === 1 && pq.body.items[0].positionId === kept.id, 'dialog: server-side search by PCODE');
  const pc = await popup(v1.id, rowA1.id, admin, '&children=1');
  check((pc.body?.total ?? 0) >= (pa.body?.total ?? 0), 'dialog: "include sub-units" widens the list');
  const v1Rows = await db.unitVersion.findMany({ where: { versionId: v1.id }, select: { id: true } });
  const big = await Promise.all(v1Rows.map((r) => popup(v1.id, r.id, admin, '&children=1')));
  const paged = big.find((b) => (b.body?.total ?? 0) > 20);
  check(!paged || (paged.body!.items.length === 20 && paged.body!.more), 'dialog: server-side paging (20 per page)');
  // the employee history: today's assignment follows the moved position, the archive keeps where it was
  const liveStay = await db.employeeAssignment.findFirstOrThrow({ where: { employeeId: stay.id, status: 'ACTIVE' } });
  check(liveStay.orgUnitId === unitB.id && liveStay.positionId === kept.id, 'employee history: the employee who stays keeps the assignment; today it is in B (the position moved)');
  check(strip(await get(`/core/employees/${stay.id}`, hr)).includes(`data-assignment-earlier="${v1.id}"`), 'employee history: the employee page names the unit of that assignment in version 1 (link to the archive)');
  const pb = await popup(v1.id, rowB1.id, admin, `&day=${prev(D1)}`);
  check((pb.body?.items ?? []).flatMap((p) => (p.employees ?? []).map((e) => e.employeeNo)).join() === 'ARC-2', 'employee history: in version 1 B holds only its own employee (not the one who moved with his position)');

  // --- the export ---------------------------------------------------------------------------------------
  const ex = await workbook(`/api/structure-archive/${v1.id}/export`, admin);
  const names = ex.wb?.worksheets.map((w) => w.name) ?? [];
  check(ex.status === 200 && names.length === 4, `export: About, units, positions and assignments on their own sheets (${names.join(', ')})`);
  const posSheet = ex.wb!.worksheets[2];
  const keptLine = posSheet.getColumn(1).values.slice(2).map(Number).indexOf(kept.id) + 2;
  const pcell = posSheet.getRow(keptLine).getCell(3);
  check(keptLine > 1 && pcell.value === kept.pcode && pcell.numFmt === '@' && Number(posSheet.getRow(keptLine).getCell(6).value) === kept.headcount && posSheet.rowCount - 1 === frozenPositions, 'export: one row per position, the frozen PCODE as text, the headcount in its own column');
  const unitSheet = ex.wb!.worksheets[1];
  const codeCells = unitSheet.getColumn(9).values.slice(2).filter((x) => x !== null && x !== undefined) as unknown[];
  check(codeCells.length > 0 && codeCells.every((x) => typeof x === 'string' && /^\d{2}$/.test(x)) && codeCells.some((x) => String(x).startsWith('0')), 'export: structure codes are text with their leading zero');
  check(ex.wb!.worksheets[3].getColumn(1).values.slice(2).map(String).includes('ARC-1'), 'export: the frozen assignments with the employee export right');

  // --- rights, scope, other records, reads that write nothing -------------------------------------
  const smUser = await db.user.create({ data: { email: 'sm.archive@grading.local', name: 'SM archive', role: 'STRUCTURE_MANAGER', passwordHash: (await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } })).passwordHash } });
  await db.userStructureAccess.create({ data: { userId: smUser.id, orgUnitId: unitA.id, includeChildren: true } });
  const sm = await signIn('sm.archive@grading.local', 'Viewer#2026');
  const smHtml = strip(await get(page1, sm));
  check(smHtml.includes(`data-archive-unit="${rowA1.id}"`) && !smHtml.includes(`data-archive-unit="${rowB1.id}"`), 'scope: a grant on A shows A of version 1 but not B — B is under A only in today\'s tree');
  check((await popup(v1.id, rowB1.id, sm)).status === 404, 'scope: the dialog of a unit outside the scope of the archived tree is refused (direct API call)');
  const smEx = await workbook(`/api/structure-archive/${v1.id}/export`, sm);
  const smPositions = smEx.wb ? smEx.wb.worksheets[2].getColumn(1).values.slice(2).map(Number) : [];
  check(smEx.status === 200 && smPositions.includes(kept.id) && !smPositions.includes(keptB.id), 'scope: the export of a restricted user holds only the positions of the scope');
  // no employee export right: no assignment sheet; no employee right: no employees in the dialog (the structure and
  // positions rights are given on their own, so that only the employee right is missing)
  await setGrants('USER', String(smUser.id), CORE_STRUCTURE, { VIEW: 'allow' });
  await setGrants('USER', String(smUser.id), 'core:positions', { VIEW: 'allow', EXPORT: 'allow' });
  await setGrants('USER', String(smUser.id), moduleRes('core'), { EXPORT: 'deny' });
  const noPeople = await workbook(`/api/structure-archive/${v1.id}/export`, sm);
  check(noPeople.status === 200 && noPeople.wb!.worksheets.length === 3, 'rights: without the employee export right the export has no assignment sheet');
  await setGrants('USER', String(smUser.id), moduleRes('core'), { EXPORT: 'inherit', VIEW: 'deny' });
  const nv = await popup(v1.id, rowA1.id, sm, `&day=${prev(D1)}`);
  check(nv.status === 200 && nv.body!.items.every((i) => i.employees === undefined) && !strip(await get(page1, sm)).includes('data-archive-employees'), 'rights: without the employee right no employee data in the dialog or on the page');
  await setGrants('USER', String(smUser.id), moduleRes('core'), { VIEW: 'inherit' });
  // no structure right: page, dialog and export refused
  const viewerUser = await db.user.findUniqueOrThrow({ where: { email: 'viewer@grading.local' } });
  await setGrants('USER', String(viewerUser.id), CORE_STRUCTURE, { VIEW: 'deny' });
  check((await status('/structures/archive', viewer)) !== 200 && (await status(page1, viewer)) !== 200 && (await popup(v1.id, rowA1.id, viewer)).status === 403 && (await workbook(`/api/structure-archive/${v1.id}/export`, viewer)).status === 403,
    'rights: without the structure right the list, the version page, the dialog API and the export are refused');
  check(!(await get('/', viewer)).includes('href="/structures/archive"'), 'rights: and the menu does not show the link');
  await setGrants('USER', String(viewerUser.id), CORE_STRUCTURE, { VIEW: 'inherit' });
  // not an archived version (the draft and the active one), a row of another version, an unknown id
  check((await status(`/structures/archive/${v2.id}`, admin)) === 404 && (await status('/structures/archive/999999', admin)) === 404, 'other records: the active version or an unknown id is not shown as an archive');
  const rowOther = await db.unitVersion.findFirstOrThrow({ where: { versionId: v2.id } });
  check((await popup(v1.id, rowOther.id, admin)).status === 404 && (await popup(999999, rowA1.id, admin)).status === 404, 'other records: a unit row of another version, or another version id, is refused by the dialog API');
  // reads write nothing (the export writes its one audit line)
  const b0 = await business(), a0 = await db.auditLog.count();
  const times: Record<string, number> = {};
  await timed('list', () => get('/structures/archive', admin), times);
  await timed('version page', () => get(page1, admin), times);
  await timed('dialog (all sub-units)', () => popup(v1.id, rowA1.id, admin, '&children=1'), times);
  await get(`/structures/archive?date=${prev(D1)}`, admin);
  check((await business()) === b0 && (await db.auditLog.count()) === a0, 'read only: the list, the date lookup, the version page and the dialog write nothing');
  await timed('export', () => workbook(`/api/structure-archive/${v1.id}/export`, admin), times);
  check((await business()) === b0 && (await db.auditLog.count()) === a0 + 1 && !!(await db.auditLog.findFirst({ where: { entity: 'Structure archive', action: 'EXPORT', entityId: String(v1.id) } })), 'read only: the export writes only its audit line');
  console.log(`     timings (ms): ${Object.entries(times).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  check(Object.values(times).every((x) => x < 5000), 'performance: each archive request under 5 s');

  // --- live changes on the screens: names, PCODE (curation re-coding), curation, assignments ----------
  const tree0 = treeOf(await get(`${page1}?day=${prev(D1)}`, admin));
  const pop0 = JSON.stringify((await popup(v1.id, rowA1.id, admin, `&day=${prev(D1)}&children=1`)).body);
  const ex0 = hash(exportContent((await workbook(`/api/structure-archive/${v1.id}/export`, admin)).wb!));
  await submit('/structures', [`name="id" value="${unitA.id}"`, 'name="level"'], { name: `${unitA.name} (renamed)` }, { cookie: admin });
  const person = await db.employee.create({ data: { companyId: 1, employeeNo: 'ARC-CUR', firstName: 'Kurator', lastName: 'Arxiv', fullName: 'Arxiv Kurator' } });
  await submit('/structures/curation', 'name="employeeId"', { employeeId: String(person.id) }, { cookie: admin });
  const head = await db.curationHead.findFirstOrThrow({ where: { employeeId: person.id } });
  await submit('/structures/curation', [`name="orgUnitId" value="${unitA.id}"`, 'name="headId"'], { headId: String(head.id), validFrom: D1, reason: 'archive check' }, { cookie: admin });
  const pending = await get('/structures/curation', admin);
  if (pending.includes('data-recode-pending')) await submit('/structures/curation', 'name="positionIds"', { reason: 'archive check' }, { cookie: admin });
  const recoded = await db.position.findUniqueOrThrow({ where: { id: kept.id } });
  const moved = await db.positionVersion.findFirstOrThrow({ where: { versionId: v2.id, positionId: kept.id } });
  const liveA = await db.orgUnit.findUniqueOrThrow({ where: { id: unitA.id } });
  const aid = (await db.employeeAssignment.findFirstOrThrow({ where: { employeeId: stay.id, status: 'ACTIVE' } })).id;
  await submit(`/core/employees/${stay.id}`, ['name="endDate"', `name="id" value="${aid}"`], { endDate: D1 }, { cookie: hr });
  check(liveA.name.endsWith('(renamed)') && (await db.curationAssignment.count({ where: { orgUnitId: unitA.id, headId: head.id } })) === 1 && recoded.pcode !== moved.pcode && (await db.employeeAssignment.findUniqueOrThrow({ where: { id: aid } })).status === 'ENDED',
    `live changes on the screens: unit renamed, curation head given, PCODE re-coded (${moved.pcode} → ${recoded.pcode}), assignment ended`);
  check(treeOf(await get(`${page1}?day=${prev(D1)}`, admin)) === tree0 && JSON.stringify((await popup(v1.id, rowA1.id, admin, `&day=${prev(D1)}&children=1`)).body) === pop0, 'archive: version 1 shows the same tree and dialog after the live changes');
  check(hash(exportContent((await workbook(`/api/structure-archive/${v1.id}/export`, admin)).wb!)) === ex0, 'archive: the export of version 1 is the same after the live changes');
  // the default methodology does not read unit names: renaming recalculated nothing and answered no review mark
  check((await results()) === r0 && (await marks()) === m0 && (await snapshots()) === s0 && !(await db.auditLog.findFirst({ where: { field: 'Recalculation (approved)' } })),
    `grading: the live changes (rename, curation, re-coding, assignment) recalculated nothing — results, ${m0} review mark(s) and period snapshots unchanged`);

  // --- a change the methodology of the active period reads waits for an approval of its effect ---------
  const period = await db.evaluationPeriod.findFirst({ where: { status: 'ACTIVE', domain: 'GRADING' } });
  const pop = period ? await db.assessment.findMany({ where: { periodId: period.id, status: 'COMPLETED', position: { active: true } }, include: { position: { include: { unit1: true, unit2: true, unit3: true } } }, orderBy: { id: 'asc' } }) : [];
  // a unit of an evaluated position and another type for it that moves a result: tried in a transaction that is
  // rolled back (the methodology decides which types score; the check does not guess its branches)
  const types = await db.organisationalUnitType.findMany({ where: { companyId: 1, active: true }, orderBy: { id: 'asc' } });
  const candidates = [...new Map(pop.flatMap((a) => [a.position.unit1, a.position.unit2, a.position.unit3]).filter((u): u is NonNullable<typeof u> => !!u && u.unitTypeId !== null).map((u) => [u.id, u])).values()];
  let typed: (typeof candidates)[number] | null = null, otherType: (typeof types)[number] | null = null;
  const ROLLBACK = new Error('rollback');
  search: for (const u of candidates.slice(0, 40)) for (const ty of types.filter((x) => x.code !== u.type)) {
    const moves = await db.$transaction(async (tx) => {
      await tx.orgUnit.update({ where: { id: u.id }, data: { type: ty.code, unitTypeId: ty.id } });
      const plan = await planRecalculation(period!, tx);
      throw Object.assign(ROLLBACK, { moves: plan.changed.length + plan.fresh.length > 0 });
    }, { timeout: 120000 }).catch((e) => (e === ROLLBACK ? (e as Error & { moves: boolean }).moves : Promise.reject(e)));
    if (moves) { typed = u; otherType = ty; break search; }
  }
  check(!!typed && !!otherType, `grading: an evaluated position's unit has a type change that moves results (${pop.length} evaluated, ${candidates.length} units tried)`);
  const form = [`name="id" value="${typed!.id}"`, 'name="level"'];
  await submit('/structures', form, { unitTypeId: String(otherType!.id) }, { cookie: admin });
  check((await db.orgUnit.findUniqueOrThrow({ where: { id: typed!.id } })).type === typed!.type && (await results()) === r0 && (await marks()) === m0,
    `grading: a unit type change the methodology reads is refused without the approval — nothing saved, results and ${m0} review mark(s) kept`);
  await submit('/structures', form, { unitTypeId: String(otherType!.id), gradingAck: 'on' }, { cookie: admin });
  const approved = await db.auditLog.findFirst({ where: { field: 'Recalculation (approved)' }, orderBy: { id: 'desc' } });
  check((await db.orgUnit.findUniqueOrThrow({ where: { id: typed!.id } })).type === otherType!.code && (await results()) !== r0 && (await marks()) === 0 && !!approved,
    `grading: with the approval the type is saved, the period recalculated and the review marks answered (${approved?.newValue})`);
  await submit('/structures', form, { unitTypeId: String(typed!.unitTypeId), gradingAck: 'on' }, { cookie: admin });
  check((await db.orgUnit.findUniqueOrThrow({ where: { id: typed!.id } })).type === typed!.type, 'grading: the type is set back (approved again)');
  // an evaluated position leaving the population: the same approval
  // an evaluated position leaving the population: the approval when that moves another result (the thresholds follow
  // the highest score), none when it moves nothing — probed in a rolled-back transaction
  const leaves = async (id: number) => db.$transaction(async (tx) => {
    await tx.position.update({ where: { id }, data: { active: false } });
    const plan = await planRecalculation(period!, tx);
    throw Object.assign(ROLLBACK, { moves: plan.changed.length + plan.fresh.length + plan.review > 0 });
  }, { timeout: 120000 }).catch((e) => (e === ROLLBACK ? (e as Error & { moves: boolean }).moves : Promise.reject(e)));
  const probed = [];
  for (const a of pop) probed.push({ position: a.position, moves: await leaves(a.position.id) });
  const toggle = (id: number, active: boolean, ack: boolean) => submit(`/positions/${id}`, [`name="id" value="${id}"`, `name="active" value="${active ? 'on' : ''}"`], ack ? { gradingAck: 'on' } : {}, { cookie: admin });
  const isActive = async (id: number) => (await db.position.findUniqueOrThrow({ where: { id } })).active;
  const moving = probed.find((x) => x.moves)?.position, still = probed.find((x) => !x.moves)?.position;
  check(!!moving, `grading: an evaluated position whose deactivation moves results (${probed.filter((x) => x.moves).length} of ${probed.length})`);
  const rBack = await results();
  await toggle(moving!.id, false, false);
  check((await isActive(moving!.id)) && (await results()) === rBack, 'grading: deactivating an evaluated position that moves results is refused without the approval');
  await toggle(moving!.id, false, true);
  check(!(await isActive(moving!.id)) && (await results()) !== rBack, 'grading: with the approval the position is deactivated and the period recalculated');
  await toggle(moving!.id, true, true);
  check((await isActive(moving!.id)) && (await results()) === rBack, 'grading: activated again with the approval — the results are what they were');
  if (still) {
    const audits = await db.auditLog.count({ where: { field: 'Recalculation (approved)' } });
    await toggle(still.id, false, false);
    check(!(await isActive(still.id)) && (await results()) === rBack && (await db.auditLog.count({ where: { field: 'Recalculation (approved)' } })) === audits, 'grading: a deactivation that moves no stored result needs no approval and recalculates nothing');
    await toggle(still.id, true, false);
    check(await isActive(still.id), 'grading: and is activated again the same way');
  }
  check((await snapshots()) === s0, 'grading: closed-period snapshots unchanged by every recalculation');
  const r1 = await results();
  fs.writeFileSync(state, JSON.stringify({ D1, v1: v1.id, v2: v2.id, rowA1: rowA1.id, tree0, pop0, ex0, r0: r1, s0, stay: stay.id, unitB: unitB.id }));
  await finish('archive (first change)');
}

async function second() {
  await assertTarget();
  const s = JSON.parse(fs.readFileSync(state, 'utf8')) as { D1: string; v1: number; v2: number; rowA1: number; tree0: string; pop0: string; ex0: string; r0: string; s0: string; stay: number; unitB: number };
  const D2 = process.env.NEXORA_BUSINESS_DAY!;
  const admin = await signIn('admin@grading.local', 'Admin#2026');
  check(D2 === next(s.D1), `second phase: the check server runs with the next business day (${D2})`);
  const list = '/structures/versions';
  await submit(list, 'name="from"', { name: 'HTTP archive v3', from: 'ACTIVE' }, { cookie: admin });
  const v3 = await db.structureVersion.findFirstOrThrow({ where: { name: 'HTTP archive v3', status: 'DRAFT' } });
  const base = `${list}/${v3.id}`;
  await submit(base, 'name="effectiveFrom"', { name: 'HTTP archive v3', effectiveFrom: D2 }, { cookie: admin });
  if ((await get(`${base}?tab=codes`, admin)).includes('They are fixed and never issued again')) await submit(`${base}?tab=codes`, 'They are fixed and never issued again', {}, { cookie: admin });
  const act = await get(`${base}/activate`, admin);
  check(act.includes('name="stamp"'), `version 3: the activation check has no blocks${act.includes('data-activation-closed') ? ` (${/data-activation-blocks[\s\S]{0,600}/.exec(strip(act))?.[0]})` : ''}`);
  await submit(`${base}/activate`, 'name="stamp"', { gradingAck: 'on' }, { cookie: admin });
  const v2 = await db.structureVersion.findUniqueOrThrow({ where: { id: s.v2 } });
  check((await db.structureVersion.findUniqueOrThrow({ where: { id: v3.id } })).status === 'ACTIVE' && v2.status === 'ARCHIVED' && v2.frozenDetail && v2.effectiveFrom?.toISOString().slice(0, 10) === s.D1 && v2.effectiveTo?.toISOString().slice(0, 10) === s.D1,
    'version 3 activated; version 2 (activated from a draft) archived with its own days and details');
  const lst = strip(await get('/structures/archive', admin));
  check(lst.indexOf(`data-archive-version="${s.v2}"`) > 0 && lst.indexOf(`data-archive-version="${s.v2}"`) < lst.indexOf(`data-archive-version="${s.v1}"`), 'archive: both versions listed, the latest first');
  const dOn = strip(await get(`/structures/archive?date=${s.D1}`, admin));
  check(dOn.includes(`data-archive-date-open="${s.v2}"`) && !dOn.includes('data-archive-start-unknown'), 'date: the first day of version 2 finds version 2 (its start is known)');
  check(strip(await get(`/structures/archive?date=${prev(s.D1)}`, admin)).includes(`data-archive-date-open="${s.v1}"`), 'date: the day before still finds version 1');
  // version 2: the employee who stayed is under B on its day; the assignment ended that day is still there on that day
  const rowB2 = await db.unitVersion.findFirstOrThrow({ where: { versionId: s.v2, orgUnitId: s.unitB } });
  const pb = await popup(s.v2, rowB2.id, admin, `&day=${s.D1}`);
  check((pb.body?.items ?? []).flatMap((p) => (p.employees ?? []).map((e) => e.employeeNo)).sort().join() === 'ARC-1,ARC-2', 'version 2: on its day B holds the employee who stayed (moved with his position) and B\'s own');
  check(strip(await get(`/structures/archive/${s.v2}`, admin)).includes('data-archive-tree') && (await workbook(`/api/structure-archive/${s.v2}/export`, admin)).status === 200, 'version 2: its archive page and export open');
  // version 1 is still what it was
  check(treeOf(await get(`/structures/archive/${s.v1}?day=${prev(s.D1)}`, admin)) === s.tree0 && JSON.stringify((await popup(s.v1, s.rowA1, admin, `&day=${prev(s.D1)}&children=1`)).body) === s.pop0, 'archive: version 1 did not change by the second structure change');
  check(hash(exportContent((await workbook(`/api/structure-archive/${s.v1}/export`, admin)).wb!)) === s.ex0, 'archive: the export of version 1 did not change');
  check((await results()) === s.r0 && (await snapshots()) === s.s0, 'grading: results and period snapshots unchanged');
  fs.rmSync(state, { force: true });
  await finish('archive (second change)');
}

(phase === 'second' ? second() : first()).catch(async (e) => { console.error(e); await db.$disconnect(); process.exit(1); });
