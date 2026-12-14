// Competency periods, stage G3.1 (docs/12 §7) on an isolated test database: the close summary; closing refused while
// an assessment is open (never completed with 0, never cancelled silently); closing publishes nothing; a closed period
// is frozen for every write path — server functions and direct SQL — except the explicit publication of a completed
// result; archiving freezes that too after HR confirms the unpublished count; a write racing the close is either
// counted or refused (both orders forced with locks, and run in parallel); current changes leave the snapshot alone;
// the business day of the close; grading results and the structure archive untouched.

import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let C: typeof import('@/core/competencies');
let P: typeof import('@/core/competency-periods');
let A: typeof import('@/core/competency-assessments');
let K: typeof import('@/core/competency-close');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const untouchable = async () => hash([
  await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }), await db.evaluationPeriod.findMany({ orderBy: { id: 'asc' } }),
  await db.structureVersion.findMany({ orderBy: { id: 'asc' } }), await db.unitVersion.findMany({ orderBy: { id: 'asc' } }), await db.positionVersion.findMany({ orderBy: { id: 'asc' } }), await db.assignmentVersion.findMany({ orderBy: { id: 'asc' } }),
]);
/** Everything a period's assessments hold: the snapshot, lines, answers, raters, status history. */
const frozen = async (periodId: number) => {
  const ids = (await db.competencyAssessment.findMany({ where: { periodId }, select: { id: true } })).map((a) => a.id);
  const by = { where: { assessmentId: { in: ids } }, orderBy: { id: 'asc' as const } };
  return hash([await db.competencyAssessment.findMany({ where: { periodId }, orderBy: { id: 'asc' } }), await db.competencyAssessmentItem.findMany(by), await db.competencyAnswer.findMany(by), await db.competencyRaterAssignment.findMany(by), await db.competencyAssessmentEvent.findMany(by)]);
};

describe('closing and archiving competency periods (isolated test database)', () => {
  let g0: string;
  let hr: { id: number; name: string; companyId: number };
  let mgr: { id: number; name: string; companyId: number };
  let levels: { id: number; score: string }[];
  let mv: { id: number };
  let pos: { id: number; pcode: string; title: string }[];
  let emp: { id: number }[];
  let compId: number;
  const lv = (score: string) => levels.find((l) => l.score === score)!.id;
  let n = 0;

  /** An active period with the two employees as participants (the manager is their proposed rater). */
  async function periodWith(name: string) {
    const p = await P.createPeriod(1, { name: `${name} ${++n}`, startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: null, modelVersionId: mv.id }, hr);
    await P.activatePeriod(1, p.id, hr);
    const picks = emp.map((e) => ({ employeeId: e.id, assignmentId: null }));
    const plan = await A.planParticipants(db, 1, null, p.id, picks);
    const ids = await A.confirmParticipants(1, null, p.id, picks, plan.stamp, hr);
    return { id: p.id, ids };
  }
  async function answerAll(id: number, score = '3') {
    const a = await db.competencyAssessment.findUniqueOrThrow({ where: { id }, include: { items: { where: { supersededAt: null } } } });
    await A.saveAnswers(1, id, a.items.map((i) => ({ itemId: i.id, levelId: lv(score), comment: null })), null, mgr);
  }
  async function complete(id: number, score = '3') { await answerAll(id, score); await A.submitAssessment(1, id, mgr); await A.moveAssessment(1, null, id, 'complete', null, hr); }
  const preview = (periodId: number) => K.closePreview(db, 1, null, periodId);

  beforeAll(async () => {
    testDb = await useTestDatabase('competency_close');
    db = (await import('@/server/db')).db;
    [C, P, A, K] = await Promise.all([import('@/core/competencies'), import('@/core/competency-periods'), import('@/core/competency-assessments'), import('@/core/competency-close')]);
    g0 = await untouchable();
    const admin = await db.user.findUniqueOrThrow({ where: { email: 'admin@grading.local' } });
    hr = { id: admin.id, name: admin.name, companyId: 1 };
    pos = await db.position.findMany({ where: { companyId: 1, active: true, reportsToId: null }, orderBy: { id: 'asc' }, take: 3, select: { id: true, pcode: true, title: true } });
    for (const p of [pos[0], pos[2]]) await db.position.update({ where: { id: p.id }, data: { reportsToId: pos[1].id } });
    const std = (await C.currentScaleVersion(db, (await db.competencyScale.findFirstOrThrow({ where: { companyId: 1, isSystem: true } })).id))!;
    levels = std.levels;
    const c = await C.saveCompetency(1, null, { nameAz: 'Liderlik', nameEn: 'Leadership', descriptionAz: null, descriptionEn: null, categoryId: null, scaleId: std.scaleId, active: true }, hr);
    compId = c.id;
    for (const p of [pos[0], pos[2]]) {
      const plan = await C.planLinks(db, 1, null, c.id, [p.id], lv('3'), null);
      await C.applyLinks(1, null, c.id, [p.id], lv('3'), null, plan.stamp, hr);
      const draft = await db.positionCompetencyProfile.findFirstOrThrow({ where: { positionId: p.id, status: 'DRAFT' } });
      await C.setDraftDate(1, null, draft.id, '2026-01-01', hr);
      await C.activateProfile(1, null, draft.id, hr);
    }
    const person = (no: string) => db.employee.create({ data: { companyId: 1, employeeNo: no, firstName: no, lastName: 'G3', fullName: `G3 ${no}` } });
    const place = async (employeeId: number, p: { id: number }) => db.employeeAssignment.create({ data: { companyId: 1, employeeId, positionId: p.id, orgUnitId: (await db.position.findUniqueOrThrow({ where: { id: p.id } })).orgUnitId!, startDate: new Date('2025-01-01T00:00:00Z'), isPrimary: true, status: 'ACTIVE' } });
    emp = [await person('G3E1'), await person('G3E2')];
    const boss = await person('G3MGR');
    await place(emp[0].id, pos[0]); await place(emp[1].id, pos[2]); await place(boss.id, pos[1]);
    mgr = await db.user.create({ data: { companyId: 1, email: 'mgr.g3@test.local', name: 'Manager G3', role: 'VIEWER', passwordHash: 'x', employeeId: boss.id } }).then((u) => ({ id: u.id, name: u.name, companyId: 1 }));
    const m = await P.createModel(1, { code: 'G3MGR', nameAz: 'Rəhbər', nameEn: 'Manager', descriptionAz: null, descriptionEn: null }, hr);
    mv = await db.competencyModelVersion.findFirstOrThrow({ where: { modelId: m.id } });
    await P.activateModelVersion(1, mv.id, hr);
  }, 120000);
  afterEach(() => { delete process.env.NEXORA_TEST_NOW; });
  afterAll(async () => { await db?.$disconnect(); await testDb?.drop(); });

  it('the summary counts every status; an open assessment blocks the close (server and database); nothing is completed with 0 or cancelled', async () => {
    const p = await periodWith('Open');
    const v = await preview(p.id);
    expect(v.counts).toMatchObject({ participants: 2, open: 2, blocked: 0, withScore: 0, unpublished: 0, cancelled: 0 });
    expect(v.counts.byStatus.DRAFT).toBe(2);
    expect(v.canClose).toBe(false);
    expect(v.openRows.map((r) => r.status)).toEqual(['DRAFT', 'DRAFT']);
    await expect(K.closePeriod(1, p.id, v.stamp, hr)).rejects.toThrow('2 assessments are not complete');
    // a direct update with every close field is refused by the database too
    await expect(db.competencyPeriod.update({ where: { id: p.id }, data: { status: 'CLOSED', closedAt: new Date(), closedBy: 'sql', closeSummary: '{}' } })).rejects.toThrow('open assessments');
    // a submitted one and a returned one block as well; the rows stay as they were
    await complete(p.ids[0]);
    await answerAll(p.ids[1]); await A.submitAssessment(1, p.ids[1], mgr);
    await expect(K.closePeriod(1, p.id, (await preview(p.id)).stamp, hr)).rejects.toThrow('One assessment is not complete');
    await A.moveAssessment(1, null, p.ids[1], 'return', 'fix it', hr);
    await expect(K.closePeriod(1, p.id, (await preview(p.id)).stamp, hr)).rejects.toThrow('One assessment is not complete');
    const rows = await db.competencyAssessment.findMany({ where: { periodId: p.id }, orderBy: { id: 'asc' } });
    expect(rows.map((r) => [r.status, r.finalScore])).toEqual([['COMPLETED', '3.00'], ['RETURNED', '3.00']]);
    // a blocked assessment (no rater) is counted as blocked
    await db.$executeRaw`UPDATE "CompetencyRaterAssignment" SET "endedAt" = now(), "endedBy" = 't' WHERE "assessmentId" = ${p.ids[1]} AND "endedAt" IS NULL`;
    await db.competencyAssessment.update({ where: { id: p.ids[1] }, data: { raterUserId: null } });
    expect((await preview(p.id)).counts).toMatchObject({ open: 1, blocked: 1, withScore: 2 });
    // HR cancels it with a reason, explicitly — then the period closes
    await A.moveAssessment(1, null, p.ids[1], 'cancel', 'left the company', hr);
    const ok = await preview(p.id);
    expect(ok).toMatchObject({ canClose: true, counts: { participants: 1, cancelled: 1, open: 0, unpublished: 1 } });
    await expect(K.closePeriod(1, p.id, 'stale', hr)).rejects.toThrow('changed since the check');
    await K.closePeriod(1, p.id, ok.stamp, hr);
    expect((await db.competencyPeriod.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('CLOSED');
  });

  it('closing writes who, when and what the snapshot lacks; it publishes nothing; the unpublished result stays hidden', async () => {
    const p = await periodWith('Close');
    await complete(p.ids[0], '4'); await complete(p.ids[1], '2');
    await A.moveAssessment(1, null, p.ids[0], 'publish', null, hr);
    const before = await frozen(p.id);
    const s = await K.closePeriod(1, p.id, (await preview(p.id)).stamp, hr);
    const row = await db.competencyPeriod.findUniqueOrThrow({ where: { id: p.id } });
    expect(row).toMatchObject({ status: 'CLOSED', closedBy: hr.name, archivedAt: null });
    expect(K.closeSummaryOf(row)).toEqual(s);
    expect(s.model).toMatchObject({ code: 'G3MGR', nameAz: 'Rəhbər', versionNo: 1, weighted: false, raters: ['MANAGER'] });
    expect(s.scales).toHaveLength(1);
    expect(s.display).toEqual({ decimals: 2, rounding: 'HALF_AWAY_FROM_ZERO' });
    expect(s.counts).toMatchObject({ participants: 2, withScore: 2, unpublished: 1, byStatus: { PUBLISHED: 1, COMPLETED: 1 } });
    expect(await frozen(p.id)).toBe(before); // closing changes no assessment
    // what the employee sees: published only
    const visible = await db.competencyAssessment.findMany({ where: { periodId: p.id, status: 'PUBLISHED' }, select: { id: true } });
    expect(visible.map((v) => v.id)).toEqual([p.ids[0]]);
    expect((await db.auditLog.findFirstOrThrow({ where: { entity: 'Competency period', entityId: String(p.id), action: 'CLOSE' } })).description).toContain('1 completed result(s) stay unpublished');
  });

  it('a closed period is frozen for every write path; only publishing a completed result is left', async () => {
    const p = await periodWith('Frozen');
    await complete(p.ids[0]); await complete(p.ids[1]);
    await A.moveAssessment(1, null, p.ids[0], 'publish', null, hr);
    await K.closePeriod(1, p.id, (await preview(p.id)).stamp, hr);
    const [a0, a1] = p.ids;
    const before = await frozen(p.id);
    const item = await db.competencyAssessmentItem.findFirstOrThrow({ where: { assessmentId: a1, supersededAt: null } });
    // server functions
    await expect(A.moveAssessment(1, null, a1, 'return', 'again', hr)).rejects.toThrow('The period is closed');
    await expect(A.moveAssessment(1, null, a1, 'cancel', 'x', hr)).rejects.toThrow('The period is closed');
    await expect(A.saveAnswers(1, a1, [{ itemId: item.id, levelId: lv('5'), comment: null }], null, mgr)).rejects.toThrow('The period is closed');
    await expect(A.submitAssessment(1, a1, mgr)).rejects.toThrow('The period is closed');
    await expect(A.assignRater(1, null, a1, { userId: hr.id, reason: 'x', answers: 'KEEP' }, hr)).rejects.toThrow('The period is closed');
    await expect(A.applyProfileUpdate(1, null, a1, 'x', hr)).rejects.toThrow('The period is closed');
    await expect(A.confirmParticipants(1, null, p.id, [{ employeeId: emp[0].id, assignmentId: null }], 'x', hr)).rejects.toThrow('active period only');
    await expect(P.updatePeriod(1, p.id, { name: 'renamed', startDate: '2026-01-01', endDate: '2026-06-30', referenceDate: null, modelVersionId: mv.id }, hr)).rejects.toThrow();
    // direct SQL
    const refused = 'closed or archived competency period does not change';
    await expect(db.competencyAssessment.update({ where: { id: a1 }, data: { overallComment: 'sql' } })).rejects.toThrow(refused);
    await expect(db.competencyAssessment.update({ where: { id: a1 }, data: { status: 'RETURNED', returnReason: 'sql' } })).rejects.toThrow(refused);
    await expect(db.competencyAssessment.update({ where: { id: a1 }, data: { status: 'PUBLISHED', publishedAt: new Date(), publishedBy: 'sql', finalScore: '5.00' } })).rejects.toThrow(refused);
    await expect(db.competencyAnswer.updateMany({ where: { assessmentId: a1, current: true }, data: { comment: 'sql' } })).rejects.toThrow(refused);
    await expect(db.competencyAnswer.create({ data: { companyId: 1, assessmentId: a1, itemId: item.id, levelId: lv('5'), score: '5', authorName: 'sql' } })).rejects.toThrow(refused);
    await expect(db.competencyAssessmentItem.update({ where: { id: item.id }, data: { supersededAt: new Date() } })).rejects.toThrow(refused);
    await expect(db.competencyRaterAssignment.create({ data: { companyId: 1, assessmentId: a1, userId: hr.id, userName: 'x', basis: 'HR_CHOICE', reason: 'sql', assignedBy: 'sql' } })).rejects.toThrow(refused);
    await expect(db.competencyRaterAssignment.updateMany({ where: { assessmentId: a1, endedAt: null }, data: { endedAt: new Date(), endedBy: 'sql' } })).rejects.toThrow(refused);
    await expect(db.competencyAssessmentEvent.create({ data: { companyId: 1, assessmentId: a1, fromStatus: 'COMPLETED', toStatus: 'RETURNED', byName: 'sql' } })).rejects.toThrow(refused);
    await expect(db.competencyPeriod.update({ where: { id: p.id }, data: { name: 'sql' } })).rejects.toThrow('closed or archived competency period does not change');
    await expect(db.competencyPeriod.update({ where: { id: p.id }, data: { status: 'ACTIVE' } })).rejects.toThrow('does not change');
    await expect(db.competencyPeriod.update({ where: { id: p.id }, data: { closeSummary: '{}' } })).rejects.toThrow('does not change');
    await expect(db.competencyPeriod.delete({ where: { id: p.id } })).rejects.toThrow('history and stays');
    await expect(db.competencyAssessment.delete({ where: { id: a0 } })).rejects.toThrow('history and stays');
    expect(await frozen(p.id)).toBe(before);
    // the one step left: HR publishes the completed result (status, who, when — nothing else)
    await A.moveAssessment(1, null, a1, 'publish', null, hr);
    const pub = await db.competencyAssessment.findUniqueOrThrow({ where: { id: a1 } });
    expect([pub.status, pub.publishedBy, pub.finalScore]).toEqual(['PUBLISHED', hr.name, '3.00']);
    expect(await db.competencyAssessmentEvent.count({ where: { assessmentId: a1, toStatus: 'PUBLISHED' } })).toBe(1);
    await expect(A.moveAssessment(1, null, a0, 'publish', null, hr)).rejects.toThrow('not possible'); // already published
  });

  it('archiving: HR confirms what the preview showed; a publication since makes the old confirmation void; then nothing changes', async () => {
    const p = await periodWith('Archive');
    await complete(p.ids[0]); await complete(p.ids[1]);
    await K.closePeriod(1, p.id, (await preview(p.id)).stamp, hr);
    const seen = await preview(p.id); // two completed, unpublished
    await expect(K.archivePeriod(1, p.id, 'stale', hr)).rejects.toThrow('changed since the check');
    await A.moveAssessment(1, null, p.ids[0], 'publish', null, hr);
    // the preview HR confirmed said two stay unpublished; now one does — the old confirmation is not applied
    await expect(K.archivePeriod(1, p.id, seen.archiveStamp, hr)).rejects.toThrow('changed since the check');
    expect((await db.competencyPeriod.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('CLOSED');
    const before = await frozen(p.id);
    expect(await K.archivePeriod(1, p.id, (await preview(p.id)).archiveStamp, hr)).toMatchObject({ unpublished: 1 });
    const row = await db.competencyPeriod.findUniqueOrThrow({ where: { id: p.id } });
    expect([row.status, row.archivedBy, K.archiveSummaryOf(row)?.unpublished]).toEqual(['ARCHIVED', hr.name, 1]);
    await expect(A.moveAssessment(1, null, p.ids[1], 'publish', null, hr)).rejects.toThrow('The period is archived');
    await expect(db.competencyAssessment.update({ where: { id: p.ids[1] }, data: { status: 'PUBLISHED', publishedAt: new Date(), publishedBy: 'sql' } })).rejects.toThrow('closed or archived competency period does not change');
    await expect(db.competencyAssessmentEvent.create({ data: { companyId: 1, assessmentId: p.ids[1], fromStatus: 'COMPLETED', toStatus: 'PUBLISHED', byName: 'sql' } })).rejects.toThrow('does not change');
    await expect(db.competencyPeriod.update({ where: { id: p.id }, data: { archiveSummary: '{}' } })).rejects.toThrow('does not change');
    await expect(K.archivePeriod(1, p.id, 'x', hr)).rejects.toThrow('Only a closed period');
    await expect(K.closePeriod(1, p.id, 'x', hr)).rejects.toThrow('Only an active period');
    // an active period is not archived directly
    const q = await periodWith('NotClosed');
    await expect(K.archivePeriod(1, q.id, 'x', hr)).rejects.toThrow('Only a closed period');
    await expect(db.competencyPeriod.update({ where: { id: q.id }, data: { status: 'ARCHIVED', archivedAt: new Date(), archivedBy: 'sql', archiveSummary: '{}' } })).rejects.toThrow('not allowed');
    expect(await frozen(p.id)).toBe(before);
  });

  it('a write racing the close: the earlier one is counted, the later one is refused (both orders, and in parallel)', async () => {
    // 1. HR returns a completed result while holding its locks; the close waits, recounts, and is refused
    const p1 = await periodWith('Race A');
    await complete(p1.ids[0]); await complete(p1.ids[1]);
    const stamp1 = (await preview(p1.id)).stamp;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const writer = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CompetencyAssessment" WHERE "id" = ${p1.ids[1]} FOR UPDATE`;
      await A.lockPeriodOf(tx, p1.ids[1]);
      await tx.competencyAssessment.update({ where: { id: p1.ids[1] }, data: { status: 'RETURNED', returnReason: 'race' } });
      await tx.competencyAssessmentEvent.create({ data: { companyId: 1, assessmentId: p1.ids[1], fromStatus: 'COMPLETED', toStatus: 'RETURNED', reason: 'race', byName: hr.name } });
      await gate;
    }, { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 300));
    const closing = K.closePeriod(1, p1.id, stamp1, hr);
    await new Promise((r) => setTimeout(r, 500));
    release();
    await writer;
    await expect(closing).rejects.toThrow('One assessment is not complete');
    expect((await db.competencyPeriod.findUniqueOrThrow({ where: { id: p1.id } })).status).toBe('ACTIVE');

    // 2. the close holds the period; a return that comes during it waits and is refused afterwards
    const p2 = await periodWith('Race B');
    await complete(p2.ids[0]); await complete(p2.ids[1]);
    let release2!: () => void;
    const gate2 = new Promise<void>((r) => { release2 = r; });
    const counts = (await preview(p2.id)).counts;
    const closer = db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CompetencyPeriod" WHERE "id" = ${p2.id} FOR UPDATE`;
      await tx.competencyPeriod.update({ where: { id: p2.id }, data: { status: 'CLOSED', closedAt: new Date(), closedBy: hr.name, closeSummary: JSON.stringify({ counts }) } });
      await gate2;
    }, { timeout: 20000 });
    await new Promise((r) => setTimeout(r, 300));
    const late = A.moveAssessment(1, null, p2.ids[1], 'return', 'too late', hr);
    await new Promise((r) => setTimeout(r, 500));
    release2();
    await closer;
    await expect(late).rejects.toThrow('The period is closed');
    expect((await db.competencyAssessment.findUniqueOrThrow({ where: { id: p2.ids[1] } })).status).toBe('COMPLETED');

    // 3. in parallel, several times: exactly one of close / return succeeds, and a closed period has no open assessment
    for (let round = 0; round < 4; round++) {
      const p = await periodWith('Race C');
      await complete(p.ids[0]); await complete(p.ids[1]);
      const stamp = (await preview(p.id)).stamp;
      const [c, r] = await Promise.allSettled([K.closePeriod(1, p.id, stamp, hr), A.moveAssessment(1, null, p.ids[0], 'return', 'parallel', hr)]);
      expect([c.status, r.status].filter((s) => s === 'fulfilled')).toHaveLength(1);
      const status = (await db.competencyPeriod.findUniqueOrThrow({ where: { id: p.id } })).status;
      const open = await db.competencyAssessment.count({ where: { periodId: p.id, status: { in: ['DRAFT', 'SUBMITTED', 'RETURNED'] } } });
      expect(status === 'CLOSED' ? open : status === 'ACTIVE' ? 1 - open : -1).toBe(0);
    }
  }, 60000);

  it('current changes (position, PCODE, competency, profile, model and scale names) leave a closed period alone', async () => {
    const p = await periodWith('Current');
    await complete(p.ids[0]); await complete(p.ids[1]);
    await K.closePeriod(1, p.id, (await preview(p.id)).stamp, hr);
    const before = await frozen(p.id), summary = (await db.competencyPeriod.findUniqueOrThrow({ where: { id: p.id } })).closeSummary;
    const a = await db.competencyAssessment.findUniqueOrThrow({ where: { id: p.ids[0] } });
    await db.position.update({ where: { id: pos[0].id }, data: { title: 'Renamed today', titleDetail: 'Renamed today' } });
    await db.competency.update({ where: { id: compId }, data: { nameAz: 'Yeni ad', nameEn: 'New name' } });
    await db.competencyModel.update({ where: { id: (await db.competencyModelVersion.findUniqueOrThrow({ where: { id: mv.id } })).modelId }, data: { nameAz: 'Yeni model adı' } });
    await db.competencyScale.updateMany({ where: { companyId: 1, isSystem: true }, data: { nameAz: 'Yeni şkala adı' } });
    // a new profile version for the position (a draft activated later than the reference date)
    await C.createProfileDraft(1, null, pos[0].id, hr);
    const draft = await db.positionCompetencyProfile.findFirstOrThrow({ where: { positionId: pos[0].id, status: 'DRAFT' }, include: { items: true } });
    await C.updateItem(1, null, draft.items[0].id, lv('5'), null, hr);
    await C.setDraftDate(1, null, draft.id, '2026-09-01', hr);
    await C.activateProfile(1, null, draft.id, hr);
    expect(await frozen(p.id)).toBe(before);
    expect((await db.competencyPeriod.findUniqueOrThrow({ where: { id: p.id } })).closeSummary).toBe(summary);
    const now = await db.competencyAssessment.findUniqueOrThrow({ where: { id: p.ids[0] } });
    expect([now.pcode, now.positionTitle, now.profileId]).toEqual([a.pcode, a.positionTitle, a.profileId]);
    expect(JSON.parse(summary!).model.nameAz).toBe('Rəhbər');
  });

  it('the day of the close is the company business day (Baku 00:30 is already the next day)', async () => {
    const p = await periodWith('Day');
    await complete(p.ids[0]); await complete(p.ids[1]);
    process.env.NEXORA_TEST_NOW = '2026-12-31T20:30:00Z'; // 00:30 on 1 January in Baku; the UTC date is still 31 December
    const s = await K.closePeriod(1, p.id, (await preview(p.id)).stamp, hr);
    expect(s.closedOn).toBe('2027-01-01');
  });

  it('grading results and the structure archive are untouched', async () => {
    expect(await untouchable()).toBe(g0);
  });
});
