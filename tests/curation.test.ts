// Roadmap B4.4 (decisions of 2026-10-27) — curation heads are persons with a fixed KK code; units are given
// to them for a date range, apart from the tree; sub-units inherit unless they have their own head.
// KK goes into new PCODEs; a change that would move the KK of issued PCODEs is refused until re-coding
// exists. Isolated test database only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';

const user = { id: 1, name: 'Curation test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let K: typeof import('@/core/curation');
let B: typeof import('@/core/business-day'); // the company's business day — the day the database guards use
let C: typeof import('@/core/position-codes');

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const grading = async () => createHash('sha256').update(JSON.stringify([
  await db.position.findMany({ orderBy: { id: 'asc' }, select: { id: true, pcode: true, unit1Id: true, unit2Id: true, unit3Id: true } }),
  await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, breakdown: true } }),
])).digest('hex');

describe('curation heads and dated assignments (isolated test database)', () => {
  let g0: string;
  let people: { id: number }[];
  let dep: { id: number; parentId: number | null }, child: { id: number }, grandchild: { id: number } | null, other: { id: number };
  const emp = (no: string, companyId = 1) => db.employee.create({ data: { companyId, employeeNo: no, firstName: no, lastName: 'Test', fullName: `Test ${no}` } });

  beforeAll(async () => {
    testDb = await useTestDatabase('curation');
    db = (await import('@/server/db')).db;
    K = await import('@/core/curation');
    B = await import('@/core/business-day');
    C = await import('@/core/position-codes');
    g0 = await grading();
    people = await Promise.all(['E1', 'E2', 'E3', 'E4', 'E5'].map((n) => emp(n)));
    const deps = await db.orgUnit.findMany({ where: { companyId: 1, type: 'Departament', parentId: null }, include: { children: { include: { children: true } } }, orderBy: { id: 'asc' } });
    const withKids = deps.filter((x) => x.children.length);
    dep = withKids[0];
    child = withKids[0].children[0];
    grandchild = withKids[0].children.flatMap((c) => c.children)[0] ?? null;
    other = withKids[1];
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('a head is a person of the company with the next KK code; one active head record per person', async () => {
    const a = await K.createHead(1, people[0].id, null, user);
    const b = await K.createHead(1, people[1].id, 'deputy', user);
    expect([a.code, b.code]).toEqual(['01', '02']);
    await expect(K.createHead(1, people[0].id, null, user)).rejects.toThrow('is a curation head already');
    const foreignCo = await db.company.create({ data: { name: 'Cur Other', code: 'CUROTHER', status: 'ACTIVE', plan: 'STARTER', licensedUsers: 1 } });
    const foreign = await emp('F1', foreignCo.id);
    await expect(K.createHead(1, foreign.id, null, user)).rejects.toThrow('not found in this company');
    await expect(db.curationHead.create({ data: { companyId: 1, employeeId: foreign.id, code: '50', createdBy: 'x' } })).rejects.toThrow(/one company/);
    await expect(db.curationHead.create({ data: { companyId: 1, employeeId: people[4].id, code: '00', createdBy: 'x' } })).rejects.toThrow(/code_check/);
    // no personal data is copied: the head has the employee id only
    expect(Object.keys(a).sort()).toEqual(['active', 'code', 'companyId', 'createdAt', 'createdBy', 'deactivatedAt', 'deactivatedBy', 'employeeId', 'id', 'note']);
  });

  it('parallel: three new heads at once get three different codes', async () => {
    const made = await Promise.all([people[2], people[3], people[4]].map((p) => K.createHead(1, p.id, null, user)));
    expect(made.map((h) => h.code).sort()).toEqual(['03', '04', '05']);
  });

  it('a deactivated head keeps its code: it is never given to another person; the record stays', async () => {
    const h = await db.curationHead.findFirstOrThrow({ where: { code: '05' } });
    await K.setHeadActive(1, h.id, false, user);
    const next = await K.createHead(1, (await emp('E6')).id, null, user);
    expect(next.code).toBe('06');
    await K.setHeadActive(1, h.id, true, user);
    expect((await db.curationHead.findUniqueOrThrow({ where: { id: h.id } })).code).toBe('05');
    await expect(db.curationHead.delete({ where: { id: h.id } })).rejects.toThrow(/stays in the history/);
    await expect(db.curationHead.update({ where: { id: h.id }, data: { code: '42' } })).rejects.toThrow(/keeps its person and its KK code/);
  });

  it('dated assignments: no overlap for one unit, adjacent ranges are fine; a reason is required', async () => {
    const [h1, h2] = await db.curationHead.findMany({ where: { code: { in: ['01', '02'] } }, orderBy: { code: 'asc' } });
    await expect(K.assignUnit(1, { orgUnitId: dep.id, headId: h1.id, validFrom: d('2025-01-01'), validTo: null, reason: ' ' }, user)).rejects.toThrow('reason');
    await K.assignUnit(1, { orgUnitId: dep.id, headId: h1.id, validFrom: d('2025-01-01'), validTo: d('2025-12-31'), reason: 'order 1' }, user);
    await expect(K.assignUnit(1, { orgUnitId: dep.id, headId: h2.id, validFrom: d('2025-06-01'), validTo: null, reason: 'overlap' }, user)).rejects.toThrow('already has a curation head');
    // the database refuses it too, whatever the application does
    await expect(db.curationAssignment.create({ data: { companyId: 1, orgUnitId: dep.id, headId: h2.id, validFrom: d('2025-06-01'), reason: 'x', createdBy: 'x' } })).rejects.toThrow(/already has a curation head/);
    await K.assignUnit(1, { orgUnitId: dep.id, headId: h2.id, validFrom: d('2026-01-01'), validTo: null, reason: 'order 2' }, user);
    expect((await K.curationAt(db, 1, d('2025-03-01'))).get(dep.id)?.code).toBe('01');
    expect((await K.curationAt(db, 1, d('2026-03-01'))).get(dep.id)?.code).toBe('02');
  });

  it('inheritance: sub-units take the head of the unit above, unless they have their own; the official tree does not change', async () => {
    const tree0 = JSON.stringify(await db.orgUnit.findMany({ orderBy: { id: 'asc' }, select: { id: true, parentId: true, level: true } }));
    const h3 = await db.curationHead.findFirstOrThrow({ where: { code: '03' } });
    let at = await K.curationAt(db, 1, d('2026-03-01'));
    expect(at.get(child.id)).toMatchObject({ code: '02', direct: false, fromUnitId: dep.id });
    await K.assignUnit(1, { orgUnitId: child.id, headId: h3.id, validFrom: d('2026-02-01'), validTo: null, reason: 'own head' }, user);
    at = await K.curationAt(db, 1, d('2026-03-01'));
    expect(at.get(child.id)).toMatchObject({ code: '03', direct: true });
    if (grandchild) expect(at.get(grandchild.id)).toMatchObject({ code: '03', direct: false, fromUnitId: child.id });
    expect(at.get(dep.id)).toMatchObject({ code: '02', direct: true });
    expect(at.get(other.id)).toBeUndefined(); // KK 00
    expect(JSON.stringify(await db.orgUnit.findMany({ orderBy: { id: 'asc' }, select: { id: true, parentId: true, level: true } }))).toBe(tree0);
  });

  it('the past stays as it was: a started assignment is ended, not removed; no end before yesterday', async () => {
    const a = await db.curationAssignment.findFirstOrThrow({ where: { orgUnitId: dep.id, validTo: null } });
    await expect(K.deleteFutureAssignment(1, a.id, user)).rejects.toThrow('has started');
    await expect(db.curationAssignment.delete({ where: { id: a.id } })).rejects.toThrow(/stays in the history/);
    await expect(K.endAssignment(1, a.id, d('2026-01-15'), 'too early', user)).rejects.toThrow('before yesterday');
    await expect(db.curationAssignment.update({ where: { id: a.id }, data: { validFrom: d('2025-12-01') } })).rejects.toThrow(/past dates/);
    const future = await K.assignUnit(1, { orgUnitId: other.id, headId: (await db.curationHead.findFirstOrThrow({ where: { code: '04' } })).id, validFrom: d('2099-01-01'), validTo: null, reason: 'planned' }, user);
    expect((await K.curationAt(db, 1)).get(other.id)).toBeUndefined(); // a future assignment does not hold today
    await K.deleteFutureAssignment(1, future.id, user);
    expect(await db.curationAssignment.count({ where: { id: future.id } })).toBe(0);
  });

  it('a head with current or future assignments cannot be deactivated', async () => {
    const h2 = await db.curationHead.findFirstOrThrow({ where: { code: '02' } });
    await expect(K.setHeadActive(1, h2.id, false, user)).rejects.toThrow('current or future assignment');
  });

  it('parallel: two overlapping assignments of one unit at once — one wins', async () => {
    const [h4, h6] = await db.curationHead.findMany({ where: { code: { in: ['04', '06'] } }, orderBy: { code: 'asc' } });
    const r = await Promise.allSettled([h4, h6].map((h) => K.assignUnit(1, { orgUnitId: other.id, headId: h.id, validFrom: d('2026-01-01'), validTo: null, reason: 'race' }, user)));
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await db.curationAssignment.count({ where: { orgUnitId: other.id } })).toBe(1);
  });

  it('the earlier position-based model takes no new rows, and KK is never a coding level of a unit', async () => {
    await expect(db.curation.create({ data: { companyId: 1, orgUnitId: dep.id } })).rejects.toThrow(/curation heads/);
    const { APPROVED_LEVELS } = await import('@/core/coding');
    const scheme = await db.codeScheme.create({ data: { companyId: 1, segments: { create: APPROVED_LEVELS.map((l) => ({ ...l })) } }, include: { segments: true } });
    const kk = scheme.segments.find((s) => s.position === 1)!;
    await expect(db.orgUnit.create({ data: { companyId: 1, name: 'KK unit', type: 'Departament', level: 1, segmentId: kk.id, segmentCode: '01' } })).rejects.toThrow(/code of a curation head/);
  });

  it('KK goes into a new PCODE: the head of the home unit today (direct or inherited)', async () => {
    await enableTestCoding(db);
    const ctx = await C.loadCodingContext(db, 1);
    const unitInfo = await db.orgUnit.findUniqueOrThrow({ where: { id: child.id } });
    const prefix = C.prefixFor(ctx, child.id);
    expect(prefix.ok && prefix.prefix.slice(0, 2)).toBe('03'); // the child's own head today
    const r = await db.$transaction((tx) => C.issuePcode(tx, { companyId: 1, orgUnitId: child.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'Cur test', unit1Id: dep.id, unit2Id: child.id, orgUnitId: child.id } })));
    expect(r.code.slice(0, 2)).toBe('03');
    expect(r.code.slice(4, 6)).toBe(unitInfo.segmentCode);
  });

  // (changed in stage E, 2026-10-27: a change of the head is no longer refused — the codes it affects are
  // listed as pending re-coding and change only after a preview and an approval)
  it('a change of the head re-codes nothing by itself: the position is pending, with a preview; a future change is not due yet', async () => {
    const pos = await db.position.findFirstOrThrow({ where: { title: 'Cur test' } });
    const before = pos.pcode;
    expect((await C.pcodeAlignment(1)).pending).toEqual([]);
    const h1 = await db.curationHead.findFirstOrThrow({ where: { code: '01' } });
    // the child's own head ends today: from tomorrow the child inherits KK 02 from dep; ended yesterday = now
    const a = await db.curationAssignment.findFirstOrThrow({ where: { orgUnitId: child.id } });
    await K.endAssignment(1, a.id, new Date((await B.businessDate(db, 1)).getTime() - 86_400_000), 'reorganisation', user);
    expect((await db.position.findUniqueOrThrow({ where: { id: pos.id } })).pcode).toBe(before); // nothing silent
    const al = await C.pcodeAlignment(1);
    const x = al.pending.find((y) => y.positionId === pos.id)!;
    expect([x.oldKk, x.newKk, x.pcode]).toEqual(['03', '02', before]);
    expect(x.previewCode?.slice(0, 2)).toBe('02');
    expect(await db.positionCodeCounter.count({ where: { prefix: x.newPrefix } })).toBe(0); // the preview reserves nothing
    // a change dated in the future: it does not touch today's codes, it is listed as planned
    const future = await K.assignUnit(1, { orgUnitId: child.id, headId: h1.id, validFrom: d('2099-01-01'), validTo: null, reason: 'later' }, user);
    const al2 = await C.pcodeAlignment(1);
    expect(al2.planned.find((y) => y.assignmentId === future.id)?.positions).toBeGreaterThan(0);
    expect(al2.pending.find((y) => y.positionId === pos.id)?.newKk).toBe('02');
    await K.deleteFutureAssignment(1, future.id, user);
  });

  it('approval: the new code from the counter; the old code retired in the history, never reused; the id stays', async () => {
    const pos = await db.position.findFirstOrThrow({ where: { title: 'Cur test' } });
    await expect(C.recodePositions(1, ' ', user, [pos.id])).rejects.toThrow('reason');
    await expect(C.recodePositions(1, 'x', user, [pos.id, 999999])).rejects.toThrow('changed meanwhile');
    const preview = (await C.pcodeAlignment(1)).pending.find((y) => y.positionId === pos.id)!;
    const done = await C.recodePositions(1, 'reorganisation', user, [pos.id]);
    expect(done).toEqual([{ positionId: pos.id, from: pos.pcode, to: preview.previewCode }]);
    const after = await db.position.findUniqueOrThrow({ where: { id: pos.id } });
    expect([after.id, after.pcode.slice(0, 2)]).toEqual([pos.id, '02']);
    const ledger = await db.positionCodeLedger.findMany({ where: { positionId: pos.id }, orderBy: { id: 'asc' } });
    expect(ledger.map((l) => [l.code, l.source, l.retiredAt === null])).toEqual([[pos.pcode, 'FORM', false], [after.pcode, 'RECODE', true]]);
    expect(await db.auditLog.count({ where: { entity: 'Position', entityId: String(pos.id), field: 'pcode', oldValue: pos.pcode } })).toBe(1);
    expect((await C.pcodeAlignment(1)).pending).toEqual([]);
    // the old code is never issued again: a new position in the old prefix gets the next number
    const old = await db.$transaction((tx) => C.issuePcode(tx, { companyId: 1, orgUnitId: child.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'Cur test 2', unit1Id: dep.id, unit2Id: child.id, orgUnitId: child.id } })));
    expect(old.code).not.toBe(pos.pcode);
  });

  it('a full prefix refuses the whole re-coding; nothing changes', async () => {
    const h4 = await db.curationHead.findFirstOrThrow({ where: { code: '04' } });
    const a = await db.curationAssignment.findFirstOrThrow({ where: { orgUnitId: dep.id, validTo: null } });
    await K.endAssignment(1, a.id, new Date((await B.businessDate(db, 1)).getTime() - 86_400_000), 'switch', user);
    await K.assignUnit(1, { orgUnitId: dep.id, headId: h4.id, validFrom: (await B.businessDate(db, 1)), validTo: null, reason: 'switch' }, user);
    const pending = (await C.pcodeAlignment(1)).pending;
    expect(pending.length).toBeGreaterThan(0);
    const prefix = pending[0].newPrefix;
    await db.positionCodeCounter.upsert({ where: { companyId_prefix: { companyId: 1, prefix } }, create: { companyId: 1, prefix, lastSeq: 999 }, update: { lastSeq: 999 } });
    const codes = JSON.stringify(await db.position.findMany({ orderBy: { id: 'asc' }, select: { id: true, pcode: true } }));
    await expect(C.recodePositions(1, 'switch', user, pending.map((x) => x.positionId))).rejects.toThrow(/used up/);
    expect(JSON.stringify(await db.position.findMany({ orderBy: { id: 'asc' }, select: { id: true, pcode: true } }))).toBe(codes);
  });

  it('positions, unit chains and grading results of the template did not move', async () => {
    const now = createHash('sha256').update(JSON.stringify([
      await db.position.findMany({ where: { title: { notIn: ['Cur test', 'Cur test 2'] } }, orderBy: { id: 'asc' }, select: { id: true, pcode: true, unit1Id: true, unit2Id: true, unit3Id: true } }),
      await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, breakdown: true } }),
    ])).digest('hex');
    expect(now).toBe(g0);
  });
});
