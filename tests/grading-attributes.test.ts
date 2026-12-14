// Roadmap B3 — the engine attributes come from the ID sources through one adapter
// (src/core/grading-attributes.ts). Same attributes and bit-identical results as the texts before;
// a missing or conflicting reference is refused, never replaced; AZ/EN display names do not count.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { useTestDatabase } from './helpers/database';
import { gradingAttributes, legacyAttributes, type AttrPosition, type AttrUnit } from '../src/core/grading-attributes';

const unit = (o: Partial<AttrUnit> = {}): AttrUnit => ({ companyId: 1, name: 'Maliyyə', type: 'Departament', unitTypeId: 2, unitType: { companyId: 1, code: 'Departament' }, ...o });
const pos = (o: Partial<AttrPosition> = {}): AttrPosition => ({
  pcode: 'P1', companyId: 1, unit1: unit(), unit2: null, unit3: null, categoryL1: 'A', categoryL2: 'Rəhbər', jobFamilyGroup: 'G',
  positionCategory: 'Mütəxəssis', jobCategoryId: 5, jobCategoryRef: { companyId: 1, gradingKey: 'Mütəxəssis', deletedAt: null },
  jobFamily: 'Maliyyə', jobFamilyId: 7, jobFamilyRef: { companyId: 1, gradingKey: 'Maliyyə', deletedAt: null }, ...o,
});
const kinds = (p: AttrPosition) => gradingAttributes(p).conflicts.map((c) => `${c.attribute}:${c.kind}`);

describe('adapter rules', () => {
  it('a consistent position gives the same attributes as the texts, read from the references', () => {
    const r = gradingAttributes(pos());
    expect(r.conflicts).toEqual([]);
    expect(r.attributes).toEqual(legacyAttributes(pos()));
    expect(r.attributes).toMatchObject({ unit1_type: 'Departament', position_category: 'Mütəxəssis', job_family: 'Maliyyə', unit2_type: '', unit2_name: '' });
  });
  it('blank values without a reference stay exactly as stored and are no conflict', () => {
    const p = pos({ positionCategory: '', jobCategoryId: null, jobCategoryRef: null, jobFamily: ' ', jobFamilyId: null, jobFamilyRef: null, unit1: unit({ type: '', unitTypeId: null, unitType: null }) });
    expect(kinds(p)).toEqual([]);
    expect(gradingAttributes(p).attributes).toEqual(legacyAttributes(p));
  });
  it('a missing reference, a deleted or foreign one and a differing text are reported, never replaced', () => {
    expect(kinds(pos({ jobCategoryId: null, jobCategoryRef: null }))).toEqual(['position_category:EMPTY']);
    expect(kinds(pos({ jobFamilyRef: { companyId: 1, gradingKey: 'Maliyyə', deletedAt: new Date() } }))).toEqual(['job_family:MISSING_REF']);
    expect(kinds(pos({ jobFamilyRef: { companyId: 2, gradingKey: 'Maliyyə', deletedAt: null } }))).toEqual(['job_family:CROSS_COMPANY']);
    expect(kinds(pos({ positionCategory: 'Rəhbər' }))).toEqual(['position_category:MISMATCH']);
    expect(kinds(pos({ positionCategory: '' }))).toEqual(['position_category:EMPTY']);
    expect(kinds(pos({ unit1: unit({ unitTypeId: null, unitType: null }) }))).toEqual(['unit1_type:EMPTY']);
    expect(kinds(pos({ unit1: unit({ unitType: { companyId: 1, code: 'Şöbə' } }) }))).toEqual(['unit1_type:MISMATCH']);
    expect(kinds(pos({ unit1: unit({ unitType: { companyId: 2, code: 'Departament' } }) }))).toEqual(['unit1_type:CROSS_COMPANY']);
    // the value of a conflicting attribute is not taken from the other side
    expect(gradingAttributes(pos({ positionCategory: 'Rəhbər' })).attributes.position_category).toBe('Rəhbər');
  });
});

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let E: typeof import('@/server/evaluation');
let versionId: number;
let period: import('@/server/periods').PeriodRef;
const user = { id: 1, name: 'B3 test', companyId: 1 };
const resultsHash = async () => createHash('sha256').update(JSON.stringify(await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, totalPct: true, grade: true, salaryMin: true, salaryMid: true, salaryMax: true, maxScore: true, breakdown: true } }))).digest('hex');
/** recalculates in a transaction, as the application does; a refusal rolls everything back */
const recalc = () => db.$transaction((tx) => E.recalculate(period, tx), { timeout: 120000 });

describe('grading from the ID sources (isolated test database)', () => {
  beforeAll(async () => {
    testDb = await useTestDatabase('grading_attributes');
    db = (await import('@/server/db')).db;
    E = await import('@/server/evaluation');
    versionId = (await db.modelVersion.findFirstOrThrow({ where: { status: 'ACTIVE' } })).id;
    period = await db.evaluationPeriod.findFirstOrThrow({ where: { status: 'ACTIVE' } });
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('every position: the same attributes as before; recalculation stores nothing new (bit-identical)', async () => {
    const { GRADING_INCLUDE } = await import('@/core/grading-attributes');
    const positions = await db.position.findMany({ include: GRADING_INCLUDE });
    expect(positions.length).toBeGreaterThan(200);
    for (const p of positions) {
      const r = gradingAttributes(p);
      expect(r.conflicts).toEqual([]);
      expect(r.attributes).toEqual(legacyAttributes(p));
    }
    const before = await resultsHash();
    const res = await recalc();
    expect(res.updated).toBe(0);
    expect(await resultsHash()).toBe(before);
  }, 120000);

  it('a missing ID refuses the calculation; nothing changes; the budget view still works', async () => {
    const p = await db.position.findFirstOrThrow({ where: { active: true, jobCategoryId: { not: null }, assessments: { some: { modelVersionId: versionId } } }, orderBy: { id: 'asc' } });
    const before = await resultsHash();
    await db.position.update({ where: { id: p.id }, data: { jobCategoryId: null } });
    const err = await recalc().catch((e) => e);
    expect(err).toBeInstanceOf(E.AttributeConflictError);
    expect((err as InstanceType<typeof E.AttributeConflictError>).conflicts).toEqual([expect.objectContaining({ pcode: p.pcode, attribute: 'position_category', kind: 'EMPTY' })]);
    expect((err as Error).message).toContain('Grading was not calculated');
    expect(await resultsHash()).toBe(before);
    const { getBudget } = await import('@/server/views');
    expect((await getBudget(period, null)).rows.length).toBeGreaterThan(0);
    await db.position.update({ where: { id: p.id }, data: { jobCategoryId: p.jobCategoryId } });
  }, 120000);

  it('a conflicting text and ID is refused (category text, unit type), not resolved either way', async () => {
    const before = await resultsHash();
    const p = await db.position.findFirstOrThrow({ where: { active: true, jobCategoryId: { not: null }, assessments: { some: { modelVersionId: versionId } } }, orderBy: { id: 'desc' } });
    await db.position.update({ where: { id: p.id }, data: { positionCategory: `${p.positionCategory} (changed)` } });
    expect(((await recalc().catch((e) => e)) as InstanceType<typeof E.AttributeConflictError>).conflicts).toEqual([expect.objectContaining({ pcode: p.pcode, attribute: 'position_category', kind: 'MISMATCH' })]);
    await db.position.update({ where: { id: p.id }, data: { positionCategory: p.positionCategory } });

    const u = await db.orgUnit.findFirstOrThrow({ where: { level: 1, type: 'Departament', positions1: { some: { active: true } } }, orderBy: { id: 'asc' } });
    const other = await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, code: { not: u.type } } });
    await db.orgUnit.update({ where: { id: u.id }, data: { unitTypeId: other.id } });
    const err = (await recalc().catch((e) => e)) as InstanceType<typeof E.AttributeConflictError>;
    expect(err).toBeInstanceOf(E.AttributeConflictError);
    expect(err.conflicts.every((c) => c.attribute === 'unit1_type' && c.kind === 'MISMATCH' && c.text === u.type && c.idValue === other.code)).toBe(true);
    await db.orgUnit.update({ where: { id: u.id }, data: { unitTypeId: u.unitTypeId } });
    expect(await resultsHash()).toBe(before);
    expect((await recalc()).updated).toBe(0);
  }, 120000);

  it('renaming AZ/EN display names (unit type, job family, job category, unit EN name) changes no attribute and no result', async () => {
    const { saveUnitType, saveJobRef } = await import('@/core/lookups');
    const { GRADING_INCLUDE } = await import('@/core/grading-attributes');
    const attrs = async () => JSON.stringify((await db.position.findMany({ include: GRADING_INCLUDE, orderBy: { id: 'asc' } })).map((p) => gradingAttributes(p)));
    const beforeAttrs = await attrs(), before = await resultsHash();
    const type = await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, code: 'Departament' } });
    // the code is the key: a different code in the input is ignored for an existing type
    await saveUnitType(1, type.id, { code: 'Changed', nameAz: 'Departament (yeni ad)', nameEn: 'Department (renamed)', sortOrder: null, active: true }, user);
    const fam = await db.jobFamily.findFirstOrThrow({ where: { companyId: 1, positions: { some: {} } } });
    await saveJobRef(1, 'family', fam.id, { nameAz: `${fam.nameAz} (yeni ad)`, nameEn: 'Renamed family', active: true }, user); // B4.2: the AZ name too
    const cat = await db.jobCategory.findFirstOrThrow({ where: { companyId: 1, positions: { some: {} } } });
    await saveJobRef(1, 'category', cat.id, { nameAz: `${cat.nameAz} (yeni ad)`, nameEn: 'Renamed category', active: false }, user);
    const unit1 = await db.orgUnit.findFirstOrThrow({ where: { positions1: { some: {} } } });
    await db.orgUnit.update({ where: { id: unit1.id }, data: { nameEn: 'Renamed unit (EN)' } });
    expect((await db.organisationalUnitType.findUniqueOrThrow({ where: { id: type.id } })).code).toBe('Departament');
    expect(await attrs()).toBe(beforeAttrs);
    expect((await recalc()).updated).toBe(0);
    expect(await resultsHash()).toBe(before);
  }, 120000);

  it('the unit import writes the type code together with its reference; an unknown type text is refused, not created (B4.1)', async () => {
    const I = await import('@/server/import/engine');
    const run = async (rows: (string | number)[][]) => {
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Import');
      rows.forEach((r) => ws.addRow(r));
      const bytes = new Uint8Array(await wb.xlsx.writeBuffer());
      const s = await I.readSheet(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      const mapping = I.autoMap(s.headers, await I.fieldsFor('units'));
      const r = await db.importRun.create({ data: { type: 'units', fileName: 'b3.xlsx', mode: 'SKIP', allowScored: false, headers: JSON.stringify(s.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(s.rows), userId: user.id, userName: user.name } });
      return I.commitImport(r.id, user, async () => {});
    };
    const typesBefore = await db.organisationalUnitType.count();
    const refused = await run([['Unit code', 'Name', 'Type', 'Level'], ['B3-NEWTYPE', 'B3 unit with a new type', 'B3 növ', 1]]);
    expect(refused.rowsFailed).toBe(1);
    expect(await db.orgUnit.findFirst({ where: { code: 'B3-NEWTYPE' } })).toBeNull();
    expect(await db.organisationalUnitType.count()).toBe(typesBefore);
    // an existing type given by its English name: the unit gets the type's code and reference
    const division = await db.organisationalUnitType.findFirstOrThrow({ where: { code: 'Şöbə' } });
    const parent = await db.orgUnit.findFirstOrThrow({ where: { level: 1, code: { not: null } }, orderBy: { id: 'asc' } });
    await run([['Unit code', 'Name', 'Type', 'Level', 'Parent unit code'], ['B3-EN', 'B3 unit by English type', division.nameEn, 2, parent.code!]]);
    const created = await db.orgUnit.findFirstOrThrow({ where: { code: 'B3-EN' }, include: { unitType: true } });
    expect([created.type, created.unitType?.code]).toEqual(['Şöbə', 'Şöbə']);
    const { consistencyReport } = await import('@/core/consistency');
    expect((await consistencyReport(1, null)).filter((i) => i.relation === 'unitType')).toEqual([]);
  }, 120000);
});
