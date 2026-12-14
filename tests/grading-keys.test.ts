// Roadmap B4.2 — the grading key of job families and categories is separate from their display names:
// renaming changes no attribute, result or B0 check; the key never changes through an edit or an import;
// keys are unique under the engine's comparison; the model hint is the engine's own matching.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let I: typeof import('@/server/import/engine');
let L: typeof import('@/core/lookups');
const user = { id: 1, name: 'B4.2 test', companyId: 1 };
const results = async () => createHash('sha256').update(JSON.stringify(await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, totalPct: true, grade: true, salaryMin: true, salaryMid: true, salaryMax: true, breakdown: true, calculatedAt: true } }))).digest('hex');
async function stage(type: 'positions' | 'jobFamilies', rows: (string | number)[][], mode: 'SKIP' | 'UPDATE' = 'UPDATE') {
  const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Import'); rows.forEach((r) => ws.addRow(r));
  const b = new Uint8Array(await wb.xlsx.writeBuffer());
  const s = await I.readSheet(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
  const mapping = I.autoMap(s.headers, await I.fieldsFor(type));
  const run = await db.importRun.create({ data: { type, fileName: 'b42.xlsx', mode, allowScored: true, headers: JSON.stringify(s.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(s.rows), userId: user.id, userName: user.name } });
  return { run, plan: await I.buildPlan({ type, mode, allowScored: true, mapping, sheet: s, companyId: 1 }) };
}

describe('grading keys (isolated test database)', () => {
  beforeAll(async () => {
    testDb = await useTestDatabase('grading_keys');
    db = (await import('@/server/db')).db;
    I = await import('@/server/import/engine');
    L = await import('@/core/lookups');
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('every entry has a key; the positions’ texts are copies of it', async () => {
    for (const repo of [db.jobFamily, db.jobCategory] as (typeof db.jobFamily)[]) {
      const rows = await repo.findMany({ include: { positions: { select: { jobFamily: true, positionCategory: true } } } });
      expect(rows.length).toBeGreaterThan(5);
      for (const r of rows) expect(r.gradingKey).toBe(r.nameAz); // the reference data: key = the original name
    }
  });

  it('renaming the AZ and EN names changes no attribute, no result, no B0 check, and recalculates nothing', async () => {
    const { GRADING_INCLUDE, gradingAttributes } = await import('@/core/grading-attributes');
    const { consistencyReport } = await import('@/core/consistency');
    const attrs = async () => JSON.stringify((await db.position.findMany({ include: GRADING_INCLUDE, orderBy: { id: 'asc' } })).map((p) => gradingAttributes(p)));
    const [a0, r0] = [await attrs(), await results()];
    const fam = await db.jobFamily.findFirstOrThrow({ where: { positions: { some: { assessments: { some: {} } } } }, orderBy: { id: 'asc' } });
    const cat = await db.jobCategory.findFirstOrThrow({ where: { positions: { some: { assessments: { some: {} } } } }, orderBy: { id: 'asc' } });
    const auditBefore = await db.auditLog.count();
    await L.saveJobRef(1, 'family', fam.id, { nameAz: 'B4.2 tamamilə yeni ad', nameEn: 'B4.2 brand new name', active: true }, user);
    await L.saveJobRef(1, 'category', cat.id, { nameAz: 'B4.2 yeni kateqoriya adı', nameEn: 'B4.2 new category name', active: true }, user);
    expect((await db.jobFamily.findUniqueOrThrow({ where: { id: fam.id } })).gradingKey).toBe(fam.gradingKey);
    expect(await attrs()).toBe(a0);
    expect(await results()).toBe(r0); // calculatedAt included: nothing was recalculated
    expect((await consistencyReport(1, null)).filter((i) => i.relation === 'family' || i.relation === 'category')).toEqual([]);
    const logged = await db.auditLog.findMany({ where: { id: { gt: 0 } }, orderBy: { id: 'desc' }, take: (await db.auditLog.count()) - auditBefore });
    expect(logged.map((l) => `${l.entity}.${l.field}`).sort()).toEqual(['Job category.nameAz', 'Job category.nameEn', 'Job family.nameAz', 'Job family.nameEn']);
    // the position form and the position import write the KEY, also when the entry is found by its new name
    const unit = await db.orgUnit.findFirstOrThrow({ where: { level: 1, active: true, code: { not: null } }, orderBy: { id: 'asc' } });
    // (B4.5: a new position gets its PCODE automatically — a mapped test structure, the row has an external key)
    await enableTestCoding(db);
    const imp = await stage('positions', [['External key', 'Position title', 'Organisational unit code', 'Job family'], ['B42-NEW', 'B4.2 new', unit.code!, 'b4.2 brand new NAME']], 'SKIP');
    expect(imp.plan.items[0].action).toBe('create');
    await I.commitImport(imp.run.id, user, async () => {});
    const created = await db.position.findFirstOrThrow({ where: { externalRef: 'B42-NEW' } });
    expect([created.jobFamily, created.jobFamilyId]).toEqual([fam.gradingKey, fam.id]);
    const { refKey } = await import('@/core/reference-rules');
    expect(refKey('family', { ...fam, nameAz: 'B4.2 tamamilə yeni ad', gradingKey: fam.gradingKey })).toBe(fam.gradingKey);
  }, 120000);

  it('keys are unique under the engine’s comparison; names must not collide with another entry’s code, key or name', async () => {
    const { fold } = await import('@/engine/expression');
    // a key in mixed case, and the same key in other cases (ə, ş, ç and ASCII letters fold the same way in the engine)
    const fam = await L.createJobRef(1, 'family', { nameAz: 'B4.2 Əsas Şəbəkə', nameEn: null, gradingKey: 'B4.2 Əsas Şəbəkə' }, user);
    const other = await db.jobFamily.findFirstOrThrow({ where: { companyId: 1, id: { not: fam.id } }, orderBy: { id: 'asc' } });
    const variant = 'b4.2 əsas ŞƏBƏKƏ';
    expect(fold(variant)).toBe(fold(fam.gradingKey));                 // the engine would treat them as the same option
    await expect(L.createJobRef(1, 'family', { nameAz: 'B4.2 unique name', nameEn: null, gradingKey: variant }, user)).rejects.toThrow('Another entry already has this grading key');
    await expect(L.saveJobRef(1, 'family', fam.id, { nameAz: other.nameAz, nameEn: null, active: true }, user)).rejects.toThrow('Another entry already uses this name or code.');
    await expect(L.saveJobRef(1, 'family', fam.id, { nameAz: 'B4.2 x', nameEn: other.gradingKey, active: true }, user)).rejects.toThrow('Another entry already uses this name or code.');
    // a new entry: key explicit or the AZ name; it gets no model option (no score) by itself
    const created = await L.createJobRef(1, 'family', { nameAz: 'B4.2 göstərim adı', nameEn: null, gradingKey: 'B4.2 açar' }, user);
    expect([created.gradingKey, created.nameAz]).toEqual(['B4.2 açar', 'B4.2 göstərim adı']);
    const { attributeMatcher } = await import('@/core/model-match');
    const { loadModel } = await import('@/server/model-repo');
    const active = await db.modelVersion.findFirstOrThrow({ where: { status: 'ACTIVE' } });
    expect(attributeMatcher(await loadModel(active.id), 'job_family')(created.gradingKey).kind).toBe('NO_OPTION');
  });

  it('the lookup import renames display names but never changes a key; a different key for an existing entry is refused', async () => {
    const fam = await db.jobFamily.findFirstOrThrow({ where: { companyId: 1, code: { startsWith: 'JF' } }, orderBy: { id: 'desc' } });
    const head = ['Code', 'Name (AZ)', 'Grading key', 'Name (EN)'];
    const refused = await stage('jobFamilies', [head, [fam.code, fam.nameAz, `${fam.gradingKey} (changed)`, '']]);
    expect(refused.plan.items[0].action).toBe('error');
    expect(refused.plan.issues[0]).toMatchObject({ code: 'IMMUTABLE_KEY' });
    const rename = await stage('jobFamilies', [head, [fam.code, 'B4.2 idxal adı', '', 'B4.2 import name']]);
    expect(rename.plan.items[0].action).toBe('update');
    await I.commitImport(rename.run.id, user, async () => {});
    const after = await db.jobFamily.findUniqueOrThrow({ where: { id: fam.id } });
    expect([after.gradingKey, after.nameAz, after.nameEn]).toEqual([fam.gradingKey, 'B4.2 idxal adı', 'B4.2 import name']);
    // an older file (title "Job family (AZ, scored text)") still maps, and creates with key = AZ name
    const old = await stage('jobFamilies', [['Job family (AZ, scored text)', 'Name (EN)'], ['B4.2 köhnə fayl', 'B4.2 old file']], 'SKIP');
    expect(old.plan.items[0].action).toBe('create');
    await I.commitImport(old.run.id, user, async () => {});
    expect((await db.jobFamily.findFirstOrThrow({ where: { nameAz: 'B4.2 köhnə fayl' } })).gradingKey).toBe('B4.2 köhnə fayl');
  });

  it('the model hint is the engine’s own result: “no option” exactly where the engine scores the indicator 0', async () => {
    const { attributeMatcher } = await import('@/core/model-match');
    const { loadModel } = await import('@/server/model-repo');
    const { loadPopulation } = await import('@/server/evaluation');
    const { evaluatePopulation } = await import('@/engine/engine');
    const active = await db.modelVersion.findFirstOrThrow({ where: { status: 'ACTIVE' } });
    const model = await loadModel(active.id);
    const population = await loadPopulation(await db.evaluationPeriod.findFirstOrThrow({ where: { status: 'ACTIVE', modelVersionId: active.id } }));
    const out = evaluatePopulation(model, population.map((p) => p.input));
    const node = (b: { code: string; children?: unknown[] }, code: string): { coefficient?: number; matched?: boolean } | undefined => {
      if (b.code === code) return b as never;
      for (const c of (b.children ?? []) as { code: string; children?: unknown[] }[]) { const hit = node(c, code); if (hit) return hit; }
      return undefined;
    };
    let compared = 0;
    for (const [attr, code] of [['job_family', 'job_family'], ['position_category', 'position_category']] as const) {
      const match = attributeMatcher(model, attr);
      population.forEach((p, i) => {
        const n = node(out.results[i].breakdown as never, code)!;
        const m = match(p.input.attributes[attr]);
        expect(m.kind === 'NO_OPTION').toBe(n.matched === false);
        if (m.kind === 'MATCHED') expect(m.coefficient).toBe(n.coefficient);
        compared++;
      });
    }
    expect(compared).toBeGreaterThan(400);
  }, 120000);
});
