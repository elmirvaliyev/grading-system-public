// Structure drafts — step B (docs/11-structure-versions-plan.md, 2026-10-28): a new structure with its positions
// is prepared in a DRAFT version, by hand or from Excel (src/core/structure-draft-import.ts).
//
// A draft only writes version rows (UnitVersion / PositionVersion / StructureLineage) and its own header. It
// never touches OrgUnit, Position, assignments, curation, PCODE counters or the code ledger, and never makes a
// placeholder record in those live tables: a unit or position new in the draft has no stable id until the
// version is activated (step E, not available yet).
//
// Identity of a row (never decided by a name):
//   continuing — it carries the stable id of a live unit/position (copied from the active structure, given in
//                the import's "Existing ID" column, the live external key of a position, or chosen by the
//                administrator); one live record is continued by one row only (database unique key);
//   new        — no stable id yet;
//   not continued — a live record without a row; removing a continuing row records an ABOLISH link.
// Merging and splitting are NOT supported yet: the same live record can never be continued twice, and no 1:1
// pairing is invented (an open decision, docs/11 §2.2).
//
// Stale drafts: the header keeps a fingerprint of every live unit and position at the base (baseStamp). What
// changed in the live structure since then is listed; nothing is copied into the draft by itself. The
// administrator takes today's values or keeps the draft's, record by record.

import { createHash } from 'node:crypto';
import type { OrgUnit, Position, Prisma } from '@prisma/client';
import { db } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { CoreError } from './lookups';
import { lockStructure } from './structure-rules';
import { activeStructureVersion, copyLiveRows } from './structure-versions';
import { checkRefChoice, loadRef, refKey } from './reference-rules';

type Tx = Prisma.TransactionClient;

/** The active structure is limited to three levels (the grading inputs unit1..3); a draft follows the same limit. */
export const MAX_LEVEL = 3;
export const DEPTH_ERROR = 'The structure has at most three levels today (Structure 1–3 of the grading); a fourth level is not available yet.';
const ENTITY = 'Structure draft';

// ── the base fingerprint ───────────────────────────────────────────────────────────────────────────────
const h = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 16);
export const unitPrint = (u: OrgUnit) => h([u.name, u.nameEn, u.parentId, u.level, u.type, u.unitTypeId, u.segmentId, u.segmentCode, u.code, u.active, u.managerPositionId]);
export const positionPrint = (p: Position) => h([p.pcode, p.title, p.titleEn, p.titleDetail, p.orgUnitId, p.unit1Id, p.unit2Id, p.unit3Id, p.headcount, p.approvedHeadcount,
  p.jobFamilyId, p.jobCategoryId, p.positionCategory, p.jobFamily, p.reportsToId, p.externalRef, p.active]);
export interface BaseStamp { at: string; units: Record<string, string>; positions: Record<string, string> }
const liveRecords = async (tx: Tx | typeof db, companyId: number) => ({
  units: await tx.orgUnit.findMany({ where: { companyId, deletedAt: null }, orderBy: { id: 'asc' } }),
  positions: await tx.position.findMany({ where: { companyId, deletedAt: null }, orderBy: { id: 'asc' } }),
});
const stampOf = (live: Awaited<ReturnType<typeof liveRecords>>): BaseStamp => ({
  at: new Date().toISOString(),
  units: Object.fromEntries(live.units.map((u) => [u.id, unitPrint(u)])),
  positions: Object.fromEntries(live.positions.map((p) => [p.id, positionPrint(p)])),
});
export const readStamp = (s: string | null): BaseStamp => (s ? JSON.parse(s) : { at: '', units: {}, positions: {} });

// ── locking and the draft's own revision ──────────────────────────────────────────────────────────────
/** The draft of the company, locked for this transaction; anything else (active, archived …) is refused. */
export async function lockDraft(tx: Tx, companyId: number, versionId: number) {
  const [v] = await tx.$queryRaw<{ id: number; status: string; companyId: number }[]>`SELECT "id", "status", "companyId" FROM "StructureVersion" WHERE "id" = ${versionId} FOR UPDATE`;
  if (!v || v.companyId !== companyId) throw new CoreError('Structure version not found.');
  if (v.status !== 'DRAFT') throw new CoreError('Only a draft structure version can be changed; the active and archived versions are read only.');
  return tx.structureVersion.findUniqueOrThrow({ where: { id: versionId } });
}
/** Every change of a draft moves its updatedAt (the database trigger sets it): an import preview made before is refused. */
const touch = (tx: Tx, versionId: number) => tx.structureVersion.update({ where: { id: versionId }, data: { updatedAt: new Date() } });
export const draftRevision = (v: { updatedAt: Date }) => v.updatedAt.toISOString();

const log = (user: AuditUser, tx: Tx, companyId: number, versionId: number, action: string, label: string, extra: Record<string, unknown> = {}) =>
  audit(user, { action, entity: ENTITY, entityId: String(versionId), entityLabel: label, moduleCode: 'core', companyId, newValueJson: extra }, tx);

// ── draft codes (step C): a retired code is never issued again ─────────────────────────────────────────
/** Retires a draft code with its reason. A live code is never touched here. */
export async function retireDraftCode(tx: Tx, ledgerId: number | null, reason: 'REISSUED' | 'REMOVED' | 'DISCARDED') {
  if (ledgerId === null) return;
  await tx.positionCodeLedger.updateMany({ where: { id: ledgerId, source: 'DRAFT', retiredAt: null }, data: { retiredAt: new Date(), retireReason: reason } });
}
/** All draft codes of a version are retired (the draft is discarded). */
export async function retireDraftCodes(tx: Tx, versionId: number) {
  return (await tx.positionCodeLedger.updateMany({ where: { structureVersionId: versionId, source: 'DRAFT', retiredAt: null }, data: { retiredAt: new Date(), retireReason: 'DISCARDED' } })).count;
}

// ── drafts ─────────────────────────────────────────────────────────────────────────────────────────────
export interface DraftInfo { name: string; note: string | null; effectiveFrom?: Date | null }

/** A new draft: empty, or a copy of the active structure (every live unit and position as a continuing row). */
export async function createDraft(companyId: number, input: DraftInfo & { from: 'EMPTY' | 'ACTIVE' }, user: AuditUser) {
  if (!input.name.trim()) throw new CoreError('The name of the draft is required.');
  return db.$transaction(async (tx) => {
    // one at a time per company (the database allows one open draft; this gives the clear message)
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(${companyId}::int, 4711)::text`;
    if (await tx.structureVersion.findFirst({ where: { companyId, status: 'DRAFT' } })) throw new CoreError('There is already an open draft. Continue it, or discard it first.');
    const active = await activeStructureVersion(companyId, tx);
    if (!active) throw new CoreError('There is no active structure version.');
    await lockStructure(tx, companyId, 'SHARE');
    const live = await liveRecords(tx, companyId);
    const no = ((await tx.structureVersion.aggregate({ where: { companyId }, _max: { no: true } }))._max.no ?? 0) + 1;
    const v = await tx.structureVersion.create({
      data: { companyId, no, name: input.name.trim(), note: input.note?.trim() || null, status: 'DRAFT', baseVersionId: active.id, baseStamp: JSON.stringify(stampOf(live)), createdBy: user.name },
    });
    if (input.from === 'ACTIVE') await copyLiveRows(tx, companyId, v.id, undefined, { since: active.effectiveFrom });
    await log(user, tx, companyId, v.id, 'DRAFT_CREATE', v.name, { from: input.from, units: input.from === 'ACTIVE' ? live.units.length : 0, positions: input.from === 'ACTIVE' ? live.positions.length : 0 });
    return v;
  }, { timeout: 120000 });
}

export async function updateDraftInfo(companyId: number, versionId: number, input: DraftInfo, user: AuditUser) {
  if (!input.name.trim()) throw new CoreError('The name of the draft is required.');
  await db.$transaction(async (tx) => {
    const v = await lockDraft(tx, companyId, versionId);
    // the effective date decides the curation head (KK) of the codes: the codes tab shows what it changes
    const date = input.effectiveFrom === undefined ? v.effectiveFrom : input.effectiveFrom;
    await tx.structureVersion.update({ where: { id: v.id }, data: { name: input.name.trim(), note: input.note?.trim() || null, effectiveFrom: date } });
    await log(user, tx, companyId, v.id, 'DRAFT_UPDATE', input.name.trim(), { before: { name: v.name, note: v.note, effectiveFrom: v.effectiveFrom }, effectiveFrom: date });
  });
}

/** Discarding keeps the draft and its rows (read only) — nothing of it is applied. */
export async function discardDraft(companyId: number, versionId: number, reason: string, user: AuditUser) {
  if (!reason.trim()) throw new CoreError('Give the reason.');
  await db.$transaction(async (tx) => {
    const v = await lockDraft(tx, companyId, versionId);
    const retired = await retireDraftCodes(tx, v.id);
    await tx.structureVersion.update({ where: { id: v.id }, data: { status: 'DISCARDED', discardedAt: new Date(), discardedBy: user.name, discardReason: reason.trim() } });
    await log(user, tx, companyId, v.id, 'DRAFT_DISCARD', v.name, { reason: reason.trim(), retiredCodes: retired });
  });
}

// ── the tree of a draft: levels and grading chains are derived from the rows ─────────────────────────
type URow = { id: number; parentRowId: number | null; level: number; orgUnitId: number | null };
/** Levels from the parents; a cycle or a fourth level is refused. Returns the level per row. */
export function levelsOf(rows: URow[]) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const level = new Map<number, number>();
  const visit = (r: URow, path: Set<number>): number => {
    if (level.has(r.id)) return level.get(r.id)!;
    if (path.has(r.id)) throw new CoreError('The parent would make a circle in the structure.');
    path.add(r.id);
    const parent = r.parentRowId === null ? null : byId.get(r.parentRowId);
    const l = parent ? visit(parent, path) + 1 : 1;
    level.set(r.id, l);
    return l;
  };
  for (const r of rows) visit(r, new Set());
  return level;
}

/** Writes the derived levels and the positions' grading chains (Structure 1–3 = the home unit and its parents). */
export async function normaliseDraft(tx: Tx, versionId: number) {
  const units = await tx.unitVersion.findMany({ where: { versionId }, select: { id: true, parentRowId: true, level: true, orgUnitId: true } });
  const level = levelsOf(units);
  if ([...level.values()].some((l) => l > MAX_LEVEL)) throw new CoreError(DEPTH_ERROR);
  for (const u of units) if (level.get(u.id) !== u.level) await tx.unitVersion.update({ where: { id: u.id }, data: { level: level.get(u.id)! } });
  const parent = new Map(units.map((u) => [u.id, u.parentRowId]));
  const chain = (unitRowId: number | null) => {
    const out: (number | null)[] = [null, null, null];
    for (let id = unitRowId; id !== null; id = parent.get(id) ?? null) out[level.get(id)! - 1] = id;
    return out;
  };
  for (const p of await tx.positionVersion.findMany({ where: { versionId }, select: { id: true, unitRowId: true, unit1RowId: true, unit2RowId: true, unit3RowId: true } })) {
    const [u1, u2, u3] = chain(p.unitRowId);
    if (u1 !== p.unit1RowId || u2 !== p.unit2RowId || u3 !== p.unit3RowId) await tx.positionVersion.update({ where: { id: p.id }, data: { unit1RowId: u1, unit2RowId: u2, unit3RowId: u3 } });
  }
}

/** An external key is one key in the whole draft (units and positions share the keys of the import file). */
async function assertKeyFree(tx: Tx, versionId: number, key: string | null, self: { unit?: number; position?: number }) {
  if (!key) return;
  const u = await tx.unitVersion.findFirst({ where: { versionId, externalRef: key, ...(self.unit ? { id: { not: self.unit } } : {}) } });
  const p = await tx.positionVersion.findFirst({ where: { versionId, externalRef: key, ...(self.position ? { id: { not: self.position } } : {}) } });
  if (u || p) throw new CoreError(`The external key "${key}" is already used in this draft.`);
}

// ── units ──────────────────────────────────────────────────────────────────────────────────────────────
export interface UnitRowInput {
  id: number | null; name: string; nameEn: string | null; unitTypeId: number | null; segmentId: number | null;
  parentRowId: number | null; externalRef: string | null;
  /** the live unit this row continues (chosen by the administrator); only for a row that has none yet */
  orgUnitId: number | null;
  /** curation in the draft (step C): 'INHERIT' (its parent's, or a live assignment on the effective date), 'NONE', or a head id */
  curation?: 'INHERIT' | 'NONE' | number;
}

export async function saveUnitRow(companyId: number, versionId: number, input: UnitRowInput, user: AuditUser) {
  if (!input.name.trim()) throw new CoreError('The name is required.');
  return db.$transaction(async (tx) => {
    await lockDraft(tx, companyId, versionId);
    const before = input.id ? await tx.unitVersion.findFirst({ where: { id: input.id, versionId } }) : null;
    if (input.id && !before) throw new CoreError('Draft unit not found.');
    // the unit type and the coding level are chosen from the company's lists, never created here
    const typeRef = checkRefChoice('unitType', input.unitTypeId, await loadRef(tx, 'unitType', input.unitTypeId), companyId, before?.unitTypeId ?? null);
    if (!typeRef.ok) throw new CoreError(typeRef.reason);
    if (!typeRef.row) throw new CoreError('Choose the organisational unit type.');
    if (input.segmentId !== null) {
      const seg = await tx.codeSegment.findFirst({ where: { id: input.segmentId, scheme: { companyId } } });
      if (!seg || (!seg.active && seg.id !== before?.segmentId)) throw new CoreError('Coding level not found.');
    }
    if (input.parentRowId !== null && !(await tx.unitVersion.findFirst({ where: { id: input.parentRowId, versionId } }))) throw new CoreError('The parent unit is not part of this draft.');
    await assertKeyFree(tx, versionId, input.externalRef, { unit: input.id ?? undefined });
    let curationHeadId = before?.curationHeadId ?? null, noCuration = before?.noCuration ?? false;
    if (input.curation !== undefined) {
      curationHeadId = typeof input.curation === 'number' ? input.curation : null;
      noCuration = input.curation === 'NONE';
      if (curationHeadId !== null && !(await tx.curationHead.findFirst({ where: { id: curationHeadId, companyId, active: true } }))) throw new CoreError('Curation head not found.');
    }
    let orgUnitId = before?.orgUnitId ?? null, matchBasis = before?.matchBasis ?? 'NEW';
    if (input.orgUnitId !== null && input.orgUnitId !== orgUnitId) {
      if (orgUnitId !== null) throw new CoreError('This draft unit already continues an existing unit; that link is not changed here.');
      const live = await tx.orgUnit.findFirst({ where: { id: input.orgUnitId, companyId, deletedAt: null } });
      if (!live) throw new CoreError('Unit not found.');
      const taken = await tx.unitVersion.findFirst({ where: { versionId, orgUnitId: live.id } });
      if (taken) throw new CoreError(`The existing unit ${live.code ?? live.id} is already continued by "${taken.name}" in this draft; one unit is continued once (merging is not supported yet).`);
      orgUnitId = live.id; matchBasis = 'ADMIN';
    }
    const data = {
      name: input.name.trim(), nameAz: input.name.trim(), nameEn: input.nameEn?.trim() || null, unitTypeId: typeRef.row.id, type: refKey('unitType', typeRef.row),
      segmentId: input.segmentId, parentRowId: input.parentRowId, externalRef: input.externalRef?.trim() || null, orgUnitId, matchBasis, curationHeadId, noCuration,
      // a coding level code holds only for the same place and level; moving or re-levelling clears it (given in a later step)
      segmentCode: before && before.parentRowId === input.parentRowId && before.segmentId === input.segmentId ? before.segmentCode : null,
    };
    const row = before
      ? await tx.unitVersion.update({ where: { id: before.id }, data })
      : await tx.unitVersion.create({ data: { ...data, companyId, versionId, draftKey: `N-U-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, level: 1 } });
    if (orgUnitId !== null && before?.orgUnitId !== orgUnitId) await dropAbolish(tx, versionId, { fromUnitId: orgUnitId });
    await normaliseDraft(tx, versionId);
    await touch(tx, versionId);
    await log(user, tx, companyId, versionId, before ? 'DRAFT_UNIT_UPDATE' : 'DRAFT_UNIT_CREATE', row.name, { row: row.id, orgUnitId, before: before ? { name: before.name, parentRowId: before.parentRowId, unitTypeId: before.unitTypeId, segmentId: before.segmentId } : null });
    // with the level derived from the tree
    return tx.unitVersion.findUniqueOrThrow({ where: { id: row.id } });
  });
}

// ── positions ──────────────────────────────────────────────────────────────────────────────────────────
export interface PositionRowInput {
  id: number | null; title: string; titleEn: string | null; titleDetail: string; unitRowId: number | null; headcount: number; approvedHeadcount: number | null;
  jobFamilyId: number | null; jobCategoryId: number | null; reportsToRowId: number | null; externalRef: string | null;
  /** the live position this row continues (chosen by the administrator); only for a row that has none yet */
  positionId: number | null;
}

/** The code of a live position as the draft keeps it: an issued (ledger) code or an old one outside the ledger. */
export async function liveCode(tx: Tx | typeof db, p: Position) {
  const l = await tx.positionCodeLedger.findFirst({ where: { companyId: p.companyId, positionId: p.id, code: p.pcode, retiredAt: null } });
  return { pcode: p.pcode, codeState: l ? 'ISSUED' : 'LEGACY', ledgerId: l?.id ?? null };
}

export async function savePositionRow(companyId: number, versionId: number, input: PositionRowInput, user: AuditUser) {
  if (!input.title.trim()) throw new CoreError('The position title is required.');
  if (!Number.isInteger(input.headcount) || input.headcount < 0) throw new CoreError('The headcount is a whole number, 0 or more.');
  return db.$transaction(async (tx) => {
    await lockDraft(tx, companyId, versionId);
    const before = input.id ? await tx.positionVersion.findFirst({ where: { id: input.id, versionId } }) : null;
    if (input.id && !before) throw new CoreError('Draft position not found.');
    if (input.unitRowId === null || !(await tx.unitVersion.findFirst({ where: { id: input.unitRowId, versionId } }))) throw new CoreError('Choose the unit of the position in this draft.');
    const fam = checkRefChoice('family', input.jobFamilyId, await loadRef(tx, 'family', input.jobFamilyId), companyId, before?.jobFamilyId ?? null);
    if (!fam.ok) throw new CoreError(fam.reason);
    const cat = checkRefChoice('category', input.jobCategoryId, await loadRef(tx, 'category', input.jobCategoryId), companyId, before?.jobCategoryId ?? null);
    if (!cat.ok) throw new CoreError(cat.reason);
    if (input.reportsToRowId !== null) {
      if (input.reportsToRowId === input.id) throw new CoreError('A position does not report to itself.');
      if (!(await tx.positionVersion.findFirst({ where: { id: input.reportsToRowId, versionId } }))) throw new CoreError('The position it reports to is not part of this draft.');
      // no circle in the reporting line
      const up = new Map((await tx.positionVersion.findMany({ where: { versionId }, select: { id: true, reportsToRowId: true } })).map((r) => [r.id, r.reportsToRowId]));
      for (let id: number | null = input.reportsToRowId, n = 0; id !== null && n < 10000; id = up.get(id) ?? null, n++) {
        if (id === input.id) throw new CoreError('The reporting line would make a circle.');
      }
    }
    await assertKeyFree(tx, versionId, input.externalRef, { position: input.id ?? undefined });
    let link: { positionId: number | null; matchBasis: string; pcode: string | null; codeState: string; ledgerId: number | null } =
      before ? { positionId: before.positionId, matchBasis: before.matchBasis, pcode: before.pcode, codeState: before.codeState, ledgerId: before.ledgerId } : { positionId: null, matchBasis: 'NEW', pcode: null, codeState: 'PREVIEW', ledgerId: null };
    if (input.positionId !== null && input.positionId !== link.positionId) {
      if (link.positionId !== null) throw new CoreError('This draft position already continues an existing position; that link is not changed here.');
      const live = await tx.position.findFirst({ where: { id: input.positionId, companyId, deletedAt: null } });
      if (!live) throw new CoreError('Position not found.');
      const taken = await tx.positionVersion.findFirst({ where: { versionId, positionId: live.id } });
      if (taken) throw new CoreError(`The existing position ${live.pcode} is already continued by "${taken.title}" in this draft; one position is continued once (merging is not supported yet).`);
      if (before?.ledgerId) await retireDraftCode(tx, before.ledgerId, 'REISSUED');
      link = { positionId: live.id, matchBasis: 'ADMIN', ...(await liveCode(tx, live)) };
    }
    const family = fam.row ? await tx.jobFamily.findUnique({ where: { id: fam.row.id } }) : null;
    const data = {
      title: input.title.trim(), titleEn: input.titleEn?.trim() || null, titleDetail: input.titleDetail.trim(), unitRowId: input.unitRowId,
      headcount: input.headcount, approvedHeadcount: input.approvedHeadcount, reportsToRowId: input.reportsToRowId, externalRef: input.externalRef?.trim() || null,
      jobFamilyId: fam.row?.id ?? null, jobFamily: fam.row ? refKey('family', fam.row) : '', jobFamilyGroup: family?.groupName ?? before?.jobFamilyGroup ?? '',
      jobCategoryId: cat.row?.id ?? null, positionCategory: cat.row ? refKey('category', cat.row) : '', ...link,
    };
    const rowNo = before ? before.rowNo : ((await tx.positionVersion.aggregate({ where: { versionId }, _max: { rowNo: true } }))._max.rowNo ?? 0) + 1;
    const row = before
      ? await tx.positionVersion.update({ where: { id: before.id }, data })
      : await tx.positionVersion.create({ data: { ...data, companyId, versionId, rowNo, draftKey: `N-P-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}` } });
    if (link.positionId !== null && before?.positionId !== link.positionId) await dropAbolish(tx, versionId, { fromPositionId: link.positionId });
    await normaliseDraft(tx, versionId);
    await touch(tx, versionId);
    await log(user, tx, companyId, versionId, before ? 'DRAFT_POSITION_UPDATE' : 'DRAFT_POSITION_CREATE', row.title, { row: row.id, positionId: link.positionId, before: before ? { title: before.title, unitRowId: before.unitRowId, headcount: before.headcount } : null });
    // with the grading chain derived from the tree
    return tx.positionVersion.findUniqueOrThrow({ where: { id: row.id } });
  });
}

// ── removing a row; restoring a live record ──────────────────────────────────────────────────────────
const dropAbolish = (tx: Tx, versionId: number, from: { fromUnitId?: number; fromPositionId?: number }) =>
  tx.structureLineage.deleteMany({ where: { versionId, kind: 'ABOLISH', ...from } });

/** What still points at a draft row (it is not removed while something does). */
async function dependants(tx: Tx, kind: 'unit' | 'position', id: number) {
  if (kind === 'unit') {
    const [children, positions] = await Promise.all([tx.unitVersion.count({ where: { parentRowId: id } }), tx.positionVersion.count({ where: { OR: [{ unitRowId: id }, { unit1RowId: id }, { unit2RowId: id }, { unit3RowId: id }] } })]);
    return children ? 'This draft unit has sub-units. Remove or move them first.' : positions ? 'Positions of the draft belong to this unit. Remove or move them first.' : null;
  }
  const [reports, managed, transfers] = await Promise.all([tx.positionVersion.count({ where: { reportsToRowId: id } }), tx.unitVersion.count({ where: { managerRowId: id } }), tx.positionTransfer.count({ where: { targetRowId: id, status: 'PLANNED' } })]);
  return reports ? 'Other draft positions report to this position. Change them first.' : managed ? 'A draft unit names this position as its manager. Change it first.'
    : transfers ? 'Employee transfers are planned to this position. Cancel or change them first.' : null;
}

/**
 * Takes a row out of the draft. A row that continued a live record records that the record is NOT continued
 * in the new version (ABOLISH, approved by the administrator); a new row simply goes. Nothing live changes.
 */
export async function removeRow(companyId: number, versionId: number, kind: 'unit' | 'position', rowId: number, user: AuditUser, tx0?: Tx) {
  const body = async (tx: Tx) => {
    if (!tx0) await lockDraft(tx, companyId, versionId);
    const row = kind === 'unit' ? await tx.unitVersion.findFirst({ where: { id: rowId, versionId } }) : await tx.positionVersion.findFirst({ where: { id: rowId, versionId } });
    if (!row) throw new CoreError('Draft record not found.');
    const blocked = await dependants(tx, kind, rowId);
    if (blocked) throw new CoreError(blocked);
    await tx.structureLineage.deleteMany({ where: kind === 'unit' ? { toUnitRowId: rowId } : { toPositionRowId: rowId } });
    const stable = kind === 'unit' ? (row as { orgUnitId: number | null }).orgUnitId : (row as { positionId: number | null }).positionId;
    if (kind === 'position') await retireDraftCode(tx, (row as { ledgerId: number | null }).ledgerId, 'REMOVED');
    if (kind === 'unit') await tx.unitVersion.delete({ where: { id: rowId } }); else await tx.positionVersion.delete({ where: { id: rowId } });
    if (stable !== null) {
      await tx.structureLineage.create({ data: { companyId, versionId, entity: kind === 'unit' ? 'UNIT' : 'POSITION', kind: 'ABOLISH', groupKey: `${kind}-${stable}`, ...(kind === 'unit' ? { fromUnitId: stable } : { fromPositionId: stable }), basis: 'ADMIN', approvedBy: user.name, approvedAt: new Date(), createdBy: user.name } });
    }
    await touch(tx, versionId);
    await log(user, tx, companyId, versionId, kind === 'unit' ? 'DRAFT_UNIT_REMOVE' : 'DRAFT_POSITION_REMOVE', 'name' in row ? row.name : (row as { title: string }).title, { row: rowId, continued: stable });
  };
  if (tx0) return body(tx0);
  return db.$transaction(body);
}

/** Puts a live unit or position (not in the draft) back into it as a continuing row, with today's values. */
export async function restoreLive(companyId: number, versionId: number, kind: 'unit' | 'position', id: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    await lockDraft(tx, companyId, versionId);
    const live = kind === 'unit' ? await tx.orgUnit.findFirst({ where: { id, companyId, deletedAt: null } }) : await tx.position.findFirst({ where: { id, companyId, deletedAt: null } });
    if (!live) throw new CoreError(kind === 'unit' ? 'Unit not found.' : 'Position not found.');
    if (kind === 'unit' ? await tx.unitVersion.findFirst({ where: { versionId, orgUnitId: id } }) : await tx.positionVersion.findFirst({ where: { versionId, positionId: id } })) throw new CoreError('It is already part of the draft.');
    await copyLiveRows(tx, companyId, versionId, kind === 'unit' ? { unitIds: [id] } : { positionIds: [id] });
    await dropAbolish(tx, versionId, kind === 'unit' ? { fromUnitId: id } : { fromPositionId: id });
    await acceptLive(tx, versionId, kind, id);
    await normaliseDraft(tx, versionId);
    await touch(tx, versionId);
    await log(user, tx, companyId, versionId, 'DRAFT_RESTORE', kind === 'unit' ? (live as OrgUnit).name : (live as Position).title, { kind, id });
  }).catch((e) => {
    if (e instanceof CoreError && /not part of the structure/.test(e.message)) throw new CoreError(kind === 'unit' ? 'Its parent unit is not part of the draft; restore the parent first.' : 'Its unit is not part of the draft; restore the unit first.');
    throw e;
  });
}

// ── stale drafts ───────────────────────────────────────────────────────────────────────────────────────
export interface StaleItem {
  kind: 'unit' | 'position'; id: number; label: string;
  /** CHANGED: the live record changed since the base; ADDED: new in the live structure; GONE: deleted live */
  change: 'CHANGED' | 'ADDED' | 'GONE';
  rowId: number | null;
  fields: { field: string; live: string; draft: string }[];
}

/** What changed in the live structure since the draft was made (or since the last decision on a record). */
export async function staleItems(companyId: number, versionId: number, tx: Tx | typeof db = db): Promise<StaleItem[]> {
  const v = await tx.structureVersion.findFirst({ where: { id: versionId, companyId } });
  if (!v) throw new CoreError('Structure version not found.');
  const base = readStamp(v.baseStamp);
  const live = await liveRecords(tx, companyId);
  const unitRows = new Map((await tx.unitVersion.findMany({ where: { versionId, orgUnitId: { not: null } }, include: { parent: true } })).map((r) => [r.orgUnitId!, r]));
  const posRows = new Map((await tx.positionVersion.findMany({ where: { versionId, positionId: { not: null } }, include: { unit: true } })).map((r) => [r.positionId!, r]));
  const out: StaleItem[] = [];
  const unitName = new Map(live.units.map((u) => [u.id, u.name]));
  const diff = (pairs: [string, unknown, unknown][]) => pairs.filter(([, a, b]) => String(a ?? '') !== String(b ?? '')).map(([field, a, b]) => ({ field, live: String(a ?? '—'), draft: String(b ?? '—') }));
  for (const u of live.units) {
    const was = base.units[u.id];
    const row = unitRows.get(u.id) ?? null;
    if (was === undefined) out.push({ kind: 'unit', id: u.id, label: `${u.code ?? ''} ${u.name}`.trim(), change: 'ADDED', rowId: row?.id ?? null, fields: [] });
    else if (was !== unitPrint(u)) out.push({ kind: 'unit', id: u.id, label: `${u.code ?? ''} ${u.name}`.trim(), change: 'CHANGED', rowId: row?.id ?? null,
      fields: row ? diff([['Name', u.name, row.name], ['Type', u.type, row.type], ['Parent', u.parentId ? unitName.get(u.parentId) : null, row.parent?.name], ['Coding level code', u.segmentCode, row.segmentCode], ['Active', u.active, row.active]]) : [] });
  }
  for (const p of live.positions) {
    const was = base.positions[p.id];
    const row = posRows.get(p.id) ?? null;
    if (was === undefined) out.push({ kind: 'position', id: p.id, label: `${p.pcode} ${p.title}`, change: 'ADDED', rowId: row?.id ?? null, fields: [] });
    else if (was !== positionPrint(p)) out.push({ kind: 'position', id: p.id, label: `${p.pcode} ${p.title}`, change: 'CHANGED', rowId: row?.id ?? null,
      fields: row ? diff([['Pcode', p.pcode, row.pcode], ['Title', p.title, row.title], ['Unit', p.orgUnitId ? unitName.get(p.orgUnitId) : null, row.unit?.name], ['Headcount', p.headcount, row.headcount], ['Active', p.active, row.active]]) : [] });
  }
  const liveUnit = new Set(live.units.map((u) => u.id)), livePos = new Set(live.positions.map((p) => p.id));
  for (const id of Object.keys(base.units).map(Number)) if (!liveUnit.has(id)) out.push({ kind: 'unit', id, label: unitRows.get(id)?.name ?? `#${id}`, change: 'GONE', rowId: unitRows.get(id)?.id ?? null, fields: [] });
  for (const id of Object.keys(base.positions).map(Number)) if (!livePos.has(id)) out.push({ kind: 'position', id, label: posRows.get(id)?.title ?? `#${id}`, change: 'GONE', rowId: posRows.get(id)?.id ?? null, fields: [] });
  return out;
}

/** The base now holds today's fingerprint of the record (the decision on it is made). */
async function acceptLive(tx: Tx, versionId: number, kind: 'unit' | 'position', id: number) {
  const v = await tx.structureVersion.findUniqueOrThrow({ where: { id: versionId } });
  const base = readStamp(v.baseStamp);
  const live = kind === 'unit' ? await tx.orgUnit.findFirst({ where: { id, deletedAt: null } }) : await tx.position.findFirst({ where: { id, deletedAt: null } });
  const map = kind === 'unit' ? base.units : base.positions;
  if (live) map[id] = kind === 'unit' ? unitPrint(live as OrgUnit) : positionPrint(live as Position); else delete map[id];
  await tx.structureVersion.update({ where: { id: versionId }, data: { baseStamp: JSON.stringify(base) } });
}

export type StaleDecision = 'TAKE_LIVE' | 'KEEP_DRAFT' | 'ADD' | 'IGNORE' | 'REMOVE_ROW' | 'KEEP_AS_NEW';

/**
 * One decision on one changed live record — never applied to the draft by itself:
 *   TAKE_LIVE   copy today's names, type, headcount … into the draft row (its place in the draft tree stays);
 *   KEEP_DRAFT  keep the draft row as it is;
 *   ADD         a record added live since the base joins the draft as a continuing row;
 *   IGNORE      it stays out of the draft;
 *   REMOVE_ROW  a record deleted live leaves the draft; KEEP_AS_NEW keeps the row as a new one.
 */
export async function resolveStale(companyId: number, versionId: number, kind: 'unit' | 'position', id: number, decision: StaleDecision, user: AuditUser) {
  if (decision === 'ADD') return restoreLive(companyId, versionId, kind, id, user);
  await db.$transaction(async (tx) => {
    await lockDraft(tx, companyId, versionId);
    const item = (await staleItems(companyId, versionId, tx)).find((s) => s.kind === kind && s.id === id);
    if (!item) throw new CoreError('Nothing to decide for this record any more.');
    const allowed: Record<StaleItem['change'], StaleDecision[]> = { CHANGED: item.rowId ? ['TAKE_LIVE', 'KEEP_DRAFT'] : ['IGNORE'], ADDED: ['IGNORE'], GONE: item.rowId ? ['REMOVE_ROW', 'KEEP_AS_NEW'] : ['IGNORE'] };
    if (!allowed[item.change].includes(decision)) throw new CoreError('This decision does not fit the change.');
    if (decision === 'TAKE_LIVE') {
      if (kind === 'unit') {
        const u = await tx.orgUnit.findUniqueOrThrow({ where: { id } });
        const row = await tx.unitVersion.findUniqueOrThrow({ where: { id: item.rowId! } });
        await tx.unitVersion.update({ where: { id: row.id }, data: { name: u.name, nameAz: u.nameAz, nameEn: u.nameEn, unitTypeId: u.unitTypeId, type: u.type, segmentId: u.segmentId, active: u.active, segmentCode: row.segmentId === u.segmentId ? u.segmentCode : null } });
      } else {
        const p = await tx.position.findUniqueOrThrow({ where: { id } });
        const row = await tx.positionVersion.findUniqueOrThrow({ where: { id: item.rowId! }, include: { ledger: true } });
        await tx.positionVersion.update({ where: { id: item.rowId! }, data: {
          // a code issued in the draft stays (the codes tab tells whether it still fits)
          ...(row.ledger?.source === 'DRAFT' ? {} : await liveCode(tx, p)), title: p.title, titleEn: p.titleEn, titleDetail: p.titleDetail, headcount: p.headcount, approvedHeadcount: p.approvedHeadcount,
          jobFamilyId: p.jobFamilyId, jobFamily: p.jobFamily, jobFamilyGroup: p.jobFamilyGroup, jobCategoryId: p.jobCategoryId, positionCategory: p.positionCategory,
          categoryL1: p.categoryL1, categoryL2: p.categoryL2, currentBudget: p.currentBudget, marketMin: p.marketMin, marketMax: p.marketMax, active: p.active,
        } });
      }
    } else if (decision === 'REMOVE_ROW') {
      const blocked = await dependants(tx, kind, item.rowId!);
      if (blocked) throw new CoreError(blocked);
      await tx.structureLineage.deleteMany({ where: kind === 'unit' ? { toUnitRowId: item.rowId! } : { toPositionRowId: item.rowId! } });
      if (kind === 'position') await retireDraftCode(tx, (await tx.positionVersion.findUniqueOrThrow({ where: { id: item.rowId! } })).ledgerId, 'REMOVED');
      if (kind === 'unit') await tx.unitVersion.delete({ where: { id: item.rowId! } }); else await tx.positionVersion.delete({ where: { id: item.rowId! } });
    } else if (decision === 'KEEP_AS_NEW') {
      if (kind === 'unit') await tx.unitVersion.update({ where: { id: item.rowId! }, data: { orgUnitId: null, matchBasis: 'NEW', code: null } });
      else {
        const row = await tx.positionVersion.findUniqueOrThrow({ where: { id: item.rowId! }, include: { ledger: true } });
        // a draft code stays with the row; a live code is not the new record's
        await tx.positionVersion.update({ where: { id: row.id }, data: row.ledger?.source === 'DRAFT' ? { positionId: null, matchBasis: 'NEW' } : { positionId: null, matchBasis: 'NEW', pcode: null, codeState: 'PREVIEW', ledgerId: null } });
      }
    }
    await acceptLive(tx, versionId, kind, id);
    await normaliseDraft(tx, versionId);
    await touch(tx, versionId);
    await log(user, tx, companyId, versionId, 'DRAFT_STALE_RESOLVE', item.label, { kind, id, change: item.change, decision });
  });
}

// ── differences and the blocks of a later activation (shown, nothing is activated in this step) ─────
export async function draftOverview(companyId: number, versionId: number) {
  const v = await db.structureVersion.findFirst({ where: { id: versionId, companyId } });
  if (!v) throw new CoreError('Structure version not found.');
  const [units, positions, lineage, live] = await Promise.all([
    db.unitVersion.findMany({ where: { versionId }, include: { segment: true } }),
    db.positionVersion.findMany({ where: { versionId }, select: { id: true, positionId: true, matchBasis: true, unitRowId: true, unit1RowId: true, unit2RowId: true, unit3RowId: true, title: true, pcode: true, codeState: true } }),
    db.structureLineage.findMany({ where: { versionId, kind: 'ABOLISH' } }),
    liveRecords(db, companyId),
  ]);
  const inDraftUnit = new Set(units.map((u) => u.orgUnitId).filter(Boolean)), inDraftPos = new Set(positions.map((p) => p.positionId).filter(Boolean));
  const abolishedUnit = new Set(lineage.map((l) => l.fromUnitId).filter(Boolean)), abolishedPos = new Set(lineage.map((l) => l.fromPositionId).filter(Boolean));
  const notContinuedUnits = live.units.filter((u) => !inDraftUnit.has(u.id));
  const notContinuedPositions = live.positions.filter((p) => !inDraftPos.has(p.id));
  // dependencies of what the new version would not continue (checked separately; no code is needed for them)
  const [assignOnUnits, curationOnUnits, accessOnUnits, assignOnPositions] = await Promise.all([
    db.employeeAssignment.count({ where: { companyId, status: 'ACTIVE', orgUnitId: { in: notContinuedUnits.map((u) => u.id) } } }),
    db.curationAssignment.count({ where: { companyId, validTo: null, orgUnitId: { in: notContinuedUnits.map((u) => u.id) } } }),
    db.userStructureAccess.count({ where: { orgUnitId: { in: notContinuedUnits.map((u) => u.id) } } }),
    db.employeeAssignment.count({ where: { companyId, status: 'ACTIVE', positionId: { in: notContinuedPositions.map((p) => p.id) } } }),
  ]);
  const unitById = new Map(units.map((u) => [u.id, u]));
  // only the paths of positions KEPT in the new version must be fully coded
  const uncodedPath = positions.filter((p) => [p.unit1RowId, p.unit2RowId, p.unit3RowId].some((id) => id !== null && !unitById.get(id)!.segmentId));
  const stale = v.status === 'DRAFT' ? await staleItems(companyId, versionId) : [];
  return {
    counts: {
      unitsContinuing: units.filter((u) => u.orgUnitId !== null).length, unitsNew: units.filter((u) => u.orgUnitId === null).length,
      positionsContinuing: positions.filter((p) => p.positionId !== null).length, positionsNew: positions.filter((p) => p.positionId === null).length,
    },
    notContinuedUnits: notContinuedUnits.map((u) => ({ id: u.id, code: u.code, name: u.name, confirmed: abolishedUnit.has(u.id) })),
    notContinuedPositions: notContinuedPositions.map((p) => ({ id: p.id, pcode: p.pcode, title: p.title, confirmed: abolishedPos.has(p.id) })),
    dependencies: { assignOnUnits, curationOnUnits, accessOnUnits, assignOnPositions },
    blocks: {
      uncodedPath: uncodedPath.length,
      levelWithoutCode: units.filter((u) => u.segmentId && !u.segmentCode).length,
      stale: stale.length,
      newPositionsWithoutCode: positions.filter((p) => p.codeState === 'PREVIEW').length,
    },
    stale,
  };
}
