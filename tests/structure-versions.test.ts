// Structure versions, step A (docs/11-structure-versions-plan.md, 2026-10-28): the foundation only.
// The live tables stay the active structure; the version tables hold drafts and frozen content. Checked here:
// the initial version (setup and the migration backfill, both idempotent), one active / one draft per company,
// company isolation and same-version links in the database, stable ids apart from version rows, and that a
// frozen version does not follow later renames or recodes of the live records. Isolated test database only.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';

const user = { id: 1, name: 'Structure version test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let V: typeof import('@/core/structure-versions');

const MIGRATION = path.resolve(__dirname, '../prisma/migrations/20261028100000_structure_versions/migration.sql');
const backfill = () => {
  const sql = fs.readFileSync(MIGRATION, 'utf8');
  return sql.slice(sql.indexOf('-- BACKFILL BEGIN'), sql.indexOf('-- BACKFILL END')).split('\n').slice(1).join('\n').trim().replace(/;$/, '');
};
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
/** Everything the rest of the application reads: the live structure, positions, codes, assignments, curation, grading. */
const liveState = async () => hash([
  await db.orgUnit.findMany({ where: { companyId: 1 }, orderBy: { id: 'asc' }, omit: { updatedAt: true } }),
  await db.position.findMany({ where: { companyId: 1 }, orderBy: { id: 'asc' }, omit: { updatedAt: true } }),
  await db.positionCodeLedger.findMany({ orderBy: { id: 'asc' } }),
  await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } }),
  await db.curationAssignment.findMany({ orderBy: { id: 'asc' } }),
  await db.assessmentResult.findMany({ orderBy: { id: 'asc' } }),
  await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }),
]);

describe('structure versions — the foundation (isolated test database)', () => {
  let other: { id: number };
  let live0: string;

  beforeAll(async () => {
    testDb = await useTestDatabase('structure_versions');
    db = (await import('@/server/db')).db;
    V = await import('@/core/structure-versions');
    live0 = await liveState();
    // a second company with a small structure of its own
    other = await db.company.create({ data: { code: 'SV2', name: 'Second company', licensedUsers: 1 } });
    const top = await db.orgUnit.create({ data: { companyId: other.id, name: 'Top 2', type: 'Departament', level: 1, code: 'OU9001' } });
    const sub = await db.orgUnit.create({ data: { companyId: other.id, name: 'Sub 2', type: 'Şöbə', level: 2, parentId: top.id, code: 'OU9002' } });
    await db.position.create({ data: { companyId: other.id, pcode: 'SV2-001', title: 'Head 2', orgUnitId: top.id, unit1Id: top.id, headcount: 1 } });
    await db.position.create({ data: { companyId: other.id, pcode: 'SV2-002', title: 'Specialist 2', orgUnitId: sub.id, unit1Id: top.id, unit2Id: sub.id, headcount: 2 } });
  }, 120000);
  afterAll(async () => { await db?.$disconnect(); await testDb?.drop(); });

  it('a new installation has one active "Versiya 1": effective start unknown, no rows; running setup again adds nothing', async () => {
    const v = await V.activeStructureVersion(1);
    expect(v).toMatchObject({ no: 1, name: V.FIRST_VERSION_NAME, status: 'ACTIVE', migrated: false, effectiveFrom: null, frozenAt: null });
    expect(await db.unitVersion.count()).toBe(0);
    expect(await db.positionVersion.count()).toBe(0);
    expect((await V.ensureStructureVersion(1, user)).created).toBe(false);
    expect(await db.structureVersion.count({ where: { companyId: 1 } })).toBe(1);
  });

  it('the migration backfill: an existing company gets "Versiya 1 — köçürülmüş" (migration time, start unknown, live summary); again adds nothing', async () => {
    const before = await db.structureVersion.findMany({ orderBy: { id: 'asc' } });
    await db.$executeRawUnsafe(backfill());
    const v = await db.structureVersion.findFirstOrThrow({ where: { companyId: other.id } });
    expect(v).toMatchObject({ no: 1, name: V.MIGRATED_VERSION_NAME, status: 'ACTIVE', migrated: true, effectiveFrom: null, frozenAt: null });
    expect(v.migratedAt).toBeInstanceOf(Date);
    expect(v.note).toMatch(/bərpa edilməyib/);
    expect(v.note).toMatch(/məlum deyil/);
    const summary = JSON.parse(v.migrationSummary!);
    expect(summary).toMatchObject({ units: 2, positions: 2, positionsWithUnit: 2, assignments: 0, unitsCoded: 0 });
    expect(summary.structureHash).toMatch(/^[0-9a-f]{32}$/);
    // company 1 already had a version: untouched
    expect(await db.structureVersion.findMany({ where: { id: { in: before.map((b) => b.id) } }, orderBy: { id: 'asc' } })).toEqual(before);
    await db.$executeRawUnsafe(backfill());
    expect(await db.structureVersion.count()).toBe(before.length + 1);
    expect((await V.ensureStructureVersion(other.id, user)).created).toBe(false);
  });

  it('one active and at most one open draft per company; a company does not block another', async () => {
    await expect(db.structureVersion.create({ data: { companyId: 1, no: 2, name: 'Second active', status: 'ACTIVE', createdBy: 't' } })).rejects.toThrow();
    const draft = await db.structureVersion.create({ data: { companyId: 1, no: 2, name: 'Draft', createdBy: 't' } });
    await expect(db.structureVersion.create({ data: { companyId: 1, no: 3, name: 'Second draft', createdBy: 't' } })).rejects.toThrow();
    const otherDraft = await db.structureVersion.create({ data: { companyId: other.id, no: 2, name: 'Draft 2', createdBy: 't' } });
    // a version starts as a draft; it does not jump to archived; a used version is not removed
    await expect(db.structureVersion.create({ data: { companyId: 1, no: 9, name: 'Archived', status: 'ARCHIVED', createdBy: 't' } })).rejects.toThrow();
    await expect(db.structureVersion.update({ where: { id: draft.id }, data: { status: 'ARCHIVED' } })).rejects.toThrow();
    await expect(db.structureVersion.delete({ where: { id: (await V.activeStructureVersion(1))!.id } })).rejects.toThrow(/draft/);
    // the origin does not change
    await expect(db.structureVersion.update({ where: { id: draft.id }, data: { companyId: other.id } })).rejects.toThrow();
    await db.structureVersion.delete({ where: { id: otherDraft.id } });
    await db.structureVersion.delete({ where: { id: draft.id } });
  });

  it('stable identity apart from version rows; company and same-version links are checked by the database', async () => {
    const draft = await db.structureVersion.create({ data: { companyId: 1, no: 2, name: 'Draft rows', createdBy: 't' } });
    const unit = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, level: 1, deletedAt: null }, orderBy: { id: 'asc' } });
    const position = await db.position.findFirstOrThrow({ where: { companyId: 1, deletedAt: null }, orderBy: { id: 'asc' } });
    const foreignUnit = await db.orgUnit.findFirstOrThrow({ where: { companyId: other.id } });
    const foreignPosition = await db.position.findFirstOrThrow({ where: { companyId: other.id } });
    const row = { companyId: 1, versionId: draft.id, type: 'Departament', level: 1 };
    // a continuing unit carries its stable id; a new one has none yet
    const kept = await db.unitVersion.create({ data: { ...row, orgUnitId: unit.id, draftKey: `U${unit.id}`, name: 'Renamed in the draft', matchBasis: 'STABLE_ID' } });
    const fresh = await db.unitVersion.create({ data: { ...row, draftKey: 'NEW-1', name: 'A new unit', matchBasis: 'NEW' } });
    expect(kept.orgUnitId).toBe(unit.id);
    expect(fresh.orgUnitId).toBeNull();
    // the live unit is not touched by its draft row
    expect((await db.orgUnit.findUniqueOrThrow({ where: { id: unit.id } })).name).toBe(unit.name);
    // a continuing row needs its stable id; one stable id once per version; a draft key once per version
    await expect(db.unitVersion.create({ data: { ...row, draftKey: 'X1', name: 'x', matchBasis: 'STABLE_ID' } })).rejects.toThrow();
    await expect(db.unitVersion.create({ data: { ...row, orgUnitId: unit.id, draftKey: 'X2', name: 'x', matchBasis: 'ADMIN' } })).rejects.toThrow();
    await expect(db.unitVersion.create({ data: { ...row, draftKey: 'NEW-1', name: 'x', matchBasis: 'NEW' } })).rejects.toThrow();
    // company isolation
    await expect(db.unitVersion.create({ data: { ...row, orgUnitId: foreignUnit.id, draftKey: 'F1', name: 'x', matchBasis: 'STABLE_ID' } })).rejects.toThrow(/own company/);
    await expect(db.unitVersion.create({ data: { ...row, companyId: other.id, draftKey: 'F2', name: 'x', matchBasis: 'NEW' } })).rejects.toThrow(/company of its version/);
    await expect(db.positionVersion.create({ data: { companyId: 1, versionId: draft.id, positionId: foreignPosition.id, draftKey: 'F3', title: 'x', codeState: 'LEGACY', pcode: 'F3', matchBasis: 'STABLE_ID' } })).rejects.toThrow(/own company/);
    await expect(db.structureLineage.create({ data: { companyId: 1, versionId: draft.id, entity: 'UNIT', kind: 'ABOLISH', groupKey: 'g', fromUnitId: foreignUnit.id, basis: 'ADMIN', createdBy: 't' } })).rejects.toThrow(/one company/);
    // a row links to rows of its own version only
    const otherDraft = await db.structureVersion.create({ data: { companyId: other.id, no: 2, name: 'Other draft', createdBy: 't' } });
    const foreignRow = await db.unitVersion.create({ data: { companyId: other.id, versionId: otherDraft.id, orgUnitId: foreignUnit.id, draftKey: 'O1', name: 'o', type: 'Departament', level: 1, matchBasis: 'STABLE_ID' } });
    await expect(db.unitVersion.create({ data: { ...row, level: 2, parentRowId: foreignRow.id, draftKey: 'P1', name: 'x', matchBasis: 'NEW' } })).rejects.toThrow(/own structure version/);
    // positions: the stable id, a code only once issued, the home unit in the same version
    const pos = await db.positionVersion.create({ data: { companyId: 1, versionId: draft.id, positionId: position.id, draftKey: `P${position.id}`, unitRowId: kept.id, title: position.title, pcode: position.pcode, codeState: 'LEGACY', matchBasis: 'STABLE_ID' } });
    const planned = await db.positionVersion.create({ data: { companyId: 1, versionId: draft.id, draftKey: 'NEWP-1', unitRowId: fresh.id, title: 'A new position', codeState: 'PREVIEW', matchBasis: 'NEW' } });
    expect([pos.positionId, planned.positionId, planned.pcode]).toEqual([position.id, null, null]);
    await expect(db.positionVersion.create({ data: { companyId: 1, versionId: draft.id, draftKey: 'NEWP-2', title: 'x', codeState: 'PREVIEW', pcode: '0101000000001', matchBasis: 'NEW' } })).rejects.toThrow();
    await expect(db.positionVersion.create({ data: { companyId: 1, versionId: draft.id, draftKey: 'NEWP-3', unitRowId: foreignRow.id, title: 'x', codeState: 'PREVIEW', matchBasis: 'NEW' } })).rejects.toThrow(/own structure version/);
    // merge / split are links, not a forced 1:1 — one group, several sources
    await db.structureLineage.create({ data: { companyId: 1, versionId: draft.id, entity: 'UNIT', kind: 'MERGE', groupKey: 'm1', fromUnitId: unit.id, toUnitRowId: fresh.id, basis: 'ADMIN', createdBy: 't' } });
    // a discarded draft keeps its rows and never changes again
    await db.structureVersion.update({ where: { id: draft.id }, data: { status: 'DISCARDED', discardedAt: new Date(), discardedBy: 't', discardReason: 'test' } });
    await expect(db.unitVersion.update({ where: { id: kept.id }, data: { name: 'changed' } })).rejects.toThrow(/archived or discarded/);
    await expect(db.structureVersion.update({ where: { id: draft.id }, data: { name: 'changed' } })).rejects.toThrow(/does not change/);
    expect(await db.unitVersion.count({ where: { versionId: draft.id } })).toBe(2);
    await db.unitVersion.delete({ where: { id: foreignRow.id } });
    await db.structureVersion.delete({ where: { id: otherDraft.id } });
  });

  it('the active version is the live tables: no free rows for it, and a frozen version cannot stay active', async () => {
    const active = (await V.activeStructureVersion(1))!;
    const unit = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, deletedAt: null } });
    await expect(db.unitVersion.create({ data: { companyId: 1, versionId: active.id, orgUnitId: unit.id, draftKey: 'A1', name: 'x', type: 'x', level: 1, matchBasis: 'STABLE_ID' } })).rejects.toThrow(/live tables/);
    await expect(db.structureVersion.update({ where: { id: active.id }, data: { frozenAt: new Date() } })).rejects.toThrow(/frozen once/);
    // freezing without archiving in the same transaction is refused at commit; nothing stays behind
    await expect(db.$transaction((tx) => V.freezeActiveStructure(tx, 1, user), { timeout: 120000 })).rejects.toThrow(/archived in the same transaction/);
    expect(await db.unitVersion.count({ where: { versionId: active.id } })).toBe(0);
    expect((await db.structureVersion.findUniqueOrThrow({ where: { id: active.id } })).frozenAt).toBeNull();
    // archiving needs the frozen content
    await expect(db.structureVersion.update({ where: { id: active.id }, data: { status: 'ARCHIVED' } })).rejects.toThrow();
  });

  it('a frozen version is complete and does not follow later renames, recodes or moves of the live records', async () => {
    const live = { units: await db.orgUnit.findMany({ where: { companyId: 1, deletedAt: null } }), positions: await db.position.findMany({ where: { companyId: 1, deletedAt: null } }) };
    const v1 = (await V.activeStructureVersion(1))!;
    const next = await db.structureVersion.create({ data: { companyId: 1, no: 3, name: 'Version 2', baseVersionId: v1.id, createdBy: 't' } });
    // the replacement, as step E will do it: freeze, archive, activate — one transaction
    const counts = await db.$transaction(async (tx) => {
      const c = await V.freezeActiveStructure(tx, 1, user);
      await tx.structureVersion.update({ where: { id: v1.id }, data: { status: 'ARCHIVED', archivedAt: new Date(), archivedBy: 't', effectiveTo: new Date('2026-10-27') } });
      await tx.structureVersion.update({ where: { id: next.id }, data: { status: 'ACTIVE', activatedAt: new Date(), activatedBy: 't', effectiveFrom: new Date('2026-10-28') } });
      return c;
    }, { timeout: 120000 });
    // step F: the freeze also keeps the assignments as recorded (none in this test database)
    expect(counts).toEqual({ units: live.units.length, positions: live.positions.length, assignments: await db.employeeAssignment.count({ where: { companyId: 1 } }) });

    // complete: every unit with its parent, every position with its home unit, grading chain and code
    const units = await db.unitVersion.findMany({ where: { versionId: v1.id }, include: { parent: true } });
    const positions = await db.positionVersion.findMany({ where: { versionId: v1.id }, include: { unit: true, unit1: true, unit2: true, unit3: true, reportsTo: true } });
    expect(units.length).toBe(live.units.length);
    for (const u of live.units) {
      const r = units.find((x) => x.orgUnitId === u.id)!;
      expect([r.name, r.code, r.level, r.type, r.segmentCode, r.active, r.parent?.orgUnitId ?? null]).toEqual([u.name, u.code, u.level, u.type, u.segmentCode, u.active, u.parentId]);
    }
    for (const p of live.positions) {
      const r = positions.find((x) => x.positionId === p.id)!;
      expect([r.pcode, r.title, r.headcount, r.unit?.orgUnitId ?? null, r.unit1?.orgUnitId ?? null, r.unit2?.orgUnitId ?? null, r.unit3?.orgUnitId ?? null, r.reportsTo?.positionId ?? null])
        .toEqual([p.pcode, p.title, p.headcount, p.orgUnitId, p.unit1Id, p.unit2Id, p.unit3Id, p.reportsToId]);
    }
    const ledgerCount = await db.positionCodeLedger.count({ where: { companyId: 1, retiredAt: null, positionId: { not: null } } });
    expect(positions.filter((r) => r.codeState === 'ISSUED').length).toBe(ledgerCount);

    const frozen = async () => hash([await db.unitVersion.findMany({ where: { versionId: v1.id }, orderBy: { id: 'asc' } }), await db.positionVersion.findMany({ where: { versionId: v1.id }, orderBy: { id: 'asc' } })]);
    const f0 = await frozen();
    // today's records change: a unit is renamed and recoded, a position renamed, its code and headcount changed
    const u = live.units.find((x) => x.segmentCode === null && x.level === 1)!;
    const p = live.positions.find((x) => !/^[0-9]{13}$/.test(x.pcode))!;
    await db.orgUnit.update({ where: { id: u.id }, data: { name: `${u.name} (renamed)`, code: 'OU8888' } });
    await db.position.update({ where: { id: p.id }, data: { title: `${p.title} (renamed)`, headcount: p.headcount + 5, pcode: `${p.pcode}-X` } });
    expect(await frozen()).toBe(f0);
    const r = await db.unitVersion.findFirstOrThrow({ where: { versionId: v1.id, orgUnitId: u.id } });
    expect([r.name, r.code]).toEqual([u.name, u.code]);
    // and the frozen rows themselves are read-only
    await expect(db.unitVersion.update({ where: { id: r.id }, data: { name: 'x' } })).rejects.toThrow(/archived or discarded/);
    await expect(db.positionVersion.deleteMany({ where: { versionId: v1.id } })).rejects.toThrow(/archived or discarded/);
    await expect(db.structureVersion.update({ where: { id: v1.id }, data: { status: 'ACTIVE' } })).rejects.toThrow(/does not change/);
    // undo the live edits of this test
    await db.orgUnit.update({ where: { id: u.id }, data: { name: u.name, code: u.code } });
    await db.position.update({ where: { id: p.id }, data: { title: p.title, headcount: p.headcount, pcode: p.pcode } });
  });

  it('no live record of the company changed: structure, positions, codes, assignments, curation, results and snapshots', async () => {
    expect(await liveState()).toBe(live0);
  });
});
