// Model comparison with assumptions for the indicator that has no data (leadership experience).
// Runs against a copy of the database and checks that nothing is ever written.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let runComparison: typeof import('@/server/compare').runComparison;
let baselineId: number, scenarioId: number, management: string[], mgmtCount: number;
const CODE = 'leadership_experience';

const form = (fields: Record<string, string | string[] | File>) => {
  const fd = new FormData();
  fd.set('baselineId', String(baselineId)); fd.set('scenarioId', String(scenarioId)); fd.set('indicator', CODE);
  for (const [k, v] of Object.entries(fields)) (Array.isArray(v) ? v : [v]).forEach((x) => fd.append(k, x));
  return fd;
};
const state = async () => JSON.stringify({
  versions: await db.modelVersion.findMany({ orderBy: { id: 'asc' } }),
  inputs: await db.assessmentInput.count(), assessments: await db.assessment.count(), audit: await db.auditLog.count(),
  results: (await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => r.breakdown + r.grade + r.salaryMid),
  factors: await db.factor.findMany({ orderBy: { id: 'asc' } }), options: await db.factorOption.findMany({ orderBy: { id: 'asc' } }),
});
let initial: string;

beforeAll(async () => {
  testDb = await useTestDatabase('compare');
  db = (await import('@/server/db')).db;
  runComparison = (await import('@/server/compare')).runComparison;
  baselineId = (await db.modelVersion.findFirstOrThrow({ where: { status: 'ACTIVE' } })).id;
  scenarioId = (await db.modelVersion.findFirstOrThrow({ where: { status: 'DRAFT', factors: { some: { code: CODE } } } })).id;
  const mgmt = await db.position.findMany({ where: { active: true, categoryL2: 'Rəhbər' } });
  management = [...new Set(mgmt.map((p) => p.positionCategory))];
  mgmtCount = await db.position.count({ where: { active: true, positionCategory: { in: management } } });
  initial = await state();
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('model comparison with assumptions', () => {
  it('all positions = 0: counts add up and the indicator has no effect', async () => {
    const d = await runComparison(form({ mode: 'zero' }), 'ADMIN');
    const s = d.scenarios[0];
    expect(s.stats.total).toBe(290);
    expect(s.stats.up + s.stats.down + s.stats.unchanged).toBe(290);
    expect(s.stats.distribution.reduce((a, x) => a + x.before, 0)).toBe(290);
    expect(s.stats.distribution.reduce((a, x) => a + x.after, 0)).toBe(290);
    expect(s.stats.annualAfter).toBe(s.stats.monthlyAfter * 12);
    expect(s.indicator).toMatchObject({ gradeChanged: 0, maxPointsAdded: 0, monthlyDelta: 0 });
    expect(d.indicatorMaxPoints).toBeCloseTo(100 * 0.5 * 0.55 * 0.2, 9);
  });

  it('scenario ladder: one scenario per option of the model, scored with the model’s own coefficients', async () => {
    const d = await runComparison(form({ mode: 'ladder', mgmtCategory: management }), 'ADMIN');
    const options = await db.factorOption.findMany({ where: { factor: { modelVersionId: scenarioId, code: CODE } }, orderBy: { sortOrder: 'asc' } });
    expect(d.scenarios.length).toBe(options.length);
    d.scenarios.forEach((s, k) => {
      expect(s.assigned).toBe(mgmtCount);
      expect(s.indicator.maxPointsAdded).toBeCloseTo(Number(options[k].coefficient) * d.indicatorMaxPoints, 9);
    });
    // the lowest level scores 0, so it must equal the all-zero comparison
    const zero = (await runComparison(form({ mode: 'zero' }), 'ADMIN')).scenarios[0];
    expect(d.scenarios[0].stats).toEqual(zero.stats);
    // average score rises with every level
    for (let k = 1; k < d.scenarios.length; k++) expect(d.scenarios[k].stats.avgScoreAfter).toBeGreaterThan(d.scenarios[k - 1].stats.avgScoreAfter);
  });

  it('management only, with a separate value for everyone else', async () => {
    const d = await runComparison(form({ mode: 'management', mgmtCategory: management, mgmtValue: '5 il', otherValue: '1 il' }), 'ADMIN');
    expect(d.scenarios[0].assigned).toBe(290);
    expect(d.scenarios[0].scoring).toBe(290);
  });

  it('custom value by position affects exactly that position’s score', async () => {
    const p = await db.position.findFirstOrThrow({ where: { active: true, categoryL2: 'Rəhbər' } });
    const d = await runComparison(form({ mode: 'custom', custom: JSON.stringify({ [p.pcode]: '5 il və yuxarı' }) }), 'ADMIN');
    const s = d.scenarios[0];
    expect(s.assigned).toBe(1);
    expect(s.scoring).toBe(1);
    expect(s.movers.find((m) => m.pcode === p.pcode)!.points).toBeCloseTo(d.indicatorMaxPoints, 9);
  });

  it('import from Excel: valid rows are used, unknown Pcodes and invalid values are reported and skipped', async () => {
    const [a, b] = await db.position.findMany({ where: { active: true }, take: 2 });
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Values');
    ws.addRows([['Pcode', 'Position', 'Rəhbər vəzifədə iş stajı'], [a.pcode, 'x', '3 il'], [b.pcode, 'x', '10+ years'], ['NOPE', 'x', '1 il']]);
    const file = new File([await wb.xlsx.writeBuffer()], 'values.xlsx');
    const d = await runComparison(form({ mode: 'import', file }), 'ADMIN');
    expect(d.scenarios[0].assigned).toBe(1);
    expect(d.notes.join(' ')).toMatch(/NOPE/);
    expect(d.notes.join(' ')).toMatch(/10\+ years/);
  });

  it('rejects values that are not options of the model, and drafts for non-administrators', async () => {
    await expect(runComparison(form({ mode: 'management', mgmtCategory: management, mgmtValue: '10+ years' }), 'ADMIN')).rejects.toThrow(/not an option/);
    await expect(runComparison(form({ mode: 'zero' }), 'VIEWER')).rejects.toThrow(/administrators/);
  });

  it('wrote nothing: versions, rules, answers, results and audit log are identical', async () => {
    expect(await state()).toBe(initial);
  });
});
