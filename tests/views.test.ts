// The lean loader of the result lists (getResultViews, no breakdown) returns exactly what the full
// loader (loadResults) gave before: same rows, order, values and scope filter. Isolated test database.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;

describe('result list loader', () => {
  beforeAll(async () => {
    testDb = await useTestDatabase('views');
    db = (await import('@/server/db')).db;
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('gives the same views as the full loader, for the whole organisation and for a scope', async () => {
    const { getResultViews } = await import('@/server/views');
    const { loadResults } = await import('@/server/evaluation');
    const { inScope, resolveScope } = await import('@/server/scope');
    const { num, numOrNull } = await import('@/server/db');
    const v = (await db.evaluationPeriod.findFirstOrThrow({ where: { status: 'ACTIVE' } })) as import('@/server/periods').PeriodRef & { modelVersionId: number };
    // the mapping as it was, on the full rows
    const before = async (scope: Parameters<typeof inScope>[0]) => (await loadResults(v)).filter((a) => inScope(scope, a.position)).map((a) => ({
      assessmentId: a.id, positionId: a.positionId, pcode: a.position.pcode, title: a.position.titleDetail || a.position.title,
      unit1: a.position.unit1?.name ?? '', unit2: a.position.unit2?.name ?? '', unit3: a.position.unit3?.name ?? '',
      unit1Id: a.position.unit1Id, unit2Id: a.position.unit2Id, unit3Id: a.position.unit3Id,
      positionCategory: a.position.positionCategory, jobFamily: a.position.jobFamily,
      headcount: a.position.headcount, currentBudget: num(a.position.currentBudget),
      marketMin: numOrNull(a.position.marketMin), marketMax: numOrNull(a.position.marketMax),
      total: numOrNull(a.result?.totalScore), pct: numOrNull(a.result?.totalPct), grade: a.result?.grade ?? null,
      salaryMin: numOrNull(a.result?.salaryMin), salaryMid: numOrNull(a.result?.salaryMid), salaryMax: numOrNull(a.result?.salaryMax),
      warnings: a.result ? (JSON.parse(a.result.warnings) as string[]) : [],
      updatedAt: a.updatedAt,
    }));
    const all = await getResultViews(v, null);
    expect(all.length).toBeGreaterThan(200);
    expect(all).toEqual(await before(null));
    // a structure manager's scope
    const unit = await db.orgUnit.findFirstOrThrow({ where: { level: 1, positions1: { some: {} } }, orderBy: { id: 'asc' } });
    const sm = await db.user.create({ data: { email: 'views.sm@grading.local', name: 'Views SM', role: 'STRUCTURE_MANAGER', passwordHash: 'x' } });
    await db.userStructureAccess.create({ data: { userId: sm.id, orgUnitId: unit.id, includeChildren: true } });
    const scope = await resolveScope(sm.id, 'STRUCTURE');
    const scoped = await getResultViews(v, scope);
    expect(scoped.length).toBeGreaterThan(0);
    expect(scoped.length).toBeLessThan(all.length);
    expect(scoped).toEqual(await before(scope));
  }, 60000);
});
