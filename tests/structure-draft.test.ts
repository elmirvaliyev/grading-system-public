// Roadmap B4.4 — the administrator's DRAFT map of the structure coding (src/core/coding-draft.ts).
// A draft only prepares: it must never change the active structure, the positions or grading. Rules:
// company boundaries, level order and skipped levels, a unit above that is not mapped, curation
// placement, preview codes that are not reserved, a stale draft. Isolated test database only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { useTestDatabase } from './helpers/database';

const user = { id: 1, name: 'B4.4 draft test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let D: typeof import('@/core/coding-draft');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
/** Everything a draft must leave alone: the tree with its coding fields, positions, curations, results. */
const active = async () => hash([
  await db.orgUnit.findMany({ orderBy: { id: 'asc' } }),
  await db.position.findMany({ orderBy: { id: 'asc' }, select: { id: true, pcode: true, unit1Id: true, unit2Id: true, unit3Id: true, orgUnitId: true, companyId: true } }),
  await db.curation.findMany({ orderBy: { id: 'asc' } }),
  await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, breakdown: true, calculatedAt: true } }),
]);
const row = async (unitId: number) => (await D.evaluateDraft(1)).rows.find((r) => r.unit.id === unitId)!;

describe('structure coding draft (isolated test database)', () => {
  let a0: string;
  let seg: Record<string, number>;
  let draftId: number;
  let dep: { id: number }, sob: { id: number }, bolUnderDep: { id: number } | null, sobOfDep: { id: number };
  let other: { id: number };

  beforeAll(async () => {
    testDb = await useTestDatabase('structure_draft');
    db = (await import('@/server/db')).db;
    D = await import('@/core/coding-draft');
    a0 = await active();
    // a Departament on top with a Şöbə below; a Bölmə directly below a Departament if the data has one
    const deps = await db.orgUnit.findMany({ where: { companyId: 1, type: 'Departament', parentId: null, deletedAt: null }, include: { children: { include: { children: true } } }, orderBy: { id: 'asc' } });
    const withSob = deps.find((d) => d.children.some((c) => c.type === 'Şöbə'))!;
    dep = withSob;
    sobOfDep = withSob.children.find((c) => c.type === 'Şöbə')!;
    const bol = await db.orgUnit.findFirst({ where: { companyId: 1, type: 'Bölmə', parent: { type: 'Departament' }, deletedAt: null } });
    bolUnderDep = bol;
    sob = sobOfDep;
    other = await db.company.create({ data: { name: 'Other Co', code: 'B44OTHER', status: 'ACTIVE', plan: 'STARTER', licensedUsers: 1 } });
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('a draft needs the scheme; the scheme is the approved one and is created only once', async () => {
    await expect(D.startDraft(1, user)).rejects.toThrow('Prepare the coding scheme first.');
    await D.prepareScheme(1, user);
    await expect(D.prepareScheme(1, user)).rejects.toThrow('The coding scheme already exists.');
    const scheme = await db.codeScheme.findUniqueOrThrow({ where: { companyId: 1 }, include: { segments: { orderBy: { position: 'asc' } } } });
    expect(scheme.enabled).toBe(false);
    expect(scheme.segments.map((s) => s.code)).toEqual(['KK', 'DD', 'SS', 'BB', 'AA']);
    seg = Object.fromEntries(scheme.segments.map((s) => [s.code, s.id]));
  });

  it('one open draft per company: starting again returns the same draft', async () => {
    const d1 = await D.startDraft(1, user);
    const d2 = await D.startDraft(1, user);
    expect(d2.id).toBe(d1.id);
    draftId = d1.id;
    const ev = await D.evaluateDraft(1);
    expect(ev.stale).toBe(false);
    expect(ev.rows.every((r) => r.decision.kind === 'UNDECIDED' && r.issues.includes('UNDECIDED'))).toBe(true);
  });

  it('levels in order, a skipped level is 00; preview codes are by id, not reserved', async () => {
    await D.setUnitDecision(1, draftId, dep.id, { decision: 'LEVEL', segmentId: seg.DD, curationId: null }, user);
    await D.setUnitDecision(1, draftId, sob.id, { decision: 'LEVEL', segmentId: seg.SS, curationId: null }, user);
    const r = await row(sob.id);
    expect(r.issues).toEqual([]);
    expect(r.previewPrefix).toMatch(/^00 \| \d\d \| \d\d \| 00 \| 00$/); // KK = 00: no curation
    expect(r.previewCode).toBe(r.previewPrefix!.split(' | ')[2]);
    // previews are reserved nowhere: the active structure still has no code
    expect(await db.orgUnit.count({ where: { OR: [{ segmentId: { not: null } }, { segmentCode: { not: null } }] } })).toBe(0);
    expect(bolUnderDep).not.toBeNull();
    if (bolUnderDep) {
      const parent = (await db.orgUnit.findUniqueOrThrow({ where: { id: bolUnderDep.id } })).parentId!;
      await D.setUnitDecision(1, draftId, parent, { decision: 'LEVEL', segmentId: seg.DD, curationId: null }, user);
      await D.setUnitDecision(1, draftId, bolUnderDep.id, { decision: 'LEVEL', segmentId: seg.BB, curationId: null }, user);
      const b = await row(bolUnderDep.id);
      expect(b.issues).toEqual([]);
      expect(b.previewPrefix).toMatch(/^00 \| \d\d \| 00 \| \d\d \| 00$/); // SS = 00 is technically supported
    }
  });

  it('a level not below the unit above is an error', async () => {
    await D.setUnitDecision(1, draftId, sob.id, { decision: 'LEVEL', segmentId: seg.DD, curationId: null }, user);
    expect((await row(sob.id)).issues).toContain('ORDER');
    await D.setUnitDecision(1, draftId, sob.id, { decision: 'LEVEL', segmentId: seg.SS, curationId: null }, user);
    expect((await row(sob.id)).issues).not.toContain('ORDER');
  });

  it('a unit above that is not mapped is an explicit blocker, never left out of the path', async () => {
    await D.setUnitDecision(1, draftId, dep.id, { decision: 'EXCLUDED' }, user);
    const r = await row(sob.id);
    expect(r.issues).toContain('ABOVE_NOT_MAPPED');
    expect(r.previewPrefix).toBeNull();
    const ev = await D.evaluateDraft(1);
    expect(ev.blockers.find((b) => b.code === 'ABOVE_NOT_MAPPED')?.count).toBeGreaterThan(0);
    await D.setUnitDecision(1, draftId, dep.id, { decision: 'LEVEL', segmentId: seg.DD, curationId: null }, user);
    // a skipped level is not a gap: a unit in the middle WITHOUT a decision blocks the units below it
    const grandchild = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, deletedAt: null, parent: { parentId: { not: null } } }, include: { parent: true }, orderBy: { id: 'asc' } });
    const top = grandchild.parent!.parentId!;
    await D.setUnitDecision(1, draftId, top, { decision: 'LEVEL', segmentId: seg.DD, curationId: null }, user);
    await D.setUnitDecision(1, draftId, grandchild.parentId!, { decision: 'UNDECIDED' }, user);
    await D.setUnitDecision(1, draftId, grandchild.id, { decision: 'LEVEL', segmentId: seg.BB, curationId: null }, user);
    const g = await row(grandchild.id);
    expect(g.issues).toContain('ABOVE_NOT_MAPPED');
    expect(g.previewPrefix).toBeNull();
    await D.setUnitDecision(1, draftId, grandchild.id, { decision: 'UNDECIDED' }, user);
  });

  it('no two units get the same full prefix in the draft', async () => {
    const ev = await D.evaluateDraft(1);
    const prefixes = ev.rows.map((r) => r.previewPrefix).filter(Boolean);
    expect(new Set(prefixes).size).toBe(prefixes.length);
    expect(ev.rows.some((r) => r.issues.includes('DUPLICATE_PREFIX'))).toBe(false);
  });

  // (changed with the person-based curation of 2026-10-27: planned curations of a draft are replaced by
  // curation heads with dated assignments — tests/curation.test.ts)
  it('planned curations and the KK level are refused in a draft: KK is the code of a curation head', async () => {
    await expect(D.saveDraftCuration(1, draftId, null, { nameAz: 'Kurasiya A', nameEn: null, headPositionId: null }, user)).rejects.toThrow('Curations are persons');
    await expect(db.structureMapDraftCuration.create({ data: { draftId, nameAz: 'x' } })).rejects.toThrow(/curation heads/);
    await expect(D.setUnitDecision(1, draftId, dep.id, { decision: 'LEVEL', segmentId: seg.DD, curationId: 1 }, user)).rejects.toThrow('Curations are persons');
    await expect(D.setUnitDecision(1, draftId, dep.id, { decision: 'LEVEL', segmentId: seg.KK, curationId: null }, user)).rejects.toThrow('KK is the code of a curation head');
    await expect(db.structureMapDraftUnit.upsert({ where: { draftId_orgUnitId: { draftId, orgUnitId: dep.id } }, create: { draftId, orgUnitId: dep.id, decision: 'LEVEL', segmentId: seg.KK, updatedBy: 'x' }, update: { segmentId: seg.KK } })).rejects.toThrow(/code of a curation head/);
    expect((await row(dep.id)).decision.segment?.code).toBe('DD');
  });

  it('cross-company links are refused by the application and by the database', async () => {
    const otherScheme = await db.codeScheme.create({ data: { companyId: other.id, segments: { create: [{ position: 1, code: 'KK', nameAz: 'K', nameEn: 'K' }] } }, include: { segments: true } });
    await expect(D.setUnitDecision(1, draftId, dep.id, { decision: 'LEVEL', segmentId: otherScheme.segments[0].id, curationId: null }, user)).rejects.toThrow('Choose a coding level of the company’s scheme.');
    await expect(db.structureMapDraftUnit.create({ data: { draftId, orgUnitId: sob.id, decision: 'LEVEL', segmentId: otherScheme.segments[0].id, updatedBy: 'x' } })).rejects.toThrow(/coding levels must belong to one company/);
    const foreignUnit = await db.orgUnit.create({ data: { companyId: other.id, name: 'Foreign', type: 'Departament', level: 1 } });
    await expect(D.setUnitDecision(1, draftId, foreignUnit.id, { decision: 'EXCLUDED' }, user)).rejects.toThrow('Unit not found.');
    await expect(db.structureMapDraftUnit.create({ data: { draftId, orgUnitId: foreignUnit.id, decision: 'EXCLUDED', updatedBy: 'x' } })).rejects.toThrow(/organisational units must belong to one company/);
    // and another company's draft id is not open for company 1
    const otherDraft = await db.structureMapDraft.create({ data: { companyId: other.id, baseHash: 'x', createdBy: 'x' } });
    await expect(D.setUnitDecision(1, otherDraft.id, dep.id, { decision: 'EXCLUDED' }, user)).rejects.toThrow('The draft is not open any more.');
    await db.structureMapDraft.delete({ where: { id: otherDraft.id } });
    await db.orgUnit.delete({ where: { id: foreignUnit.id } });
    await db.codeSegment.deleteMany({ where: { schemeId: otherScheme.id } });
    await db.codeScheme.delete({ where: { id: otherScheme.id } });
  });

  it('the database checks the decision shape', async () => {
    await expect(db.structureMapDraftUnit.create({ data: { draftId, orgUnitId: sob.id, decision: 'LEVEL', updatedBy: 'x' } })).rejects.toThrow(/decision_check/);
    await expect(db.structureMapDraft.create({ data: { companyId: 1, status: 'APPLIED', baseHash: 'x', createdBy: 'x' } })).rejects.toThrow(/status_check/);
  });

  it('every decision is audited with the unit and its old and new value', async () => {
    const log = await db.auditLog.findMany({ where: { entityId: String(draftId), field: 'decision', orgUnitId: sob.id }, orderBy: { id: 'asc' } });
    expect(log.length).toBeGreaterThanOrEqual(3);
    expect(log[0].oldValue).toBe('UNDECIDED');
    expect(log[0].newValue).toBe('LEVEL SS');
    expect(log.some((l) => l.oldValue === 'LEVEL SS' && l.newValue === 'LEVEL DD')).toBe(true);
  });

  it('all the draft work left the active structure, the positions, curations and results unchanged', async () => {
    expect(await active()).toBe(a0);
  });

  // from here on the test changes the active structure on purpose
  it('a change of the active structure makes the draft stale until it is based on the current structure', async () => {
    const leaf = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, children: { none: {} }, deletedAt: null }, orderBy: { id: 'desc' } });
    await db.orgUnit.update({ where: { id: leaf.id }, data: { active: !leaf.active } });
    expect((await D.evaluateDraft(1)).stale).toBe(true);
    await D.rebaseDraft(1, draftId, user);
    expect((await D.evaluateDraft(1)).stale).toBe(false);
    await db.orgUnit.update({ where: { id: leaf.id }, data: { active: leaf.active } });
    expect((await D.evaluateDraft(1)).stale).toBe(true);
    await D.rebaseDraft(1, draftId, user);
  });

  // (changed in the branch-apply step: applying is now per ready branch, tests/structure-apply.test.ts)
  it('what stays closed is listed: curations, a deeper structure, positions without a unit, moving coded units, the old codes', async () => {
    const ev = await D.evaluateDraft(1);
    expect(ev.closed).toHaveLength(5);
    expect(ev.branches.length).toBeGreaterThan(0);
  });

  it('a discarded draft takes no more decisions; a new one starts empty', async () => {
    await D.discardDraft(1, draftId, user);
    await expect(D.setUnitDecision(1, draftId, sob.id, { decision: 'EXCLUDED' }, user)).rejects.toThrow('The draft is not open any more.');
    const d = await D.startDraft(1, user);
    expect(d.id).not.toBe(draftId);
    expect((await D.evaluateDraft(1)).rows.every((r) => r.decision.kind === 'UNDECIDED')).toBe(true);
  });

});
