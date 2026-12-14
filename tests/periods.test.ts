// Roadmap B5–B10 (docs/08, decisions of 2026-10-27) — evaluation periods apart from methodology versions:
// one active grading period, one assessment of a position per period, the version of a period fixed once
// active, recalculation of the active period only. Isolated test database only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { useTestDatabase } from './helpers/database';

const user = { id: 1, name: 'Periods test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let P: typeof import('@/server/periods');
let E: typeof import('@/server/evaluation');

const results = async () => createHash('sha256').update(JSON.stringify(await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, breakdown: true, calculatedAt: true } }))).digest('hex');

describe('evaluation periods (isolated test database)', () => {
  let r0: string;
  let initial: Awaited<ReturnType<typeof P.getActivePeriod>>;
  beforeAll(async () => {
    testDb = await useTestDatabase('periods');
    db = (await import('@/server/db')).db;
    P = await import('@/server/periods');
    E = await import('@/server/evaluation');
    r0 = await results();
    initial = await P.getActivePeriod();
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('the answers that existed are in one initial period: active, marked as migrated, with the version’s date', async () => {
    expect(initial).toMatchObject({ name: 'İlkin dövr (köçürülmüş)', status: 'ACTIVE', migrated: true, endDate: null });
    const v = await db.modelVersion.findUniqueOrThrow({ where: { id: initial!.modelVersionId! } });
    expect(initial!.startDate?.toISOString().slice(0, 10)).toBe(v.effectiveFrom?.toISOString().slice(0, 10));
    expect(await db.assessment.count({ where: { periodId: { not: initial!.id } } })).toBe(0);
    expect(await db.assessment.count({ where: { status: { not: 'COMPLETED' } } })).toBe(0);
  });

  it('a new period is a draft with its own name and dates; it cannot be activated while another is active', async () => {
    await expect(P.createPeriod(1, { name: ' ', startDate: null, endDate: null, note: null }, user)).rejects.toThrow('name of the period');
    await expect(P.createPeriod(1, { name: 'x', startDate: new Date('2027-02-01'), endDate: new Date('2027-01-01'), note: null }, user)).rejects.toThrow('before the start date');
    const p = await P.createPeriod(1, { name: '2027 qiymətləndirməsi', startDate: new Date('2027-01-01'), endDate: new Date('2027-12-31'), note: null }, user);
    expect(p.status).toBe('DRAFT');
    await expect(P.activatePeriod(1, p.id, initial!.modelVersionId!, user, (x, tx) => E.recalculate(x, tx))).rejects.toThrow('Another period is active');
    // the database holds one active grading period per company as well
    await expect(db.evaluationPeriod.update({ where: { id: p.id }, data: { status: 'ACTIVE', modelVersionId: initial!.modelVersionId } })).rejects.toThrow(/one_active|Unique/);
    expect(await db.auditLog.count({ where: { entity: 'Evaluation period', entityId: String(p.id), action: 'PERIOD_CREATE' } })).toBe(1);
  });

  it('one assessment of a position per period: the same position may be assessed again in another period', async () => {
    const draft = await db.evaluationPeriod.findFirstOrThrow({ where: { name: '2027 qiymətləndirməsi' } });
    const a = await db.assessment.findFirstOrThrow({ where: { periodId: initial!.id } });
    // (a draft period with the active version, as a later step prepares it)
    await db.evaluationPeriod.update({ where: { id: draft.id }, data: { modelVersionId: initial!.modelVersionId } });
    const again = await db.assessment.create({ data: { periodId: draft.id, positionId: a.positionId, modelVersionId: initial!.modelVersionId!, status: 'DRAFT', copiedFromId: a.id } });
    expect(again.id).not.toBe(a.id);
    await expect(db.assessment.create({ data: { periodId: draft.id, positionId: a.positionId, modelVersionId: initial!.modelVersionId! } })).rejects.toThrow(/Unique/);
    const other = await db.modelVersion.findFirstOrThrow({ where: { status: 'DRAFT' } });
    await expect(db.assessment.update({ where: { id: again.id }, data: { modelVersionId: other.id } })).rejects.toThrow(/methodology version of its period/);
    // a draft assessment is not part of the population of a period
    expect((await E.loadPopulation({ ...draft, modelVersionId: initial!.modelVersionId })).length).toBe(0);
    await db.assessment.delete({ where: { id: again.id } });
  });

  it('only the active period is recalculated; a period keeps its version once active', async () => {
    const draft = await db.evaluationPeriod.findFirstOrThrow({ where: { name: '2027 qiymətləndirməsi' } });
    await expect(E.recalculate(draft)).rejects.toThrow('Only the active evaluation period is recalculated');
    const other = await db.modelVersion.findFirstOrThrow({ where: { status: 'DRAFT' } });
    await expect(db.evaluationPeriod.update({ where: { id: initial!.id }, data: { modelVersionId: other.id } })).rejects.toThrow(/keeps its methodology version/);
    const res = await db.$transaction((tx) => E.recalculate(initial!, tx), { timeout: 120000 });
    expect(res.updated).toBe(0); // nothing changed: the same answers, the same results
    expect(await results()).toBe(r0);
  });

  it('a new methodology version is not activated over the active period', async () => {
    const draftVersion = await db.modelVersion.findFirstOrThrow({ where: { status: 'DRAFT' } });
    await expect(E.activateVersion(draftVersion.id, new Date('2027-01-01'), user)).rejects.toThrow(/is active and keeps its methodology|Cannot activate/);
    expect((await db.modelVersion.findUniqueOrThrow({ where: { id: draftVersion.id } })).status).toBe('DRAFT');
  });

  it('an empty draft period can be removed; an active one cannot', async () => {
    const draft = await db.evaluationPeriod.findFirstOrThrow({ where: { name: '2027 qiymətləndirməsi' } });
    await expect(P.deletePeriod(1, initial!.id, user)).rejects.toThrow('Only an empty draft period');
    await expect(db.evaluationPeriod.delete({ where: { id: initial!.id } })).rejects.toThrow(/Only a draft period/);
    await P.deletePeriod(1, draft.id, user);
    expect(await db.evaluationPeriod.count({ where: { id: draft.id } })).toBe(0);
  });

  it('the stored grading results did not move', async () => {
    expect(await results()).toBe(r0);
  });
});
