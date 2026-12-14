// Roadmap B6/B7 (docs/08 §2.3–§2.4, decisions of 2026-10-27) — closing a period freezes it: a snapshot of
// positions, structure, curation heads, answers, headcount, budget, methodology and results; afterwards no
// path writes into it, today's data do not change its report, a new methodology does not touch it.
// Archive and reopen keep the history. Isolated test database only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { useTestDatabase } from './helpers/database';

const user = { id: 1, name: 'Close test', companyId: 1, role: 'ADMIN' };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let P: typeof import('@/server/periods');
let C: typeof import('@/server/period-close');
let E: typeof import('@/server/evaluation');
let V: typeof import('@/server/views');
let K: typeof import('@/core/curation');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');

describe('closing, archiving and reopening a period (isolated test database)', () => {
  let period: NonNullable<Awaited<ReturnType<typeof P.getActivePeriod>>>;
  let report0: string, budget0: string, grades0: string;
  const view = async () => {
    const p = (await db.evaluationPeriod.findUniqueOrThrow({ where: { id: period.id } })) as typeof period;
    const pv = { ...p, modelVersionId: p.modelVersionId! };
    return { rows: hash(await V.getResultViews(pv, null)), budget: hash(await V.getBudget(pv, null)), grades: hash((await V.getGradeStructure(pv, null)).rows) };
  };

  beforeAll(async () => {
    testDb = await useTestDatabase('period_close');
    db = (await import('@/server/db')).db;
    P = await import('@/server/periods');
    C = await import('@/server/period-close');
    E = await import('@/server/evaluation');
    V = await import('@/server/views');
    K = await import('@/core/curation');
    period = (await P.getActivePeriod())!;
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('closing: a parallel answer change waits for the close or comes before it — never half', async () => {
    // a curation head for one unit, so the snapshot has one to keep
    const e = await db.employee.create({ data: { companyId: 1, employeeNo: 'CL-1', firstName: 'Kurator', lastName: 'Test', fullName: 'Test Kurator' } });
    const head = await K.createHead(1, e.id, null, user);
    const a0 = await db.assessment.findFirstOrThrow({ where: { periodId: period.id }, include: { inputs: true, position: true } });
    await K.assignUnit(1, { orgUnitId: a0.position.orgUnitId!, headId: head.id, validFrom: new Date('2026-01-01'), validTo: null, reason: 'close test' }, user);
    const input = a0.inputs[0];
    // an edit that started first holds the period: the close waits for it and freezes the edited value
    const edit = db.$transaction(async (tx) => {
      await tx.assessmentInput.update({ where: { id: input.id }, data: { value: input.value } });
      await sleep(500);
    });
    await sleep(100);
    const closing = C.closePeriod(1, period.id, user);
    await edit;
    const snap = await closing;
    expect(snap.closeNo).toBe(1);
    // an edit after the close is refused by the database, whatever path it comes from
    await expect(db.assessmentInput.update({ where: { id: input.id }, data: { value: 'changed' } })).rejects.toThrow(/period is closed/);
  });

  it('the snapshot keeps every assessment with its context; the period is closed and audited', async () => {
    const p = await db.evaluationPeriod.findUniqueOrThrow({ where: { id: period.id } });
    expect(p.status).toBe('CLOSED');
    const snap = await db.periodSnapshot.findFirstOrThrow({ where: { periodId: period.id, current: true }, include: { rows: true } });
    expect(snap.rows.length).toBe(await db.assessment.count({ where: { periodId: period.id } }));
    expect(snap.populationCount).toBe(snap.rows.filter((r) => r.inPopulation).length);
    const withHead = snap.rows.filter((r) => r.kk !== '00');
    expect(withHead.length).toBeGreaterThan(0);
    const ctx = JSON.parse(withHead[0].context);
    expect(ctx.curation).toMatchObject({ code: withHead[0].kk, name: 'Test Kurator' });
    expect(ctx.unitPath.length).toBeGreaterThan(0);
    expect(ctx.chain).toHaveLength(3);
    expect(Object.keys(ctx.answers).length).toBeGreaterThan(0);
    expect(JSON.parse(snap.model).factors.length).toBeGreaterThan(0);
    expect(JSON.parse(snap.notes)[0]).toMatch(/grading chain/);
    expect(await db.auditLog.count({ where: { action: 'PERIOD_CLOSE', entityId: String(period.id) } })).toBe(1);
    const v = await view();
    report0 = v.rows; budget0 = v.budget; grades0 = v.grades;
  });

  it('nothing writes into a closed period: assessments, answers, results, recalculation, a new assessment', async () => {
    const a = await db.assessment.findFirstOrThrow({ where: { periodId: period.id }, include: { result: true } });
    await expect(db.assessment.update({ where: { id: a.id }, data: { note: 'x' } })).rejects.toThrow(/period is closed/);
    await expect(db.assessment.delete({ where: { id: a.id } })).rejects.toThrow(/period is closed/);
    await expect(db.assessmentResult.update({ where: { id: a.result!.id }, data: { grade: 1 } })).rejects.toThrow(/period is closed/);
    await expect(db.assessmentInput.create({ data: { assessmentId: a.id, factorCode: 'zzz', value: 'x' } })).rejects.toThrow(/period is closed/);
    const free = await db.position.findFirstOrThrow({ where: { assessments: { none: {} } } }).catch(() => null);
    if (free) await expect(db.assessment.create({ data: { periodId: period.id, positionId: free.id, modelVersionId: period.modelVersionId! } })).rejects.toThrow(/period is closed/);
    const p = await db.evaluationPeriod.findUniqueOrThrow({ where: { id: period.id } });
    await expect(E.recalculate(p)).rejects.toThrow('Only the active evaluation period is recalculated');
    await expect(P.requireActivePeriod()).rejects.toThrow('There is no active evaluation period');
    await expect(P.updatePeriod(1, period.id, { name: 'renamed', startDate: null, endDate: null, note: null }, user)).rejects.toThrow('does not change');
    await expect(db.periodSnapshotRow.updateMany({ data: { grade: 1 } })).rejects.toThrow(/history and stays/);
    await expect(db.periodSnapshot.deleteMany({})).rejects.toThrow(/history and stays|foreign key|Restrict/i);
  });

  it('today’s data change: the report of the closed period does not', async () => {
    const a = await db.assessment.findFirstOrThrow({ where: { periodId: period.id }, include: { position: true } });
    await db.position.update({ where: { id: a.positionId }, data: { title: 'Renamed today', headcount: a.position.headcount + 5, currentBudget: '999999', active: false } });
    if (a.position.unit1Id) await db.orgUnit.update({ where: { id: a.position.unit1Id }, data: { name: 'Unit renamed today' } });
    const v = await view();
    expect([v.rows, v.budget, v.grades]).toEqual([report0, budget0, grades0]);
    const rows = await V.getResultViews({ ...period, status: 'CLOSED' }, null);
    expect(rows.some((r) => r.positionId === a.positionId)).toBe(true); // deactivated today, still in the report
  });

  it('a new methodology version is activated after the close and does not touch the closed period', async () => {
    const repo = await import('@/server/model-repo');
    const v2 = await repo.cloneVersion(period.modelVersionId!, 'After close', user);
    const results0 = hash(await db.assessmentResult.findMany({ where: { assessment: { periodId: period.id } }, orderBy: { id: 'asc' } }));
    await E.activateVersion(v2, new Date('2027-01-01'), user);
    expect(hash(await db.assessmentResult.findMany({ where: { assessment: { periodId: period.id } }, orderBy: { id: 'asc' } }))).toBe(results0);
    const v = await view();
    expect([v.rows, v.grades]).toEqual([report0, grades0]);
  });

  it('only allowed transitions: no close without a snapshot, no jump to archive, no change of a closed name', async () => {
    const draft = await P.createPeriod(1, { name: 'Shortcut', startDate: null, endDate: null, note: null }, user);
    await expect(db.evaluationPeriod.update({ where: { id: draft.id }, data: { status: 'CLOSED' } })).rejects.toThrow(/not allowed/);
    await expect(db.evaluationPeriod.update({ where: { id: period.id }, data: { name: 'x' } })).rejects.toThrow(/keeps its name and dates/);
    await P.deletePeriod(1, draft.id, user);
  });

  it('archive, then back: archived → closed → active (administrator, reason); the snapshot stays as history; closing again makes snapshot 2', async () => {
    await C.archivePeriod(1, period.id, user);
    expect((await P.resolvePeriod())).toBeNull(); // an archived period is never chosen by itself
    expect((await P.resolvePeriod({ period: String(period.id) }))?.id).toBe(period.id); // but it can be selected
    // a link names a period or nothing: an unknown one, or a version no period used, is never replaced (2026-10-28)
    expect(await P.resolvePeriod({ period: '999999' })).toBeNull();
    expect((await P.resolvePeriod({ v: String(period.modelVersionId) }))?.id).toBe(period.id);
    expect(await P.resolvePeriod({ v: '999999' })).toBeNull();
    await expect(C.reopenPeriod(1, period.id, ' ', user)).rejects.toThrow('reason');
    await C.reopenPeriod(1, period.id, 'correction', user);
    expect((await db.evaluationPeriod.findUniqueOrThrow({ where: { id: period.id } })).status).toBe('CLOSED');
    // the version of the period is archived now (a new one was activated): reopening to active keeps its version
    await C.reopenPeriod(1, period.id, 'a late answer', user);
    expect((await db.evaluationPeriod.findUniqueOrThrow({ where: { id: period.id } })).status).toBe('ACTIVE');
    expect(await db.periodSnapshot.count({ where: { periodId: period.id, current: true } })).toBe(0);
    expect(await db.periodSnapshot.count({ where: { periodId: period.id } })).toBe(1);
    const snap2 = await C.closePeriod(1, period.id, user);
    expect(snap2.closeNo).toBe(2);
    expect(await db.auditLog.count({ where: { entityId: String(period.id), action: { in: ['PERIOD_ARCHIVE', 'PERIOD_UNARCHIVE', 'PERIOD_REOPEN'] } } })).toBe(3);
  });
});
