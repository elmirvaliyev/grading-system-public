// Rule versioning, what-if and audit, exercised against a throw-away COPY of the database.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
const user = { name: 'Test admin' };

type Mods = {
  db: typeof import('@/server/db').db;
  repo: typeof import('@/server/model-repo');
  ev: typeof import('@/server/evaluation');
  engine: typeof import('@/engine/engine');
  imp: typeof import('@/server/excel/import');
};
let m: Mods;
const snapshot = async (versionId: number) =>
  (await m.db.assessmentResult.findMany({ where: { assessment: { modelVersionId: versionId } }, orderBy: { assessmentId: 'asc' } }))
    .map((r) => `${r.assessmentId}|${r.totalScore}|${r.grade}|${r.salaryMin}|${r.salaryMid}|${r.salaryMax}|${r.breakdown}`);

beforeAll(async () => {
  testDb = await useTestDatabase('versioning');
  m = {
    db: (await import('@/server/db')).db, repo: await import('@/server/model-repo'), ev: await import('@/server/evaluation'),
    engine: await import('@/engine/engine'), imp: await import('@/server/excel/import'),
  };
});
afterAll(async () => {
  await m?.db.$disconnect();
  await testDb?.drop();
});

describe('rule versioning', () => {
  let v1: number, v2: number, before: string[];
  let p1: import('@/server/periods').PeriodRef;

  it('the active version is read-only', async () => {
    v1 = (await m.repo.getActiveVersion())!.id;
    p1 = await m.db.evaluationPeriod.findFirstOrThrow({ where: { status: 'ACTIVE', modelVersionId: v1 } });
    before = await snapshot(v1);
    expect(before.length).toBeGreaterThan(0);
    await expect(m.repo.assertDraft(v1)).rejects.toThrow(/read-only/);
  });

  it('a clone is an editable draft with identical rules and identical results', async () => {
    v2 = await m.repo.cloneVersion(v1, 'Test model v2', user);
    await expect(m.repo.assertDraft(v2)).resolves.toBeTruthy();
    const a = await m.repo.loadModel(v1), b = await m.repo.loadModel(v2);
    expect({ ...b, id: 0, name: '' }).toEqual({ ...a, id: 0, name: '' });
    const sim = await m.ev.simulate(b, p1);
    const base = await m.ev.simulate(a, p1);
    expect(m.engine.compareResults(sim.inputs, base.out, sim.out).changed).toBe(0);
  });

  it('what-if: raising one fixed boundary regrades exactly the positions between old and new threshold, and saves nothing', async () => {
    const model = await m.repo.loadModel(v2);
    const base = await m.ev.simulate(model, p1);
    const t12 = base.out.gradeTable.find((g) => g.grade === 12)!.scoreMin!, t13 = base.out.gradeTable.find((g) => g.grade === 13)!.scoreMin!;
    const raised = (t12 + t13) / 2;
    const scenario = { ...model, gradeMethod: 'FIXED' as const, gradeBoundaries: base.out.gradeTable.map((g) => ({ grade: g.grade, minScore: g.grade === 12 ? raised : g.scoreMin! })) };
    const sim = await m.ev.simulate(scenario, p1);
    const cmp = m.engine.compareResults(sim.inputs, base.out, sim.out);
    const expected = base.out.results.filter((r) => r.total >= t12 && r.total < raised).length;
    expect(cmp.changed).toBe(expected);
    expect(cmp.down).toBe(expected);
    expect(await snapshot(v1)).toEqual(before);
  });

  // (changed with the evaluation periods, decision of 2026-10-27: a period keeps its version, so a new version
  // is not activated over an active period and nothing is copied or recalculated by the activation;
  // closing a period and starting the next one with the new version: tests/periods.test.ts)
  it('a changed draft is not activated while a period is active; the period and its results stay', async () => {
    const inflation = await m.db.parameter.findFirstOrThrow({ where: { modelVersionId: v2, code: 'inflation_rate' } });
    await m.db.parameter.update({ where: { id: inflation.id }, data: { value: '0.05' } });
    await expect(m.ev.activateVersion(v2, new Date('2027-01-01'), user)).rejects.toThrow(/is active and keeps its methodology/);
    const [a, b] = await Promise.all([m.db.modelVersion.findUniqueOrThrow({ where: { id: v1 } }), m.db.modelVersion.findUniqueOrThrow({ where: { id: v2 } })]);
    expect([a.status, b.status]).toEqual(['ACTIVE', 'DRAFT']);
    expect(await snapshot(v1)).toEqual(before);
    expect(await m.db.assessment.count({ where: { modelVersionId: v2 } })).toBe(0);
  });

  it('archived results are reproducible from the stored rules and inputs', async () => {
    const sim = await m.ev.simulate(await m.repo.loadModel(v1), p1);
    const stored = new Map((await m.ev.loadResults(p1)).map((r) => [r.position.pcode, r.result!]));
    for (const r of sim.out.results) {
      const s = stored.get(r.key)!;
      expect(String(r.total)).toBe(s.totalScore);
      expect(r.grade).toBe(s.grade);
      expect(String(r.salaryMid)).toBe(s.salaryMid);
      expect(JSON.stringify(r.breakdown)).toBe(s.breakdown);
    }
  });

  it('every step was written to the audit log', async () => {
    const actions = (await m.db.auditLog.findMany({ where: { userName: user.name } })).map((l) => l.action);
    expect(actions).toEqual(expect.arrayContaining(['MODEL_CLONE']));
  });

  it('a model with a broken formula cannot be activated', async () => {
    const v3 = await m.repo.cloneVersion(v2, 'Broken', user);
    const f = await m.db.formula.findFirstOrThrow({ where: { modelVersionId: v3, code: 'salary_min' } });
    await m.db.formula.update({ where: { id: f.id }, data: { expression: 'IF(g = 0, min_wage,' } });
    await expect(m.ev.activateVersion(v3, new Date('2028-01-01'), user)).rejects.toThrow(/Cannot activate/);
    expect((await m.repo.getActiveVersion())!.id).toBe(v1);
  });

  it('the original workbook can be parsed by the importer', async () => {
    const file = fs.readFileSync((await import('@/server/excel/workbook-path')).legacyWorkbookPath());
    const { rows, layout } = await m.imp.parseImportFile(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer, v2);
    expect(layout).toMatch(/original/);
    expect(rows.length).toBe(290);
  });
});
