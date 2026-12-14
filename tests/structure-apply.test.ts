// Roadmap B4.4 — applying the structure map BY BRANCH (src/core/coding-draft.ts applyBranch) with the
// two-digit structure codes (src/core/structure-codes.ts). Everything goes through the application's own
// operations: scheme, draft, decisions, apply — nothing is written into segmentId/segmentCode directly.
// (Only the limit case presets a counter, which may only grow.) Isolated test database only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { useTestDatabase } from './helpers/database';

const user = { id: 1, name: 'B4.4 apply test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let D: typeof import('@/core/coding-draft');
let C: typeof import('@/core/position-codes');
let R: typeof import('@/core/structure-rules');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const grading = async () => hash([
  await db.position.findMany({ orderBy: { id: 'asc' }, select: { id: true, pcode: true, unit1Id: true, unit2Id: true, unit3Id: true, orgUnitId: true, positionCategory: true, jobFamily: true } }),
  await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, breakdown: true, calculatedAt: true } }),
]);
const coding = async () => hash(await db.orgUnit.findMany({ orderBy: { id: 'asc' }, select: { id: true, segmentId: true, segmentCode: true } }));
const written = async () => [await db.unitCodeCounter.findMany({ orderBy: { id: 'asc' } }), await db.unitCodeLedger.count()];

describe('applying the structure map by branch (isolated test database)', () => {
  let g0: string;
  let seg: Record<string, number>;
  let draftId: number;
  let dep: { id: number }, sob: { id: number }, dep2: { id: number };
  const ev = () => D.evaluateDraft(1);
  const branch = async (id: number) => (await ev()).branches.find((b) => b.root.id === id);
  const decide = (unitId: number, code: string | 'EXCLUDED' | null, curationId: number | null = null) =>
    D.setUnitDecision(1, draftId, unitId, code === null ? { decision: 'UNDECIDED' } : code === 'EXCLUDED' ? { decision: 'EXCLUDED' } : { decision: 'LEVEL', segmentId: seg[code], curationId }, user);
  const version = async () => (await db.structureMapDraft.findUniqueOrThrow({ where: { id: draftId } })).updatedAt.toISOString();
  const unit = (id: number) => db.orgUnit.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    testDb = await useTestDatabase('structure_apply');
    db = (await import('@/server/db')).db;
    D = await import('@/core/coding-draft');
    C = await import('@/core/position-codes');
    R = await import('@/core/structure-rules');
    g0 = await grading();
    const deps = await db.orgUnit.findMany({ where: { companyId: 1, type: 'Departament', parentId: null, deletedAt: null }, include: { children: true }, orderBy: { id: 'asc' } });
    const withSob = deps.filter((d) => d.children.some((c) => c.type === 'Şöbə'));
    dep = withSob[0]; dep2 = withSob[1];
    sob = withSob[0].children.find((c) => c.type === 'Şöbə')!;
    await D.prepareScheme(1, user);
    seg = Object.fromEntries((await db.codeSegment.findMany()).map((s) => [s.code, s.id]));
    draftId = (await D.startDraft(1, user)).id;
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('every uncoded top unit starts a branch; a branch without a decision on top is blocked, with the reason', async () => {
    const b = await branch(dep.id);
    expect(b).toMatchObject({ ready: false, unitIds: [] });
    expect(b!.blockers.map((x) => x.reason)).toContain(D.BRANCH_REASON.TOP_UNDECIDED);
    await decide(dep.id, 'EXCLUDED');
    expect((await branch(dep.id))!.blockers.map((x) => x.reason)).toContain(D.BRANCH_REASON.TOP_EXCLUDED);
  });

  it('partial apply: one decided unit is applied alone; the units below it without a decision stay as they are', async () => {
    const before = await coding();
    await decide(dep.id, 'DD');
    const b = (await branch(dep.id))!;
    expect(b.ready).toBe(true);
    expect(b.unitIds).toEqual([dep.id]);
    expect(b.leftOut.length).toBeGreaterThan(0);
    expect(await coding()).toBe(before); // a decision writes nothing into the active structure
    const preview = (await ev()).rows.find((r) => r.unit.id === dep.id)!.previewCode;
    const done = await D.applyBranch(1, draftId, dep.id, await version(), user);
    expect(done.map((x) => [x.unitId, x.segment, x.code])).toEqual([[dep.id, 'DD', preview]]);
    expect(preview).toBe('01');
    expect([(await unit(dep.id)).segmentCode, (await unit(sob.id)).segmentCode, (await unit(dep2.id)).segmentCode]).toEqual(['01', null, null]);
    // the draft goes on from the structure as it is now; the applied unit is no longer a draft decision
    const after = await ev();
    expect(after.stale).toBe(false);
    expect(after.rows.find((r) => r.unit.id === dep.id)!.decision.kind).toBe('APPLIED');
    expect(await db.structureMapDraftUnit.count({ where: { orgUnitId: dep.id } })).toBe(0);
    const log = await db.auditLog.findFirstOrThrow({ where: { entityId: String(draftId), field: 'applied branch' }, orderBy: { id: 'desc' } });
    expect(log.newValue).toContain('DD 01');
    expect(await db.auditLog.count({ where: { entityId: String(dep.id), field: 'segmentCode', newValue: 'DD 01' } })).toBe(1);
  });

  it('the next branch starts below a coded unit; a skipped level is allowed; codes follow the codes already used', async () => {
    // the Şöbə directly below the Departament, and a Bölmə directly below the Departament (SS = 00)
    expect((await branch(sob.id))).toBeTruthy();
    await decide(sob.id, 'SS');
    const section = (await db.orgUnit.findMany({ where: { parentId: dep.id, type: 'Bölmə' } }))[0];
    if (section) await decide(section.id, 'BB');
    const done = await D.applyBranch(1, draftId, sob.id, null, user);
    expect(done.map((x) => x.code)).toEqual(['01']);
    if (section) {
      await D.applyBranch(1, draftId, section.id, null, user);
      expect((await unit(section.id)).segmentCode).toBe('01'); // its own level below the same parent
      expect((await ev()).rows.find((r) => r.unit.id === section.id)!.previewPrefix).toBe(`00 | 01 | 00 | 01 | 00`);
    }
    await decide(dep2.id, 'DD');
    expect((await ev()).rows.find((r) => r.unit.id === dep2.id)!.previewCode).toBe('02');
    await D.applyBranch(1, draftId, dep2.id, null, user);
    expect((await unit(dep2.id)).segmentCode).toBe('02');
  });

  it('a coded unit keeps its decision, its code and its place', async () => {
    await expect(decide(dep.id, 'SS')).rejects.toThrow('coded in the active structure already');
    const top = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, parentId: null, id: { notIn: [dep.id, dep2.id] } } });
    const placement = await db.$transaction((tx) => R.checkPlacement(tx, { companyId: 1, unitId: sob.id, level: 2, parentId: top.id }));
    expect(placement).toMatchObject({ ok: false });
    await expect(db.orgUnit.update({ where: { id: dep2.id }, data: { segmentCode: '07' } })).rejects.toThrow(/keeps its coding level, code and place/);
  });

  it('a stale draft and a page older than the draft are refused; nothing is written', async () => {
    const top = await db.orgUnit.create({ data: { companyId: 1, name: 'B44 stale test', type: 'Departament', level: 1 } });
    await D.rebaseDraft(1, draftId, user);
    await decide(top.id, 'DD');
    const seen = await version();
    // the structure changes after the draft was based on it
    const leaf = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, children: { none: {} }, segmentCode: null, id: { not: top.id } }, orderBy: { id: 'desc' } });
    await db.orgUnit.update({ where: { id: leaf.id }, data: { active: !leaf.active } });
    const w = await written(), c = await coding();
    await expect(D.applyBranch(1, draftId, top.id, seen, user)).rejects.toThrow('The draft is stale');
    expect(await written()).toEqual(w);
    expect(await coding()).toBe(c);
    await db.orgUnit.update({ where: { id: leaf.id }, data: { active: leaf.active } });
    await D.rebaseDraft(1, draftId, user);
    await decide(top.id, 'DD'); // saved again by someone else: the page that was open is older now
    await expect(D.applyBranch(1, draftId, top.id, seen, user)).rejects.toThrow('changed after this page was opened');
    await D.applyBranch(1, draftId, top.id, await version(), user);
    expect((await unit(top.id)).segmentCode).toBe('03');
  });

  it('a branch with an error, on the curation level or below a planned curation is blocked and not applied', async () => {
    const a = await db.orgUnit.create({ data: { companyId: 1, name: 'B44 order', type: 'Departament', level: 1 } });
    const b = await db.orgUnit.create({ data: { companyId: 1, name: 'B44 order child', type: 'Şöbə', level: 2, parentId: a.id } });
    await D.rebaseDraft(1, draftId, user);
    await decide(a.id, 'SS'); await decide(b.id, 'DD'); // the child above its parent
    const br = (await branch(a.id))!;
    expect(br.ready).toBe(false);
    expect(br.blockers.some((x) => x.reason === D.ISSUE_TEXT.ORDER)).toBe(true);
    const w = await written();
    await expect(D.applyBranch(1, draftId, a.id, null, user)).rejects.toThrow('This branch cannot be applied');
    expect(await written()).toEqual(w);
    // (changed with the person-based curation of 2026-10-27: KK is not a unit's level, a draft has no planned curations)
    await expect(decide(a.id, 'KK')).rejects.toThrow('KK is the code of a curation head');
    await decide(b.id, null);
    await decide(a.id, null);
  });

  it('at 99 codes below one parent and level the branch is blocked; a failure while applying undoes the whole branch', async () => {
    const top = await db.orgUnit.create({ data: { companyId: 1, name: 'B44 full', type: 'Departament', level: 1 } });
    const child = await db.orgUnit.create({ data: { companyId: 1, name: 'B44 full child', type: 'Şöbə', level: 2, parentId: top.id } });
    await D.rebaseDraft(1, draftId, user);
    await decide(top.id, 'DD'); await decide(child.id, 'SS');
    // (a counter may only grow: preset as if 99 codes had been issued below this unit on the Şöbə level)
    await db.unitCodeCounter.create({ data: { companyId: 1, parentKey: top.id, segmentId: seg.SS, lastCode: 99 } });
    const w = await written(), c = await coding();
    expect((await branch(top.id))!.blockers.map((x) => x.reason)).toContain(D.ISSUE_TEXT.OVERFLOW);
    await expect(D.applyBranch(1, draftId, top.id, null, user)).rejects.toThrow('This branch cannot be applied');
    expect(await written()).toEqual(w);
    await decide(child.id, null);
    // a failure in the middle of the apply (here: a trigger of this throw-away database refuses the second
    // unit) leaves nothing: the top unit's code, its counter and its ledger row are undone as well
    const second = await db.orgUnit.create({ data: { companyId: 1, name: 'B44 boom', type: 'Şöbə', level: 2, parentId: top.id } });
    await D.rebaseDraft(1, draftId, user);
    await decide(second.id, 'BB');
    await db.$executeRawUnsafe(`CREATE FUNCTION b44_boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.name = 'B44 boom' AND NEW."segmentCode" IS NOT NULL THEN RAISE EXCEPTION 'b44 boom'; END IF; RETURN NEW; END $$`);
    await db.$executeRawUnsafe('CREATE TRIGGER b44_boom BEFORE UPDATE ON "OrganisationalUnit" FOR EACH ROW EXECUTE FUNCTION b44_boom()');
    const w2 = await written(), c2 = await coding();
    await expect(D.applyBranch(1, draftId, top.id, null, user)).rejects.toThrow(/b44 boom/);
    await db.$executeRawUnsafe('DROP TRIGGER b44_boom ON "OrganisationalUnit"');
    await db.$executeRawUnsafe('DROP FUNCTION b44_boom()');
    expect(await written()).toEqual(w2);
    expect(await coding()).toBe(c2);
    expect((await unit(top.id)).segmentCode).toBeNull();
    await decide(second.id, null); await decide(top.id, null);
  });

  it('an issued code is never issued again — also after its unit was deleted; the history stays', async () => {
    const top = await db.orgUnit.findFirstOrThrow({ where: { name: 'B44 stale test' } });
    const code = (await unit(top.id)).segmentCode;
    await db.orgUnit.delete({ where: { id: top.id } });
    const kept = await db.unitCodeLedger.findFirstOrThrow({ where: { code: code!, parentKey: 0, segmentId: seg.DD } });
    expect(kept.orgUnitId).toBeNull();
    await expect(db.unitCodeLedger.delete({ where: { id: kept.id } })).rejects.toThrow(/stays in the history/);
    const next = await db.orgUnit.create({ data: { companyId: 1, name: 'B44 after delete', type: 'Departament', level: 1 } });
    await D.rebaseDraft(1, draftId, user);
    await decide(next.id, 'DD');
    await D.applyBranch(1, draftId, next.id, null, user);
    expect(Number((await unit(next.id)).segmentCode)).toBeGreaterThan(Number(code));
    expect((await unit(next.id)).segmentCode).not.toBe('00');
  });

  it('parallel: two branches and a new position at once — distinct codes, the position waits and gets its code', async () => {
    await C.enableAutoPcode(1, user);
    const t1 = await db.orgUnit.create({ data: { companyId: 1, name: 'B44 parallel 1', type: 'Departament', level: 1 } });
    const t2 = await db.orgUnit.create({ data: { companyId: 1, name: 'B44 parallel 2', type: 'Departament', level: 1 } });
    await D.rebaseDraft(1, draftId, user);
    await decide(t1.id, 'DD'); await decide(t2.id, 'DD');
    const position = db.$transaction((tx) => C.issuePcode(tx, { companyId: 1, orgUnitId: sob.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'B44 parallel position', unit1Id: dep.id, unit2Id: sob.id, orgUnitId: sob.id } })));
    const [a, b, p] = await Promise.all([D.applyBranch(1, draftId, t1.id, null, user), D.applyBranch(1, draftId, t2.id, null, user), position]);
    expect(new Set([a[0].code, b[0].code]).size).toBe(2);
    expect(p.code).toBe('0001010000001'); // KK 00 · DD 01 · SS 01 · BB 00 · AA 00 · 001
    // the same branch twice: the second finds it applied already
    const t3 = await db.orgUnit.create({ data: { companyId: 1, name: 'B44 parallel 3', type: 'Departament', level: 1 } });
    await D.rebaseDraft(1, draftId, user);
    await decide(t3.id, 'DD');
    const twice = await Promise.allSettled([D.applyBranch(1, draftId, t3.id, null, user), D.applyBranch(1, draftId, t3.id, null, user)]);
    expect(twice.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('PCODE only on coded paths: a position below a unit that is not coded is refused, with the unit named', async () => {
    const uncoded = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, parentId: dep.id, segmentCode: null } });
    await expect(db.$transaction((tx) => C.issuePcode(tx, { companyId: 1, orgUnitId: uncoded.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'x', orgUnitId: uncoded.id } }))))
      .rejects.toThrow(`have no coding level yet: ${uncoded.code ?? `#${uncoded.id}`} ${uncoded.name}`);
  });

  it('another company: its draft is not open here, its units are no branches here, the database refuses mixed codes', async () => {
    const co = await db.company.create({ data: { name: 'B44 Other', code: 'B44APPLY', status: 'ACTIVE', plan: 'STARTER', licensedUsers: 1 } });
    await D.prepareScheme(co.id, user);
    const foreign = await db.orgUnit.create({ data: { companyId: co.id, name: 'Foreign top', type: 'Departament', level: 1 } });
    const otherDraft = await D.startDraft(co.id, user);
    await expect(D.applyBranch(1, otherDraft.id, foreign.id, null, user)).rejects.toThrow('The draft is not open any more.');
    expect((await ev()).branches.some((b) => b.root.id === foreign.id)).toBe(false);
    await expect(db.unitCodeLedger.create({ data: { companyId: co.id, parentKey: 0, segmentId: seg.DD, code: '01', issuedBy: 'x' } })).rejects.toThrow(/coding level must belong to one company/);
    await expect(db.unitCodeLedger.create({ data: { companyId: 1, parentKey: 0, segmentId: seg.DD, code: '00', issuedBy: 'x' } })).rejects.toThrow(/values_check/);
  });

  it('positions, unit chains, the 290 codes and grading results did not move', async () => {
    const now = hash([
      await db.position.findMany({ where: { title: { not: 'B44 parallel position' } }, orderBy: { id: 'asc' }, select: { id: true, pcode: true, unit1Id: true, unit2Id: true, unit3Id: true, orgUnitId: true, positionCategory: true, jobFamily: true } }),
      await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, grade: true, breakdown: true, calculatedAt: true } }),
    ]);
    expect(now).toBe(g0);
  });
});
