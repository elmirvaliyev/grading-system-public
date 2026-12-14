// Structure drafts, step B (docs/11-structure-versions-plan.md): a new structure prepared by hand or from Excel
// in a DRAFT version. Checked: empty and copied drafts, new and continuing rows (never by name), parents below
// their children in the file, circles, duplicate keys, ids of another company, re-import without duplicates,
// the source order of positions, stale drafts (nothing applied by itself), refusals on non-drafts, and that the
// live structure, codes, assignments, curation, results and snapshots do not change. Isolated test database only.

import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';

const user = { id: 1, name: 'Draft test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let D: typeof import('@/core/structure-drafts');
let I: typeof import('@/server/import/structure-draft');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const liveState = async () => hash([
  await db.orgUnit.findMany({ orderBy: { id: 'asc' } }),
  await db.position.findMany({ orderBy: { id: 'asc' } }),
  await db.positionCodeCounter.findMany({ orderBy: { id: 'asc' } }),
  await db.positionCodeLedger.findMany({ orderBy: { id: 'asc' } }),
  await db.unitCodeLedger.findMany({ orderBy: { id: 'asc' } }),
  await db.employeeAssignment.findMany({ orderBy: { id: 'asc' } }),
  await db.curationAssignment.findMany({ orderBy: { id: 'asc' } }),
  await db.assessmentResult.findMany({ orderBy: { id: 'asc' } }),
  await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }),
  await db.organisationalUnitType.count(), await db.jobFamily.count(), await db.jobCategory.count(),
]);

const HEAD = ['Record type', 'External key', 'Existing ID', 'Action', 'Name', 'Name (EN)', 'Parent unit (external key)', 'Reports to (external key)', 'Organisational unit type', 'Coding level', 'Job family', 'Position category', 'Headcount', 'Source row number'];
type Line = Partial<Record<'type' | 'key' | 'id' | 'action' | 'name' | 'parent' | 'reports' | 'unitType' | 'headcount' | 'source', string>>;
const sheet = (lines: Line[]) => ({ headers: HEAD, rows: lines.map((l, i) => ({ n: i + 2, c: [l.type ?? '', l.key ?? '', l.id ?? '', l.action ?? '', l.name ?? '', '', l.parent ?? '', l.reports ?? '', l.unitType ?? '', '', '', '', l.headcount ?? '', l.source ?? ''] })) });

/** Stages a sheet as the upload action does and returns the run id. */
async function stage(versionId: number, lines: Line[]) {
  const s = sheet(lines);
  const run = await db.importRun.create({ data: { type: I.DRAFT_IMPORT_TYPE, fileName: 'test.xlsx', mode: 'UPDATE', atomic: true, companyId: 1, headers: JSON.stringify(s.headers), mapping: JSON.stringify(I.draftAutoMap(s.headers)), staged: JSON.stringify(s.rows), rowsRead: s.rows.length, userName: 't', result: JSON.stringify({ structureVersionId: versionId }) } });
  return run.id;
}
const plan = (versionId: number, lines: Line[]) => { const s = sheet(lines); return I.planDraftImport(1, versionId, s, I.draftAutoMap(s.headers)); };
const commit = async (versionId: number, lines: Line[]) => {
  const run = await stage(versionId, lines);
  const v = await db.structureVersion.findUniqueOrThrow({ where: { id: versionId } });
  return I.commitDraftImport(1, versionId, run, D.draftRevision(v), user);
};
const reasons = (p: { issues: { level: string; reason: string }[] }) => p.issues.filter((i) => i.level === 'error').map((i) => i.reason).join(' | ');

describe('structure drafts (isolated test database)', () => {
  let live0: string;
  let unitType: string;
  let liveUnit: { id: number; code: string | null; name: string };
  let livePosition: { id: number; pcode: string };
  let otherUnit: { id: number };

  beforeAll(async () => {
    testDb = await useTestDatabase('structure_drafts');
    db = (await import('@/server/db')).db;
    D = await import('@/core/structure-drafts');
    I = await import('@/server/import/structure-draft');
    const other = await db.company.create({ data: { code: 'SD2', name: 'Draft other company', licensedUsers: 1 } });
    otherUnit = await db.orgUnit.create({ data: { companyId: other.id, name: 'Foreign', type: 'Departament', level: 1, code: 'OU7001' } });
    unitType = (await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, active: true } })).code;
    liveUnit = (await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, level: 1, deletedAt: null, children: { some: {} } }, orderBy: { id: 'asc' } }));
    livePosition = await db.position.findFirstOrThrow({ where: { companyId: 1, orgUnitId: liveUnit.id, deletedAt: null } });
    live0 = await liveState();
  }, 120000);
  afterAll(async () => { await db?.$disconnect(); await testDb?.drop(); });

  it('an empty draft: no rows, the base holds every live record; only one open draft; nothing live changes', async () => {
    const v = await D.createDraft(1, { name: 'Empty draft', note: 'test', from: 'EMPTY' }, user);
    expect(v.status).toBe('DRAFT');
    expect(await db.unitVersion.count({ where: { versionId: v.id } })).toBe(0);
    const base = D.readStamp(v.baseStamp);
    expect(Object.keys(base.units).length).toBe(await db.orgUnit.count({ where: { companyId: 1, deletedAt: null } }));
    await expect(D.createDraft(1, { name: 'Second', note: null, from: 'EMPTY' }, user)).rejects.toThrow(/already an open draft/);
    const o = await D.draftOverview(1, v.id);
    expect(o.notContinuedUnits.length).toBe(Object.keys(base.units).length);
    await D.updateDraftInfo(1, v.id, { name: 'Empty draft (renamed)', note: 'described' }, user);
    await D.discardDraft(1, v.id, 'test', user);
    await expect(D.saveUnitRow(1, v.id, { id: null, name: 'x', nameEn: null, unitTypeId: null, segmentId: null, parentRowId: null, externalRef: null, orgUnitId: null }, user)).rejects.toThrow(/Only a draft/);
    expect(await liveState()).toBe(live0);
  });

  it('a copy of the active structure: every unit and position continues with its id and chain', async () => {
    const v = await D.createDraft(1, { name: 'Copy', note: null, from: 'ACTIVE' }, user);
    const [units, positions] = [await db.orgUnit.findMany({ where: { companyId: 1, deletedAt: null } }), await db.position.findMany({ where: { companyId: 1, deletedAt: null } })];
    const rows = await db.positionVersion.findMany({ where: { versionId: v.id }, include: { unit1: true, unit2: true, unit3: true } });
    expect(await db.unitVersion.count({ where: { versionId: v.id, matchBasis: 'STABLE_ID' } })).toBe(units.length);
    expect(rows.length).toBe(positions.length);
    for (const p of positions.slice(0, 50)) {
      const r = rows.find((x) => x.positionId === p.id)!;
      expect([r.pcode, r.unit1?.orgUnitId ?? null, r.unit2?.orgUnitId ?? null, r.unit3?.orgUnitId ?? null]).toEqual([p.pcode, p.unit1Id, p.unit2Id, p.unit3Id]);
    }
    expect((await D.draftOverview(1, v.id)).notContinuedUnits.length).toBe(0);
    expect(await liveState()).toBe(live0);
    await D.discardDraft(1, v.id, 'next test', user);
  });

  describe('a draft prepared by hand and from Excel', () => {
    let v: { id: number };
    beforeAll(async () => { v = await D.createDraft(1, { name: 'Work draft', note: null, from: 'EMPTY' }, user); });

    it('by hand: new units with derived levels, no fourth level, no circle; an existing unit continued once; no foreign id', async () => {
      const typeId = (await db.organisationalUnitType.findFirstOrThrow({ where: { companyId: 1, active: true } })).id;
      const u = (name: string, parentRowId: number | null, orgUnitId: number | null = null, id: number | null = null) => D.saveUnitRow(1, v.id, { id, name, nameEn: null, unitTypeId: typeId, segmentId: null, parentRowId, externalRef: null, orgUnitId }, user);
      const a = await u('Level A', null, liveUnit.id);
      expect([a.orgUnitId, a.matchBasis]).toEqual([liveUnit.id, 'ADMIN']);
      const b = await u('Level B', a.id), c = await u('Level C', b.id);
      expect((await db.unitVersion.findUniqueOrThrow({ where: { id: c.id } })).level).toBe(3);
      await expect(u('Level D', c.id)).rejects.toThrow(/three levels/);
      await expect(u('Level A', c.id, null, a.id)).rejects.toThrow(/circle/);
      await expect(u('Again', null, liveUnit.id)).rejects.toThrow(/already continued/);
      await expect(u('Foreign', null, otherUnit.id)).rejects.toThrow(/not found/);
      // a position: no code issued, nothing in the ledger or the counters
      const p = await D.savePositionRow(1, v.id, { id: null, title: 'Draft head', titleEn: null, titleDetail: '', unitRowId: b.id, headcount: 1, approvedHeadcount: null, jobFamilyId: null, jobCategoryId: null, reportsToRowId: null, externalRef: 'MAN-1', positionId: null }, user);
      expect([p.pcode, p.codeState, p.positionId, p.unit1RowId, p.unit2RowId]).toEqual([null, 'PREVIEW', null, a.id, b.id]);
      // taking out a continuing unit records "not continued"; adding it back removes that
      await D.removeRow(1, v.id, 'position', p.id, user);
      await D.removeRow(1, v.id, 'unit', c.id, user);
      await D.removeRow(1, v.id, 'unit', b.id, user);
      await D.removeRow(1, v.id, 'unit', a.id, user);
      expect(await db.structureLineage.count({ where: { versionId: v.id, kind: 'ABOLISH', fromUnitId: liveUnit.id } })).toBe(1);
      await D.restoreLive(1, v.id, 'unit', liveUnit.id, user);
      expect(await db.structureLineage.count({ where: { versionId: v.id, kind: 'ABOLISH', fromUnitId: liveUnit.id } })).toBe(0);
      await D.removeRow(1, v.id, 'unit', (await db.unitVersion.findFirstOrThrow({ where: { versionId: v.id, orgUnitId: liveUnit.id } })).id, user);
      expect(await liveState()).toBe(live0);
    });

    it('Excel: a parent below its child, new and continuing rows, source order of positions, no code issued', async () => {
      const lines: Line[] = [
        { type: 'Position', key: 'P-2', name: 'Specialist', parent: 'U-2', reports: 'P-1', headcount: '2', source: '20' },
        { type: 'Unit', key: 'U-2', name: 'New section', parent: 'U-1', unitType },
        { type: 'Position', key: 'P-1', name: 'Head', parent: 'U-1', headcount: '1', source: '10' },
        { type: 'Unit', key: 'U-1', id: liveUnit.code!, name: `${liveUnit.name} (new name)` },
        { type: 'Position', key: 'P-3', id: livePosition.pcode, name: 'Kept position', parent: 'U-1', source: '15' },
      ];
      const p = await plan(v.id, lines);
      expect(reasons(p)).toBe('');
      expect(p.counts).toMatchObject({ create: 5, error: 0 });
      expect(p.items.find((i) => i.key === 'U-1')!.continues).toBe(liveUnit.code);
      await commit(v.id, lines);
      const rows = await db.positionVersion.findMany({ where: { versionId: v.id }, orderBy: [{ rowNo: 'asc' }] });
      expect(rows.map((r) => r.externalRef)).toEqual(['P-1', 'P-3', 'P-2']);
      const kept = rows.find((r) => r.externalRef === 'P-3')!;
      expect([kept.positionId, kept.pcode]).toEqual([livePosition.id, livePosition.pcode]);
      expect(rows.filter((r) => r.positionId === null).every((r) => r.pcode === null && r.codeState === 'PREVIEW')).toBe(true);
      const spec = rows.find((r) => r.externalRef === 'P-2')!;
      expect(spec.reportsToRowId).toBe(rows.find((r) => r.externalRef === 'P-1')!.id);
      const section = await db.unitVersion.findFirstOrThrow({ where: { versionId: v.id, externalRef: 'U-2' } });
      expect([section.level, section.orgUnitId]).toEqual([2, null]);
      // the same file again: nothing new, nothing changed
      const again = await plan(v.id, lines);
      expect(again.counts).toMatchObject({ create: 0, update: 0, unchanged: 5, error: 0 });
      await commit(v.id, lines);
      expect(await db.positionVersion.count({ where: { versionId: v.id } })).toBe(3);
      expect(await db.unitVersion.count({ where: { versionId: v.id } })).toBe(2);
      // a file that leaves rows out does not remove them; Remove does
      const partial = await plan(v.id, [{ type: 'Position', key: 'P-2', action: 'Remove' }]);
      expect(partial.counts.remove).toBe(1);
      expect(partial.untouched.length).toBe(4);
      expect(await liveState()).toBe(live0);
    });

    it('Excel errors: circle, duplicate key, missing parent, foreign id, the same record twice, fourth level, unknown type, ambiguity', async () => {
      const err = async (lines: Line[], re: RegExp) => { const p = await plan(v.id, lines); expect(reasons(p)).toMatch(re); await expect(commit(v.id, lines)).rejects.toThrow(/errors/); };
      await err([{ type: 'Unit', key: 'C-1', name: 'C1', parent: 'C-2', unitType }, { type: 'Unit', key: 'C-2', name: 'C2', parent: 'C-1', unitType }], /circle/);
      await err([{ type: 'Unit', key: 'D-1', name: 'D1', unitType }, { type: 'Unit', key: 'D-1', name: 'D1 again', unitType }], /Duplicate external key/);
      await err([{ type: 'Unit', key: 'M-1', name: 'M1', parent: 'NOWHERE', unitType }], /Parent unit not found/);
      await err([{ type: 'Unit', key: 'F-1', id: String(otherUnit.id), name: 'Foreign', unitType }], /No existing unit of this company/);
      await err([{ type: 'Unit', key: 'F-2', id: 'OU7001', name: 'Foreign by code', unitType }], /No existing unit of this company/);
      await err([{ type: 'Position', key: 'T-1', id: livePosition.pcode, name: 'Twice', parent: 'U-1' }, { type: 'Position', key: 'T-2', id: livePosition.pcode, name: 'Twice', parent: 'U-1' }], /continued twice/);
      await err([{ type: 'Unit', key: 'L-1', name: 'L1', parent: 'U-2', unitType }, { type: 'Unit', key: 'L-2', name: 'L2', parent: 'L-1', unitType }], /three levels/);
      await err([{ type: 'Unit', key: 'Y-1', name: 'Y1', unitType: 'No such type' }], /type not found/);
      // P-3 already continues the live position: another key with the same Existing ID is ambiguous
      await err([{ type: 'Position', key: 'P-9', id: livePosition.pcode, name: 'Same', parent: 'U-1' }], /already continued in the draft under the key "P-3"/);
      // a same-named live unit is only a hint, never a match
      const hint = await plan(v.id, [{ type: 'Unit', key: 'H-1', name: liveUnit.name, unitType }]);
      expect(hint.counts.create).toBe(1);
      expect(hint.issues.some((i) => i.level === 'warning' && /same name/.test(i.reason))).toBe(true);
      expect(await liveState()).toBe(live0);
    });

    it('a preview older than the draft is refused; the Data import never handles a draft run', async () => {
      const run = await stage(v.id, [{ type: 'Unit', key: 'S-1', name: 'Stale preview', unitType }]);
      const rev = D.draftRevision(await db.structureVersion.findUniqueOrThrow({ where: { id: v.id } }));
      await D.updateDraftInfo(1, v.id, { name: 'Work draft (changed)', note: null }, user);
      await expect(I.commitDraftImport(1, v.id, run, rev, user)).rejects.toThrow(/changed after the preview/);
      await expect(I.commitDraftImport(2, v.id, run, rev, user)).rejects.toThrow(/not found/);
    });

    it('audit: draft actions are "Structure draft" entries, never unit or position changes', async () => {
      const entries = await db.auditLog.findMany({ where: { entity: 'Structure draft' } });
      expect(new Set(entries.map((e) => e.action))).toEqual(new Set(['DRAFT_CREATE', 'DRAFT_UPDATE', 'DRAFT_DISCARD', 'DRAFT_UNIT_CREATE', 'DRAFT_POSITION_CREATE', 'DRAFT_POSITION_REMOVE', 'DRAFT_UNIT_REMOVE', 'DRAFT_RESTORE', 'DRAFT_IMPORT']));
      expect(await db.auditLog.count({ where: { entity: { in: ['Organisational unit', 'Position'] }, userName: user.name } })).toBe(0);
    });

    it('stale: a live change is listed and applied only by a decision', async () => {
      const row = await db.unitVersion.findFirstOrThrow({ where: { versionId: v.id, orgUnitId: liveUnit.id } });
      await db.orgUnit.update({ where: { id: liveUnit.id }, data: { name: `${liveUnit.name} (live edit)` } });
      const added = await db.orgUnit.create({ data: { companyId: 1, name: 'Added live', type: unitType, level: 1, code: 'OU7777' } });
      const stale = await D.staleItems(1, v.id);
      expect(stale.find((s) => s.id === liveUnit.id)).toMatchObject({ change: 'CHANGED', rowId: row.id });
      expect(stale.find((s) => s.id === added.id)).toMatchObject({ change: 'ADDED', rowId: null });
      expect((await db.unitVersion.findUniqueOrThrow({ where: { id: row.id } })).name).toBe(`${liveUnit.name} (new name)`); // nothing copied
      await D.resolveStale(1, v.id, 'unit', liveUnit.id, 'TAKE_LIVE', user);
      expect((await db.unitVersion.findUniqueOrThrow({ where: { id: row.id } })).name).toBe(`${liveUnit.name} (live edit)`);
      await D.resolveStale(1, v.id, 'unit', added.id, 'IGNORE', user);
      expect(await D.staleItems(1, v.id)).toEqual([]);
      expect(await db.unitVersion.count({ where: { versionId: v.id, orgUnitId: added.id } })).toBe(0);
      await db.orgUnit.update({ where: { id: liveUnit.id }, data: { name: liveUnit.name } });
      await db.orgUnit.delete({ where: { id: added.id } });
    });
  });
});
