// Roadmap B8/B10 (docs/08, decisions of 2026-10-27) — the next period: empty, or with the participants of an
// earlier one; copied answers are drafts (not in the population until confirmed); the earlier period does
// not change. Comparing periods by the stable position id, a difference only for the same methodology.
// Isolated test database only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { useTestDatabase } from './helpers/database';

const user = { id: 1, name: 'Next period test', companyId: 1, role: 'ADMIN' };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let P: typeof import('@/server/periods');
let C: typeof import('@/server/period-close');
let E: typeof import('@/server/evaluation');
let X: typeof import('@/server/period-compare');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const recalc = (p: { id: number; modelVersionId: number | null; status: string; name: string }) => (pp: typeof p, tx: Parameters<typeof E.recalculate>[1]) => E.recalculate(pp, tx);

describe('the next period and comparing periods (isolated test database)', () => {
  let first: NonNullable<Awaited<ReturnType<typeof P.getActivePeriod>>>;
  let versionId: number;
  let snap0: string;
  let second: { id: number };
  beforeAll(async () => {
    testDb = await useTestDatabase('period_next');
    db = (await import('@/server/db')).db;
    P = await import('@/server/periods');
    C = await import('@/server/period-close');
    E = await import('@/server/evaluation');
    X = await import('@/server/period-compare');
    first = (await P.getActivePeriod())!;
    versionId = first.modelVersionId!;
    await C.closePeriod(1, first.id, user);
    snap0 = hash(await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }));
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('an empty new period, then the participants of the earlier one without answers; again adds nothing', async () => {
    const p = await P.createPeriod(1, { name: '2027', startDate: new Date('2027-01-01'), endDate: new Date('2027-12-31'), note: null }, user);
    expect(await db.assessment.count({ where: { periodId: p.id } })).toBe(0);
    const r = await P.prepareFromPeriod(1, p.id, { sourcePeriodId: first.id, versionId, copyAnswers: false }, user);
    const activeAssessed = await db.assessment.count({ where: { periodId: first.id, position: { active: true } } });
    expect(r.added).toBe(activeAssessed);
    expect(await db.assessmentInput.count({ where: { assessment: { periodId: p.id } } })).toBe(0);
    expect(await db.assessment.count({ where: { periodId: p.id, status: 'DRAFT', copiedFromId: { not: null } } })).toBe(r.added);
    expect((await P.prepareFromPeriod(1, p.id, { sourcePeriodId: first.id, versionId, copyAnswers: false }, user)).added).toBe(0);
    await db.assessment.deleteMany({ where: { periodId: p.id } });
    await P.deletePeriod(1, p.id, user);
  });

  it('with the answers copied: drafts, not confirmed, not in the population; the earlier period is untouched', async () => {
    const p = await P.createPeriod(1, { name: '2027 B', startDate: new Date('2027-01-01'), endDate: null, note: null }, user);
    const r = await P.prepareFromPeriod(1, p.id, { sourcePeriodId: first.id, versionId, copyAnswers: true }, user);
    expect(r.copied).toBeGreaterThan(0);
    const active = await P.activatePeriod(1, p.id, versionId, user, recalc(first));
    expect(active.status).toBe('ACTIVE');
    expect((await E.loadPopulation(active)).length).toBe(0); // nothing confirmed yet
    expect(await db.assessmentResult.count({ where: { assessment: { periodId: p.id } } })).toBe(0);
    // the evaluation form confirms one: it joins the population of the new period
    const one = await db.assessment.findFirstOrThrow({ where: { periodId: p.id }, orderBy: { id: 'asc' } });
    await db.$transaction(async (tx) => { await tx.assessment.update({ where: { id: one.id }, data: { status: 'COMPLETED' } }); await E.recalculate(active, tx); });
    expect((await E.loadPopulation(active)).map((x) => x.assessmentId)).toEqual([one.id]);
    // the same position is assessed separately in both periods
    expect(await db.assessment.count({ where: { positionId: one.positionId } })).toBe(2);
    expect(hash(await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }))).toBe(snap0);
    second = p;
  });

  it('compare by position id: added, not evaluated, a score difference only for the same version', async () => {
    const res = await X.comparePeriods([first.id, second.id], null);
    expect(res.periods.map((p) => p.source)).toEqual(['snapshot', 'current data']);
    const confirmed = await db.assessment.findFirstOrThrow({ where: { periodId: second.id, status: 'COMPLETED' } });
    const row = res.rows.find((r) => r.positionId === confirmed.positionId)!;
    expect(row.state).toEqual(['evaluated', 'evaluated']);
    expect(row.diffs[0].comparable).toBe(true);
    expect(row.diffs[0].score).not.toBeNull();
    expect(res.counts[1].notEvaluated).toBe(res.rows.filter((r) => r.state[1] === 'not evaluated').length);
    expect(res.counts[1].notEvaluated).toBeGreaterThan(0);
    // a filter by position
    expect((await X.comparePeriods([first.id, second.id], null, { q: row.pcode })).rows.map((r) => r.positionId)).toContain(row.positionId);
  });

  it('another methodology version: values side by side, no difference', async () => {
    await C.closePeriod(1, second.id, user);
    const repo = await import('@/server/model-repo');
    const v2 = await repo.cloneVersion(versionId, 'Next version', user);
    await E.activateVersion(v2, new Date('2028-01-01'), user);
    const third = await P.createPeriod(1, { name: '2028', startDate: new Date('2028-01-01'), endDate: null, note: null }, user);
    await P.prepareFromPeriod(1, third.id, { sourcePeriodId: first.id, versionId: v2, copyAnswers: true }, user);
    const act = await P.activatePeriod(1, third.id, v2, user, recalc(first));
    await db.$transaction(async (tx) => { await tx.assessment.updateMany({ where: { periodId: third.id }, data: { status: 'COMPLETED' } }); await E.recalculate(act, tx); }, { timeout: 120000 });
    const res = await X.comparePeriods([first.id, third.id], null);
    expect(res.rows.every((r) => !r.diffs[0].comparable && r.diffs[0].score === null && r.diffs[0].grade === null)).toBe(true);
  });

  it('the scope of today applies to the units a position had then', async () => {
    const unit = await db.orgUnit.findFirstOrThrow({ where: { level: 1, positions1: { some: {} } }, orderBy: { id: 'asc' } });
    const scope = { unitIds: new Set([unit.id]), grants: [] } as never;
    const res = await X.comparePeriods([first.id, second.id], scope);
    expect(res.rows.length).toBeGreaterThan(0);
    expect(res.rows.every((r) => r.cells.every((c) => !c || c.unitId !== null))).toBe(true);
    expect(res.rows.length).toBeLessThan((await X.comparePeriods([first.id, second.id], null)).rows.length);
  });
});
