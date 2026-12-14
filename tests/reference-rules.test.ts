// Roadmap B4.1 — job families, job categories and unit types are chosen from the existing entries;
// business forms and the position/unit imports never create one (src/core/reference-rules.ts).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';
import { checkRefChoice, matchRefText, type RefRow } from '../src/core/reference-rules';

const row = (id: number, code: string, nameAz: string, o: Partial<RefRow> = {}): RefRow => ({ id, companyId: 1, code, gradingKey: nameAz, nameAz, nameEn: null, active: true, deletedAt: null, ...o });
const ROWS = [row(1, 'JF0001', 'Maliyyə', { nameEn: 'Finance' }), row(2, 'JF0002', 'Audit'), row(3, 'JF0003', 'Köhnə', { active: false }), row(4, 'JF0004', 'Silinmiş', { deletedAt: new Date() }), row(5, 'JF0005', 'Finance AZ', { nameEn: 'Audit' })];
const pick = (id: number | null, current: number | null = null) => { const r = checkRefChoice('family', id, [...ROWS, row(9, 'X', 'Other', { companyId: 2 })].find((x) => x.id === id), 1, current); return r.ok ? `ok:${r.row?.id ?? '-'}` : r.problem; };
const match = (text: string, current: number | null = null) => { const r = matchRefText('family', text, ROWS, current); return r.ok ? `ok:${r.row?.id ?? '-'}` : r.problem; };

describe('reference rule', () => {
  it('a choice by id: existing, active entries of the company; an inactive one only where the record has it', () => {
    expect(pick(null)).toBe('ok:-');
    expect(pick(1)).toBe('ok:1');
    expect(pick(999)).toBe('NOT_FOUND');
    expect(pick(4)).toBe('NOT_FOUND');          // soft-deleted
    expect(pick(9)).toBe('OTHER_COMPANY');
    expect(pick(3)).toBe('INACTIVE');            // a new assignment of an inactive entry
    expect(pick(3, 3)).toBe('ok:3');             // the record already has it: kept
  });
  it('a choice by text: code, AZ or EN name, case-insensitive; more than one entry is refused, not the first one taken', () => {
    expect(match('maliyyə')).toBe('ok:1');
    expect(match('JF0002')).toBe('ok:2');
    expect(match(' finance ')).toBe('ok:1');
    expect(match('FINANCE')).toBe('ok:1');      // English capitals (I → i)
    expect(match('MALİYYƏ')).toBe('ok:1');      // Azerbaijani capitals (İ → i)
    expect(match('')).toBe('ok:-');
    expect(match('Yoxdur')).toBe('NOT_FOUND');
    expect(match('Silinmiş')).toBe('NOT_FOUND');
    expect(match('audit')).toBe('AMBIGUOUS');    // AZ name of #2 and EN name of #5
    expect(match('Köhnə')).toBe('INACTIVE');
    expect(match('Köhnə', 3)).toBe('ok:3');
  });
});

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let I: typeof import('@/server/import/engine');
const user = { id: 1, name: 'B4.1 test', companyId: 1 };
const masters = async () => [await db.jobFamily.count(), await db.jobCategory.count(), await db.organisationalUnitType.count()];
const results = async () => createHash('sha256').update(JSON.stringify(await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, breakdown: true } }))).digest('hex');
async function stage(type: 'positions' | 'units', rows: (string | number)[][], mode: 'SKIP' | 'UPDATE' = 'SKIP') {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Import'); rows.forEach((r) => ws.addRow(r));
  const b = new Uint8Array(await wb.xlsx.writeBuffer());
  const s = await I.readSheet(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  const mapping = I.autoMap(s.headers, await I.fieldsFor(type));
  const run = await db.importRun.create({ data: { type, fileName: 'b41.xlsx', mode, allowScored: true, headers: JSON.stringify(s.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(s.rows), userId: user.id, userName: user.name } });
  return { run, plan: await I.buildPlan({ type, mode, allowScored: true, mapping, sheet: s, companyId: 1 }) };
}

describe('imports use existing entries only (isolated test database)', () => {
  beforeAll(async () => {
    testDb = await useTestDatabase('reference_rules');
    db = (await import('@/server/db')).db;
    I = await import('@/server/import/engine');
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('position import: matched entries are written as their key with the reference; unknown, ambiguous and newly assigned inactive entries are refused; nothing is created', async () => {
    // B4.5: a new position gets its PCODE automatically (a mapped test structure; rows carry an external key)
    await enableTestCoding(db);
    const before = await masters(), resultsBefore = await results();
    const unit = await db.orgUnit.findFirstOrThrow({ where: { level: 1, active: true, code: { not: null } }, orderBy: { id: 'asc' } });
    const fam = await db.jobFamily.findFirstOrThrow({ where: { companyId: 1, active: true }, orderBy: { id: 'asc' } });
    const cat = await db.jobCategory.findFirstOrThrow({ where: { companyId: 1, active: true }, orderBy: { id: 'asc' } });
    await db.jobFamily.update({ where: { id: fam.id }, data: { nameEn: 'B41 English family' } });
    const head = ['External key', 'Position title', 'Organisational unit code', 'Job family', 'Position category'];
    // by the English name and by the code
    const ok = await stage('positions', [head, ['B41-OK', 'B4.1 ok', unit.code!, 'b41 english FAMILY', cat.code]]);
    expect(ok.plan.items[0].action).toBe('create');
    await I.commitImport(ok.run.id, user, async () => {});
    const saved = await db.position.findFirstOrThrow({ where: { externalRef: 'B41-OK' } });
    expect([saved.jobFamily, saved.jobFamilyId, saved.positionCategory, saved.jobCategoryId]).toEqual([fam.nameAz, fam.id, cat.nameAz, cat.id]);
    // not found / ambiguous / inactive for a new position
    const other = await db.jobFamily.findFirstOrThrow({ where: { companyId: 1, id: { not: fam.id } } });
    await db.jobFamily.update({ where: { id: other.id }, data: { nameEn: fam.nameAz } }); // another entry's EN name = this AZ name
    const inactive = await db.jobCategory.findFirstOrThrow({ where: { companyId: 1, id: { not: cat.id } } });
    await db.jobCategory.update({ where: { id: inactive.id }, data: { active: false } });
    const bad = await stage('positions', [head,
      ['B41-NF', 'x', unit.code!, 'No such family', ''],
      ['B41-AMB', 'x', unit.code!, fam.nameAz, ''],
      ['B41-INA', 'x', unit.code!, '', inactive.nameAz]]);
    expect(bad.plan.items.map((i) => i.action)).toEqual(['error', 'error', 'error']);
    expect(bad.plan.issues.map((i) => i.code)).toEqual(['JOB_FAMILY_NOT_FOUND', 'VALUE_AMBIGUOUS', 'VALUE_INACTIVE']);
    expect(bad.plan.issues[0].reason).toBe('Job family not found — add it on the Lookups page first');
    // a position that already has the inactive category keeps it
    const holder = await db.position.findFirstOrThrow({ where: { jobCategoryId: inactive.id } });
    const keep = await stage('positions', [['Pcode', 'Position title', 'Position category'], [holder.pcode, `${holder.title} (B4.1)`, inactive.nameAz]], 'UPDATE');
    expect(keep.plan.items[0].action).toBe('update');
    await db.jobCategory.update({ where: { id: inactive.id }, data: { active: true } });
    await db.jobFamily.update({ where: { id: other.id }, data: { nameEn: other.nameEn } });
    expect(await masters()).toEqual(before);
    // the new position is not evaluated: the stored grading results are exactly the same
    expect(await results()).toBe(resultsBefore);
  }, 120000);

  it('unit import: an unknown type is refused and no type row is created', async () => {
    const before = await masters();
    const { plan } = await stage('units', [['Unit code', 'Name', 'Type', 'Level'], ['B41-U', 'B4.1 unit', 'Tamamilə yeni növ', 1]]);
    expect(plan.items[0].action).toBe('error');
    expect(plan.issues[0]).toMatchObject({ code: 'UNIT_TYPE_NOT_FOUND', reason: 'Organisational unit type not found — add it on the Lookups page first' });
    expect(await masters()).toEqual(before);
  });

  it('the Lookups page creates entries: next code, audited; a name in use is refused', async () => {
    const { createJobRef } = await import('@/core/lookups');
    const last = await db.jobFamily.findMany({ where: { companyId: 1 }, select: { code: true } });
    const next = Math.max(...last.map((c) => Number(c.code.slice(2)) || 0)) + 1;
    const fam = await createJobRef(1, 'family', { nameAz: 'B4.1 yeni ailə', nameEn: 'B4.1 new family', groupName: 'B4.1' }, user);
    expect(fam.code).toBe(`JF${String(next).padStart(4, '0')}`);
    expect(await db.auditLog.count({ where: { entity: 'Job family', entityId: String(fam.id), action: 'CREATE' } })).toBe(1);
    await expect(createJobRef(1, 'family', { nameAz: 'b4.1 YENİ AİLƏ', nameEn: null }, user)).rejects.toThrow('Another entry already uses this name or code.');
    await expect(createJobRef(1, 'family', { nameAz: 'Something', nameEn: fam.code }, user)).rejects.toThrow('Another entry already uses this name or code.');
    const cat = await createJobRef(1, 'category', { nameAz: 'B4.1 yeni kateqoriya', nameEn: null }, user);
    expect(cat.code.startsWith('JC')).toBe(true);
  });
});
