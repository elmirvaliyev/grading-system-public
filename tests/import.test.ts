// Controlled Excel import, menu visibility by permission level, and logo selection.
// Runs against a throw-away PostgreSQL copy of the test template database (tests/helpers/database.ts).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';
import ExcelJS from 'exceljs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let I: typeof import('@/server/import/engine');
let P: typeof import('@/platform/permissions');
let M: typeof import('@/platform/menu');
let D: typeof import('@/platform/defaults');
let L: typeof import('@/lib/logo');

const user = { id: 1, name: 'Import test' };
const methodology = async () => JSON.stringify([
  await db.modelVersion.findMany({ orderBy: { id: 'asc' }, select: { id: true, name: true, status: true } }),
  await db.factor.findMany({ orderBy: { id: 'asc' } }), await db.factorOption.findMany({ orderBy: { id: 'asc' } }),
  await db.parameter.findMany({ orderBy: { id: 'asc' } }), await db.formula.findMany({ orderBy: { id: 'asc' } }),
]);

async function sheet(rows: (string | number | null | { formula: string; result?: number })[][]): Promise<ArrayBuffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Import');
  rows.forEach((r) => ws.addRow(r));
  const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
async function stage(type: import('@/server/import/engine').ImportType, rows: Parameters<typeof sheet>[0], mode: import('@/server/import/engine').ImportMode = 'SKIP', allowScored = false) {
  const s = await I.readSheet(await sheet(rows));
  const mapping = I.autoMap(s.headers, await I.fieldsFor(type));
  const run = await db.importRun.create({ data: { type, fileName: 'test.xlsx', mode, allowScored, headers: JSON.stringify(s.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(s.rows), userId: user.id, userName: user.name } });
  return { run, plan: await I.buildPlan({ type, mode, allowScored, mapping, sheet: s }) };
}
const noCheck = async () => {};

beforeAll(async () => {
  testDb = await useTestDatabase('import');
  db = (await import('@/server/db')).db;
  [I, P, M, D, L] = await Promise.all([import('@/server/import/engine'), import('@/platform/permissions'), import('@/platform/menu'), import('@/platform/defaults'), import('@/lib/logo')]);
  await D.ensurePlatformDefaults();
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('reading and mapping', () => {
  it('reads cell values only: a formula contributes the value Excel showed, never the formula', async () => {
    const s = await I.readSheet(await sheet([['Pcode', 'Headcount'], ['T1', { formula: '2+3', result: 5 }], ['T2', { formula: 'SUM(A1:A9)' }]]));
    expect(s.rows.map((r) => r.c)).toEqual([['T1', '5'], ['T2', '']]);
    expect(JSON.stringify(s)).not.toContain('SUM(');
  });
  it('maps columns by English and Azerbaijani titles and reports what is missing or unused', async () => {
    const s = await I.readSheet(await sheet([['Pcode', 'Vəzifə adı', 'Struktur', 'İşçi sayı', 'Comment'], ['X1', 'Tester', 'Test unit', 2, 'note']]));
    const mapping = I.autoMap(s.headers, await I.fieldsFor('positions'));
    expect(mapping).toMatchObject({ pcode: 0, title: 1, unit1Name: 2, headcount: 3 });
    const plan = await I.buildPlan({ type: 'positions', mode: 'SKIP', allowScored: false, mapping, sheet: s });
    expect(plan.unmatched).toEqual(['Comment']);
    const noTitle = await I.buildPlan({ type: 'positions', mode: 'SKIP', allowScored: false, mapping: { pcode: 0 }, sheet: s });
    expect(noTitle.missing.map((f) => f.key)).toEqual(['title']); // Structure 1 or the unit code is checked per row
    expect(noTitle.items).toEqual([]);
  });
});

describe('validation', () => {
  it('finds missing required fields, bad numbers, duplicates in the file and existing records', async () => {
    // units are never created by a position import: the unit exists first
    await db.orgUnit.create({ data: { name: 'Import test unit', type: 'Departament', level: 1 } });
    // B4.5: new positions get their PCODE automatically — a mapped test structure; new rows have an external key
    await enableTestCoding(db);
    const existing = await db.position.findFirstOrThrow({ where: { active: true } });
    const { plan } = await stage('positions', [
      ['Pcode', 'External key', 'Position title', 'Structure 1 — name', 'Headcount', 'Current budget'],
      ['', 'IMP-NEW-1', 'New role', 'Import test unit', 3, 1500],
      ['', 'IMP-NEW-2', '', 'Import test unit', 1, 100],
      ['', 'IMP-NEW-3', 'Bad number', 'Import test unit', 'many', -5],
      ['', 'IMP-NEW-1', 'Duplicate', 'Import test unit', 1, 1],
      [existing.pcode, '', 'Existing', 'Import test unit', 1, 1],
    ]);
    expect(plan.items.map((i) => i.action)).toEqual(['create', 'error', 'error', 'error', 'skip']);
    expect(plan.counts).toMatchObject({ read: 5, create: 1, update: 0, skip: 1, error: 3 });
    const reasons = plan.issues.map((i) => `${i.row}:${i.reason}`);
    expect(reasons).toContain('3:Required field');
    expect(reasons).toContain('4:Must be a whole number, 0 or more');
    expect(reasons).toContain('4:Must be a number, 0 or more');
    expect(reasons).toContain('5:Duplicate record in the file');
    expect(reasons).toContain('6:Already exists — skipped');
  });
  it('does not change scored fields of an evaluated position unless that is allowed explicitly', async () => {
    const evaluated = await db.position.findFirstOrThrow({ where: { active: true, assessments: { some: {} }, positionCategory: { not: '' }, unit1: { name: { not: '' } } }, include: { unit1: true } });
    // another EXISTING category (B4.1: an import never creates one)
    const other = await db.jobCategory.findFirstOrThrow({ where: { companyId: evaluated.companyId, active: true, nameAz: { not: evaluated.positionCategory } } });
    const rows = [['Pcode', 'Position title', 'Structure 1 — name', 'Position category'], [evaluated.pcode, evaluated.title, evaluated.unit1!.name, other.nameAz]];
    expect((await stage('positions', rows, 'UPDATE')).plan.items[0].action).toBe('skip');
    expect((await stage('positions', rows, 'UPDATE', true)).plan.items[0].action).toBe('update');
  });
  it('rejects evaluation answers that are not options of the indicator', async () => {
    const fields = await I.fieldsFor('assessments');
    const indicator = fields.find((f) => f.key.startsWith('a:'))!;
    const position = await db.position.findFirstOrThrow({ where: { active: true } });
    const { plan } = await stage('assessments', [['Pcode', indicator.label], [position.pcode, 'definitely not an option'], ['NO-SUCH-PCODE', '']], 'UPDATE');
    expect(plan.items.map((i) => i.action)).toEqual(['error', 'error']);
    expect(plan.issues.map((i) => i.reason)).toEqual(['Not one of the options of this indicator', 'Position not found']);
  });
});

describe('saving', () => {
  it('an import that creates positions is all-or-nothing; the fixed file is saved, recalculated and audited by counts', async () => {
    const before = await methodology();
    const positionsBefore = await db.position.count();
    const head = ['External key', 'Position title', 'Structure 1 — name', 'Structure 1 — type', 'Headcount', 'Current budget'];
    // B4.5: new positions get automatic codes, so a file with an invalid row saves nothing (never coded in part)
    const broken = await stage('positions', [head,
      ['IMP-OK-1', 'Imported role', 'Import test unit', 'Departament', 2, '1 250,50'],
      ['IMP-BAD-1', '', 'Import test unit', 'Departament', 1, 1],
      ['IMP-BAD-2', 'Secret title that must not reach the audit log', 'Import test unit', 'Departament', 'x', 1],
    ]);
    expect(await I.commitImport(broken.run.id, user, noCheck)).toMatchObject({ rowsCreated: 0, rowsFailed: 2, rejected: true });
    expect(await db.position.count()).toBe(positionsBefore);
    const { run } = await stage('positions', [head,
      ['IMP-OK-1', 'Imported role', 'Import test unit', 'Departament', 2, '1 250,50'],
      ['IMP-OK-2', 'Secret title that must not reach the audit log', 'Import test unit', 'Departament', 1, 1],
    ]);
    const res = await I.commitImport(run.id, user, noCheck);
    expect(res).toMatchObject({ rowsRead: 2, rowsCreated: 2, rowsUpdated: 0, rowsSkipped: 0, rowsFailed: 0 });
    expect(await db.position.count()).toBe(positionsBefore + 2);
    const created = await db.position.findFirstOrThrow({ where: { externalRef: 'IMP-OK-1' }, include: { unit1: true } });
    expect([created.title, created.headcount, created.currentBudget, created.unit1?.name]).toEqual(['Imported role', 2, '1250.5', 'Import test unit']);
    expect(created.pcode).toMatch(/^\d{13}$/);

    const stored = await db.importRun.findUniqueOrThrow({ where: { id: run.id } });
    expect([stored.status, stored.staged, stored.rowsCreated, stored.rowsFailed]).toEqual(['COMPLETED', null, 2, 0]);
    expect(JSON.parse(stored.result!).codes.map((c: { row: number; pcode: string }) => c.row)).toEqual([2, 3]);
    const log = await db.auditLog.findFirstOrThrow({ where: { action: 'IMPORT', entityLabel: 'test.xlsx' }, orderBy: { id: 'desc' } });
    expect(log.userName).toBe('Import test');
    expect(log.field).toBe('positions');
    expect(log.newValue).toBe('read 2, created 2, updated 0, skipped 0, failed 0');
    expect(JSON.stringify(log)).not.toContain('Secret title');
    expect(await methodology()).toBe(before);
    await expect(I.commitImport(run.id, user, noCheck)).rejects.toThrow('no longer waiting');
  });
  it('a file with only invalid rows changes nothing', async () => {
    const snapshot = async () => JSON.stringify([await db.position.findMany({ orderBy: { id: 'asc' } }), await db.orgUnit.findMany({ orderBy: { id: 'asc' } }), await db.assessmentInput.count()]);
    const before = await snapshot();
    const { run, plan } = await stage('positions', [['Pcode', 'Position title', 'Structure 1 — name', 'Headcount'], ['', 'No code', 'U', 1], ['IMP-X', 'Bad', 'U', -3]]);
    expect(plan.counts).toMatchObject({ create: 0, update: 0, error: 2 });
    const res = await I.commitImport(run.id, user, noCheck);
    expect(res).toMatchObject({ rowsCreated: 0, rowsUpdated: 0, rowsFailed: 2 });
    expect(await snapshot()).toBe(before);
  });
  it('the confirmation step can refuse the whole import (permission check) and then nothing is written', async () => {
    const { run } = await stage('positions', [['External key', 'Position title', 'Structure 1 — name'], ['IMP-DENIED', 'Denied', 'Import test unit']]);
    await expect(I.commitImport(run.id, user, async () => { throw new Error('You do not have permission to do this.'); })).rejects.toThrow('permission');
    expect(await db.position.count({ where: { externalRef: 'IMP-DENIED' } })).toBe(0);
    expect((await db.importRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('PREVIEW');
  });
  it('imports units below an existing parent and headcount for existing positions', async () => {
    const u = await stage('units', [['Name', 'Type', 'Level', 'Parent unit'], ['Import test unit', 'Departament', 1, ''], ['Import sub unit', 'Şöbə', 2, 'Import test unit'], ['Orphan', 'Şöbə', 2, 'No such parent']]);
    expect(u.plan.items.map((i) => i.action)).toEqual(['skip', 'create', 'error']);
    await I.commitImport(u.run.id, user, noCheck);
    const sub = await db.orgUnit.findFirstOrThrow({ where: { name: 'Import sub unit' }, include: { parent: true } });
    expect([sub.level, sub.parent?.name]).toEqual([2, 'Import test unit']);

    const imported = await db.position.findFirstOrThrow({ where: { externalRef: 'IMP-OK-1' } });
    const h = await stage('headcount', [['Pcode', 'Headcount', 'Current budget'], [imported.pcode, 7, ''], ['NOPE', 1, 1]]);
    expect(h.plan.items.map((i) => i.action)).toEqual(['update', 'error']);
    await I.commitImport(h.run.id, user, noCheck);
    const p = await db.position.findUniqueOrThrow({ where: { id: imported.id } });
    expect([p.headcount, p.currentBudget, p.pcode]).toEqual([7, '1250.5', imported.pcode]); // more headcount, no new code // the empty cell did not erase the budget
  });
});

describe('access', () => {
  it('import is granted to HR by default and to nobody below; a user can be denied', async () => {
    const who = async (email: string) => { const u = await db.user.findUniqueOrThrow({ where: { email } }); const r = await db.role.findUniqueOrThrow({ where: { code: u.role } }); return { id: u.id, role: r.permission, roleCode: r.code }; };
    const hr = await who('hr@grading.local'), viewer = await who('viewer@grading.local');
    for (const action of ['VIEW', 'CREATE', 'EDIT'] as const) expect(await P.can(hr, I.importRes('positions'), action, 'import')).toBe(true);
    expect(await P.can(viewer, I.importRes('positions'), 'VIEW', 'import')).toBe(false);
    expect(await P.can({ id: 0, role: 'STRUCTURE', roleCode: 'STRUCTURE_MANAGER' }, P.moduleRes('import'), 'VIEW')).toBe(false);
    await P.setGrants('USER', String(hr.id), I.importRes('assessments'), { VIEW: 'deny' });
    expect(await P.can(hr, I.importRes('assessments'), 'CREATE', 'import')).toBe(false);
    expect(await P.can(hr, I.importRes('positions'), 'CREATE', 'import')).toBe(true);
  });
  it('the menu never shows a link the page would refuse (every role, every item)', async () => {
    const links = (nodes: Awaited<ReturnType<typeof M.buildMenu>>): string[] => nodes.flatMap((n) => [...(n.href ? [n.href] : []), ...links(n.children)]);
    for (const [role, roleCode] of [['ADMIN', 'ADMIN'], ['HR', 'HR'], ['VIEWER', 'VIEWER'], ['STRUCTURE', 'STRUCTURE_MANAGER']] as const) {
      const subject = { id: 0, role, roleCode };
      const shown = links(await M.buildMenu(subject, await P.loadGrants(subject), 'en'));
      for (const href of shown) {
        const levels = P.levelsOfRoute(href);
        expect(!levels || levels.includes(role), `${role} sees ${href}`).toBe(true);
        const res = P.routeResource(href);
        if (res) expect(await P.can(subject, res.resource, 'VIEW', res.parent), `${role} sees ${href}`).toBe(true);
      }
      expect(shown.includes('/what-if')).toBe(role !== 'STRUCTURE');
      expect(shown.includes('/import')).toBe(role === 'ADMIN' || role === 'HR');
      expect(shown.some((h) => h.startsWith('/admin') || h === '/audit')).toBe(role === 'ADMIN');
    }
  });
});

describe('logo for the background', () => {
  const dark = '#363b3f', light = '#ffffff';
  it('uses the variant made for the background, or puts the only logo on a contrasting plate', () => {
    const only = { main: 'M', light: null, dark: null };
    expect(L.chooseLogo(only, 'dark', dark)).toEqual({ url: 'M', plate: 'light' });
    expect(L.chooseLogo(only, 'dark', light)).toEqual({ url: 'M', plate: null });
    expect(L.chooseLogo(only, 'light', dark)).toEqual({ url: 'M', plate: null });
    expect(L.chooseLogo(only, 'light', light)).toEqual({ url: 'M', plate: 'dark' });
    const all = { main: 'M', light: 'L', dark: 'D' };
    expect(L.chooseLogo(all, 'dark', dark)).toEqual({ url: 'L', plate: null });
    expect(L.chooseLogo(all, 'dark', light)).toEqual({ url: 'D', plate: null });
    expect(L.chooseLogo({ main: null, light: null, dark: null }, 'dark', dark)).toBeNull();
  });
});
