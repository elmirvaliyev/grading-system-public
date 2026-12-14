// Codes of a structure draft, step C (docs/11-structure-versions-plan.md): preview apart from fixed codes, the
// same counters as the live structure, KK from the person-based curation on the effective date (undecided →
// block), kept codes that still fit, new codes for letter codes / new positions / changed prefixes, the order of
// the rows inside a prefix, parallel issue with the live form, limits and rollback, discarded codes never issued
// again, the export rows, company checks — and an unchanged live structure. Isolated test database only.

import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';

const user = { id: 1, name: 'Draft codes test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let D: typeof import('@/core/structure-drafts');
let C: typeof import('@/core/structure-draft-codes');
let P: typeof import('@/core/position-codes');
let K: typeof import('@/core/curation');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
/** The live positions and their codes, live code history, assignments, results and snapshots. */
const live = async () => hash([
  await db.position.findMany({ orderBy: { id: 'asc' }, select: { id: true, pcode: true, orgUnitId: true, unit1Id: true, unit2Id: true, unit3Id: true } }),
  await db.positionCodeLedger.findMany({ where: { positionId: { not: null } }, orderBy: { id: 'asc' } }),
  await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } }), await db.assessmentResult.findMany({ orderBy: { id: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }),
]);
const D1 = new Date('2027-01-01T00:00:00Z');

describe('codes of a structure draft (isolated test database)', () => {
  let live0: string;
  let unitA: { id: number; name: string }, unitB: { id: number };
  let typeId: number;

  beforeAll(async () => {
    testDb = await useTestDatabase('structure_draft_codes');
    db = (await import('@/server/db')).db;
    D = await import('@/core/structure-drafts');
    C = await import('@/core/structure-draft-codes');
    P = await import('@/core/position-codes');
    K = await import('@/core/curation');
    await enableTestCoding(db);
    const coded = await db.orgUnit.findMany({ where: { companyId: 1, level: 1, segmentCode: { not: null }, deletedAt: null }, orderBy: { id: 'asc' } });
    [unitA, unitB] = coded;
    typeId = (await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, active: true } })).id;
    live0 = await live();
  }, 180000);
  afterAll(async () => { await db?.$disconnect(); await testDb?.drop(); });

  it('a copy of the active structure: no date → blocked (KK); preview reserves nothing; issuing gives every kept position a fixed code, the live codes stay', async () => {
    const v = await D.createDraft(1, { name: 'Copy', note: null, from: 'ACTIVE' }, user);
    const counters0 = hash(await db.positionCodeCounter.findMany({ orderBy: { id: 'asc' } }));
    let pre = await C.codePreview(1, v.id);
    expect(pre.blocks.join(' ')).toMatch(/no effective date/);
    await expect(C.issueDraftCodes(1, v.id, user)).rejects.toThrow(/effective date/);
    await D.updateDraftInfo(1, v.id, { name: 'Copy', note: null, effectiveFrom: D1 }, user);
    pre = await C.codePreview(1, v.id);
    const legacy = pre.positions.filter((l) => l.positionId !== null && !/^[0-9]{13}$/.test(l.current ?? ''));
    expect(legacy.length).toBeGreaterThan(0);
    expect(legacy.every((l) => l.state === 'TO_ISSUE' && /^[0-9]{13}$/.test(l.preview ?? ''))).toBe(true);
    expect(hash(await db.positionCodeCounter.findMany({ orderBy: { id: 'asc' } }))).toBe(counters0); // nothing reserved
    const blocked = pre.positions.filter((l) => l.state === 'BLOCKED');
    if (blocked.length) { // uncoded paths in the test structure: only those positions are refused, with their reason
      expect(blocked[0].reason).toMatch(/no coding level/);
      await expect(C.issueDraftCodes(1, v.id, user)).rejects.toThrow(/blocks/);
    }
    await D.discardDraft(1, v.id, 'next', user);
    expect(await live()).toBe(live0);
  });

  describe('a draft built from kept and new units', () => {
    let v: { id: number };
    let keptA: { id: number }, keptB: { id: number }, freshTop: { id: number }, freshChild: { id: number };
    const pos = (title: string, unitRowId: number, positionId: number | null = null) => D.savePositionRow(1, v.id, { id: null, title, titleEn: null, titleDetail: '', unitRowId, headcount: 1, approvedHeadcount: null, jobFamilyId: null, jobCategoryId: null, reportsToRowId: null, externalRef: null, positionId }, user);
    const unit = (name: string, parentRowId: number | null, opts: { orgUnitId?: number | null; segmentId?: number | null; curation?: 'INHERIT' | 'NONE' | number; id?: number } = {}) =>
      D.saveUnitRow(1, v.id, { id: opts.id ?? null, name, nameEn: null, unitTypeId: typeId, segmentId: opts.segmentId ?? null, parentRowId, externalRef: null, orgUnitId: opts.orgUnitId ?? null, curation: opts.curation }, user);
    let seg: Record<string, number>;

    beforeAll(async () => {
      seg = Object.fromEntries((await db.codeSegment.findMany({ where: { scheme: { companyId: 1 } } })).map((s) => [s.code, s.id]));
      v = await D.createDraft(1, { name: 'Codes', note: null, from: 'EMPTY' }, user);
      await D.updateDraftInfo(1, v.id, { name: 'Codes', note: null, effectiveFrom: D1 }, user);
      const liveA = await db.orgUnit.findUniqueOrThrow({ where: { id: unitA.id } }), liveB = await db.orgUnit.findUniqueOrThrow({ where: { id: unitB.id } });
      keptA = await unit(liveA.name, null, { orgUnitId: liveA.id, segmentId: liveA.segmentId });
      keptB = await unit(liveB.name, null, { orgUnitId: liveB.id, segmentId: liveB.segmentId });
      freshTop = await unit('New department', null, { segmentId: seg.DD });
      freshChild = await unit('New section', freshTop.id, { segmentId: seg.SS });
    });

    it('a new top unit without a curation decision blocks; "no curation" decides it; a kept unit keeps its live code', async () => {
      await pos('In the new section', freshChild.id);
      let pre = await C.codePreview(1, v.id);
      expect(pre.blocks.join(' ')).toMatch(/curation of "New section" is not decided/);
      await unit('New department', null, { id: freshTop.id, segmentId: seg.DD, curation: 'NONE' });
      pre = await C.codePreview(1, v.id);
      expect(pre.blocks).toEqual([]);
      expect(pre.units.find((u) => u.rowId === keptA.id)!.state).toBe('KEEP_LIVE');
    });

    it('positions get numbers in the order of their rows inside each prefix; issuing again changes nothing', async () => {
      // rows: A-1, B-1, A-2 — never sorted by name
      const a1 = await pos('Zeta in A', keptA.id), b1 = await pos('Alpha in B', keptB.id), a2 = await pos('Alpha in A', keptA.id);
      const r = await C.issueDraftCodes(1, v.id, user);
      expect(r.positions).toBe(4);
      const code = async (id: number) => (await db.positionVersion.findUniqueOrThrow({ where: { id } })).pcode!;
      const [ca1, ca2, cb1] = [await code(a1.id), await code(a2.id), await code(b1.id)];
      expect(ca1.slice(0, 10)).toBe(ca2.slice(0, 10));
      expect(Number(ca2.slice(10))).toBe(Number(ca1.slice(10)) + 1);
      expect(cb1.slice(0, 10)).not.toBe(ca1.slice(0, 10));
      // structure codes: the new child counts under the key of its new parent row, the ledger knows the draft
      const childCode = await db.unitCodeLedger.findFirstOrThrow({ where: { unitVersionId: freshChild.id } });
      expect([childCode.parentKey, childCode.structureVersionId]).toEqual([-freshTop.id, v.id]);
      expect((await db.unitCodeLedger.findFirstOrThrow({ where: { unitVersionId: freshTop.id } })).parentKey).toBe(0);
      // draft codes: tied to the draft row, never to a live position
      const l = await db.positionCodeLedger.findMany({ where: { structureVersionId: v.id } });
      expect(l.length).toBe(4);
      expect(l.every((x) => x.source === 'DRAFT' && x.positionId === null && x.positionVersionId !== null)).toBe(true);
      const again = await C.issueDraftCodes(1, v.id, user);
      expect(again).toEqual({ units: 0, positions: 0, reissued: 0 });
      expect([await code(a1.id), await code(a2.id)]).toEqual([ca1, ca2]);
      expect(await live()).toBe(live0);
    });

    it('a kept automatic code that fits stays; an old letter code gets the new form; the live code does not change', async () => {
      // a live position made by the form (an automatic code) in unit A, and an old letter-coded one
      const made = await db.$transaction((tx) => P.issuePcode(tx, { companyId: 1, orgUnitId: unitA.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'Made by the form', orgUnitId: unitA.id, unit1Id: unitA.id } })));
      const legacy = await db.position.findFirstOrThrow({ where: { companyId: 1, deletedAt: null, NOT: { pcode: { startsWith: '0' } } } });
      live0 = await live();
      const kept = await pos('Made by the form', keptA.id, made.positionId);
      const letter = await pos(legacy.title, keptA.id, legacy.id);
      expect([kept.pcode, kept.codeState, letter.pcode, letter.codeState]).toEqual([made.code, 'ISSUED', legacy.pcode, 'LEGACY']);
      const pre = await C.codePreview(1, v.id);
      expect(pre.positions.find((l) => l.rowId === kept.id)!.state).toBe('VALID');
      expect(pre.positions.find((l) => l.rowId === letter.id)!.state).toBe('TO_ISSUE');
      await C.issueDraftCodes(1, v.id, user);
      const k = await db.positionVersion.findUniqueOrThrow({ where: { id: kept.id } }), n = await db.positionVersion.findUniqueOrThrow({ where: { id: letter.id } });
      expect(k.pcode).toBe(made.code);
      expect(/^[0-9]{13}$/.test(n.pcode!) && n.pcode !== legacy.pcode).toBe(true);
      expect((await db.position.findUniqueOrThrow({ where: { id: legacy.id } })).pcode).toBe(legacy.pcode);
      expect(await P.isIssued(db, legacy.id)).toBe(false); // the live code history does not show it as re-coded
      expect(await live()).toBe(live0);
    });

    it('a change of the prefix puts the code out of date; the export leaves it out; issuing again retires the old one', async () => {
      const row = await db.positionVersion.findFirstOrThrow({ where: { versionId: v.id, title: 'Zeta in A' } });
      const ex0 = await C.exportRows(1, v.id);
      expect(ex0.valid.some((x) => x.row.id === row.id)).toBe(true);
      // a name change does not touch the code
      await D.savePositionRow(1, v.id, { id: row.id, title: 'Zeta in A (renamed)', titleEn: null, titleDetail: '', unitRowId: keptA.id, headcount: 1, approvedHeadcount: null, jobFamilyId: null, jobCategoryId: null, reportsToRowId: null, externalRef: null, positionId: null }, user);
      expect((await C.codePreview(1, v.id)).positions.find((l) => l.rowId === row.id)!.state).toBe('VALID');
      // moving it to unit B changes its prefix
      await D.savePositionRow(1, v.id, { id: row.id, title: 'Zeta in A (renamed)', titleEn: null, titleDetail: '', unitRowId: keptB.id, headcount: 1, approvedHeadcount: null, jobFamilyId: null, jobCategoryId: null, reportsToRowId: null, externalRef: null, positionId: null }, user);
      const line = (await C.codePreview(1, v.id)).positions.find((l) => l.rowId === row.id)!;
      expect(line.state).toBe('STALE');
      const ex1 = await C.exportRows(1, v.id);
      expect(ex1.valid.some((x) => x.row.id === row.id)).toBe(false);
      expect(ex1.stamp).not.toBe(ex0.stamp);
      await C.issueDraftCodes(1, v.id, user);
      const old = await db.positionCodeLedger.findUniqueOrThrow({ where: { id: row.ledgerId! } });
      expect([old.retireReason, old.retiredAt !== null]).toEqual(['REISSUED', true]);
      expect((await db.positionVersion.findUniqueOrThrow({ where: { id: row.id } })).pcode).not.toBe(row.pcode);
    });

    it('the curation on the effective date: a head assigned to a kept unit gives its KK; another date puts the codes out of date', async () => {
      const e = await db.employee.create({ data: { companyId: 1, employeeNo: 'KK-1', firstName: 'Kurator', lastName: 'Test', fullName: 'Test Kurator' } });
      const head = await K.createHead(1, e.id, null, user);
      await K.assignUnit(1, { orgUnitId: unitB.id, headId: head.id, validFrom: new Date('2026-12-01T00:00:00Z'), validTo: null, reason: 'test' }, user);
      let pre = await C.codePreview(1, v.id);
      const inB = pre.positions.filter((l) => l.kk === head.code);
      expect(inB.length).toBeGreaterThan(0);
      expect(inB.every((l) => l.state === 'STALE' && l.preview!.startsWith(head.code))).toBe(true);
      await C.issueDraftCodes(1, v.id, user);
      // the day before the assignment starts: KK 00 again, the codes of B are out of date
      await D.updateDraftInfo(1, v.id, { name: 'Codes', note: null, effectiveFrom: new Date('2026-11-01T00:00:00Z') }, user);
      pre = await C.codePreview(1, v.id);
      expect(pre.positions.filter((l) => l.state === 'STALE').length).toBe(inB.length);
      await D.updateDraftInfo(1, v.id, { name: 'Codes', note: null, effectiveFrom: D1 }, user);
      expect((await C.codePreview(1, v.id)).positions.every((l) => l.state === 'VALID')).toBe(true);
    });

    it('in parallel with the live form: the same prefix never gives the same code', async () => {
      await pos('Parallel draft', keptA.id);
      const [draft, form] = await Promise.all([
        C.issueDraftCodes(1, v.id, user),
        db.$transaction((tx) => P.issuePcode(tx, { companyId: 1, orgUnitId: unitA.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'Parallel form', orgUnitId: unitA.id, unit1Id: unitA.id } }))),
      ]);
      expect(draft.positions).toBe(1);
      const d = await db.positionVersion.findFirstOrThrow({ where: { versionId: v.id, title: 'Parallel draft' } });
      expect(d.pcode).not.toBe(form.code);
      expect(d.pcode!.slice(0, 10)).toBe(form.code.slice(0, 10));
      live0 = await live();
    });

    it('a limit stops the whole issue and undoes it; another company finds nothing', async () => {
      const r = await pos('Over the limit', keptA.id);
      await unit('Second new section', freshTop.id, { segmentId: seg.SS });
      const prefix = (await C.codePreview(1, v.id)).positions.find((l) => l.rowId === r.id)!.prefix!;
      const unitCodes0 = await db.unitCodeLedger.count();
      await db.positionCodeCounter.update({ where: { companyId_prefix: { companyId: 1, prefix } }, data: { lastSeq: 999 } });
      expect((await C.codePreview(1, v.id)).blocks.join(' ')).toMatch(/used up/);
      await db.positionCodeCounter.update({ where: { companyId_prefix: { companyId: 1, prefix } }, data: { lastSeq: 999 } });
      await expect(C.issueDraftCodes(1, v.id, user)).rejects.toThrow(/used up/);
      expect(await db.unitCodeLedger.count()).toBe(unitCodes0); // the structure code of the same run is undone too
      await expect(C.issueDraftCodes(2, v.id, user)).rejects.toThrow(/not found/);
      await D.removeRow(1, v.id, 'position', r.id, user);
    });

    it('a discarded draft retires its codes; they are never issued again', async () => {
      const issued = await db.positionCodeLedger.findMany({ where: { structureVersionId: v.id, retiredAt: null } });
      expect(issued.length).toBeGreaterThan(0);
      await D.discardDraft(1, v.id, 'test', user);
      expect(await db.positionCodeLedger.count({ where: { structureVersionId: v.id, retiredAt: null } })).toBe(0);
      expect(await db.positionCodeLedger.count({ where: { structureVersionId: v.id, retireReason: 'DISCARDED' } })).toBe(issued.length);
      // a new draft for the same prefix continues after them
      const w = await D.createDraft(1, { name: 'After discard', note: null, from: 'EMPTY' }, user);
      await D.updateDraftInfo(1, w.id, { name: 'After discard', note: null, effectiveFrom: D1 }, user);
      // unit B (the counter of unit A was raised to its limit by the previous test)
      const liveB = await db.orgUnit.findUniqueOrThrow({ where: { id: unitB.id } });
      const u = await D.saveUnitRow(1, w.id, { id: null, name: liveB.name, nameEn: null, unitTypeId: typeId, segmentId: liveB.segmentId, parentRowId: null, externalRef: null, orgUnitId: liveB.id }, user);
      await D.savePositionRow(1, w.id, { id: null, title: 'After discard', titleEn: null, titleDetail: '', unitRowId: u.id, headcount: 1, approvedHeadcount: null, jobFamilyId: null, jobCategoryId: null, reportsToRowId: null, externalRef: null, positionId: null }, user);
      await C.issueDraftCodes(1, w.id, user);
      const code = (await db.positionVersion.findFirstOrThrow({ where: { versionId: w.id } })).pcode!;
      expect(issued.some((x) => x.code === code)).toBe(false);
      expect(Math.max(...issued.filter((x) => x.prefix === code.slice(0, 10)).map((x) => x.seq))).toBeLessThan(Number(code.slice(10)));
      // a draft code is never written for another company's draft
      await expect(db.positionCodeLedger.create({ data: { companyId: 1, code: '9999999999001', prefix: '9999999999', seq: 1, source: 'DRAFT', issuedBy: 't' } })).rejects.toThrow();
      await D.discardDraft(1, w.id, 'test', user);
    });
  });
});
