// Structure versions — step A, the foundation (docs/11-structure-versions-plan.md, 2026-10-28).
//
// The live structure (OrgUnit / Position) IS the active version: every screen, calculation and import keeps
// reading it. The version tables hold only (a) a DRAFT of a new structure and (b) the FROZEN content of a
// version that was replaced. There is never a second, freely edited copy of the active structure: the database
// accepts rows of an ACTIVE version only inside the transaction that freezes it, and that transaction must
// archive it (migration 20261028100000_structure_versions).
//
// A version row keeps the stable id (orgUnitId / positionId) and its OWN names, codes and links — the parent,
// home unit, grading chain and "reports to" point at rows of the same version. So a frozen version does not
// change when today's units or positions are renamed, moved or recoded.
//
// Elsewhere: drafts (structure-drafts.ts, B), codes (structure-draft-codes.ts, C), transfers (D), the activation (E),
// the archive screens (structure-archive.ts, F).

import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { lockStructure } from './structure-rules';
import { CoreError } from './lookups';
import { curationAt } from './curation';
import { businessDate } from './business-day';

type Client = PrismaClient | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;

export const MIGRATED_VERSION_NAME = 'Versiya 1 — köçürülmüş';
export const FIRST_VERSION_NAME = 'Versiya 1';

export const activeStructureVersion = (companyId: number, client: Client = db) =>
  client.structureVersion.findFirst({ where: { companyId, status: 'ACTIVE' } });

export const listStructureVersions = (companyId: number, client: Client = db) =>
  client.structureVersion.findMany({ where: { companyId }, orderBy: { no: 'desc' }, include: { _count: { select: { units: true, positions: true } } } });

/**
 * A company that had no structure version yet (a new installation: the migration made one for every company
 * that existed then) gets "Versiya 1" — its effective start is unknown, like the migrated one. Running it again
 * changes nothing.
 */
export async function ensureStructureVersion(companyId: number, user: AuditUser, client: Client = db) {
  const existing = await client.structureVersion.findFirst({ where: { companyId }, orderBy: { no: 'asc' } });
  if (existing) return { version: existing, created: false };
  const version = await client.structureVersion.create({
    data: {
      companyId, no: 1, name: FIRST_VERSION_NAME, status: 'ACTIVE', createdBy: user.name, activatedAt: new Date(), activatedBy: user.name,
      note: 'Quraşdırma zamanı yaradılıb. Qüvvəyə minmənin başlanğıc tarixi məlum deyil. Aktiv versiyanın məlumatı canlı struktur və vəzifə cədvəllərindədir.',
    },
  });
  await audit(user, { action: 'CREATE', entity: 'Structure version', entityLabel: version.name, entityId: String(version.id), moduleCode: 'core', companyId }, client);
  return { version, created: true };
}

export interface FreezeCounts { units: number; positions: number; assignments: number }

/**
 * Copies the live structure into the rows of the ACTIVE version (frozenAt is set). Only for the transaction
 * that replaces the version (step E): the database refuses to keep a frozen version active at commit, so the
 * caller archives it in the same transaction. Units and positions that were deleted are not part of it.
 * Besides the rows (step F) it keeps what the archive must never read from today's data: the names of the unit types
 * and coding levels, the curation head and KK of every unit on the version's last day (`lastDay`), and the assignments
 * of the version's days as recorded now — before an activation lets the assignment of an employee who stays follow a
 * moved position. `frozenDetail` says that they were kept.
 */
export async function freezeActiveStructure(tx: Tx, companyId: number, user: AuditUser, opts: { lastDay?: Date } = {}): Promise<FreezeCounts> {
  const [version] = await tx.$queryRaw<{ id: number; frozenAt: Date | null }[]>`SELECT "id", "frozenAt" FROM "StructureVersion" WHERE "companyId" = ${companyId} AND "status" = 'ACTIVE' FOR UPDATE`;
  if (!version) throw new CoreError('There is no active structure version.');
  if (version.frozenAt) throw new CoreError('The active structure version is already frozen.');
  // no unit moves meanwhile; positions are read under a share lock as well
  await lockStructure(tx, companyId, 'UPDATE');
  await tx.$queryRaw`SELECT "id" FROM "Position" WHERE "companyId" = ${companyId} AND "deletedAt" IS NULL ORDER BY "id" FOR SHARE`;
  await tx.$queryRaw`SELECT set_config('nexora.structure_freeze', ${String(version.id)}, true)`;

  // a version activated from a draft holds the rows of its draft: they are brought to the live state by stable id
  // (their lineage links stay); units and positions that ended before this version started are not part of it
  const v = await tx.structureVersion.findUniqueOrThrow({ where: { id: version.id } });
  const { units, positions, unitRow, posRow } = await copyLiveRows(tx, companyId, version.id, undefined, { since: v.effectiveFrom });
  const lastDay = opts.lastDay ?? await businessDate(tx, companyId);

  // the names of the lookups and the curation of the last day, as they are now (the tree now is the version's tree)
  const [types, segments, curation] = await Promise.all([
    tx.organisationalUnitType.findMany({ where: { companyId } }), tx.codeSegment.findMany({ where: { scheme: { companyId } } }), curationAt(tx, companyId, lastDay),
  ]);
  const typeOf = new Map(types.map((x) => [x.id, x])), segmentOf = new Map(segments.map((x) => [x.id, x]));
  for (const u of units) {
    const ty = u.unitTypeId !== null ? typeOf.get(u.unitTypeId) : undefined, sg = u.segmentId !== null ? segmentOf.get(u.segmentId) : undefined, k = curation.get(u.id);
    await tx.unitVersion.update({ where: { id: unitRow.get(u.id)! }, data: {
      typeNameAz: ty?.nameAz ?? null, typeNameEn: ty?.nameEn ?? null, segmentNameAz: sg?.nameAz ?? null, segmentNameEn: sg?.nameEn ?? null,
      frozenKk: k?.code ?? '00', frozenHeadId: k?.headId ?? null,
    } });
  }
  // the assignments of the version's days as they are recorded now: begun by its last day, not ended before it began
  // (an unknown start: every one begun by the last day)
  const assignments = await tx.employeeAssignment.findMany({ where: { companyId, startDate: { lte: lastDay }, ...(v.effectiveFrom ? { OR: [{ endDate: null }, { endDate: { gte: v.effectiveFrom } }] } : {}) }, orderBy: { id: 'asc' } });
  await tx.assignmentVersion.createMany({ data: assignments.map((a) => ({
    companyId, versionId: version.id, assignmentId: a.id, employeeId: a.employeeId, positionId: a.positionId, orgUnitId: a.orgUnitId,
    positionRowId: posRow.get(a.positionId) ?? null, unitRowId: unitRow.get(a.orgUnitId) ?? null,
    startDate: a.startDate, endDate: a.endDate, isPrimary: a.isPrimary, status: a.status,
  })) });

  await tx.structureVersion.update({ where: { id: version.id }, data: { frozenAt: new Date(), frozenDetail: true } });
  await audit(user, { action: 'STRUCTURE_FREEZE', entity: 'Structure version', entityId: String(version.id), entityLabel: `${units.length} units, ${positions.length} positions, ${assignments.length} assignments`, moduleCode: 'core', companyId }, tx);
  return { units: units.length, positions: positions.length, assignments: assignments.length };
}

/**
 * Writes one row per live unit and position (not deleted) of the company into a version, with the links
 * between them as rows of that version (parent, home unit, grading chain, "reports to", unit manager).
 * Used by the freeze (step E) and by a draft made from the active structure (step B); the database
 * decides whether the version may take rows. Returns the live records it copied and the new row ids.
 */
export async function copyLiveRows(tx: Tx, companyId: number, versionId: number, only?: { unitIds?: number[]; positionIds?: number[] }, freeze?: { since: Date | null }) {
  // freezing: not what had ended before the version began (e.g. units abolished by its own activation)
  const ended = freeze?.since ? { OR: [{ validTo: null }, { validTo: { gte: freeze.since } }] } : {};
  const units = await tx.orgUnit.findMany({ where: { companyId, deletedAt: null, ...ended, ...(only ? { id: { in: only.unitIds ?? [] } } : {}) }, orderBy: [{ level: 'asc' }, { id: 'asc' }] });
  const unitRow = new Map<number, number>();
  // rows the version holds already (its draft): updated to the live state, never duplicated
  const heldUnits = freeze ? new Map((await tx.unitVersion.findMany({ where: { versionId, orgUnitId: { not: null } }, select: { id: true, orgUnitId: true } })).map((r) => [r.orgUnitId!, r.id])) : new Map<number, number>();
  const heldPositions = freeze ? new Map((await tx.positionVersion.findMany({ where: { versionId, positionId: { not: null } }, select: { id: true, positionId: true } })).map((r) => [r.positionId!, r.id])) : new Map<number, number>();
  // copying part of the structure into a draft: parents (and home units) already in the version are used
  if (only) for (const r of await tx.unitVersion.findMany({ where: { versionId, orgUnitId: { not: null } }, select: { id: true, orgUnitId: true } })) unitRow.set(r.orgUnitId!, r.id);
  // parents first: a parent always has a lower level (database rule), so level order is a valid order
  for (const u of units) {
    if (u.parentId !== null && !unitRow.has(u.parentId)) throw new CoreError(`Unit ${u.code ?? u.id} hangs under a unit that is not part of the structure.`);
    const values = {
      parentRowId: u.parentId === null ? null : unitRow.get(u.parentId)!, managerRowId: null,
      name: u.name, nameAz: u.nameAz, nameEn: u.nameEn, unitTypeId: u.unitTypeId, type: u.type, level: u.level,
      segmentId: u.segmentId, segmentCode: u.segmentCode, code: u.code, active: u.active,
    };
    const held = heldUnits.get(u.id);
    const row = held
      ? await tx.unitVersion.update({ where: { id: held }, data: values })
      : await tx.unitVersion.create({ data: { ...values, companyId, versionId, orgUnitId: u.id, draftKey: `U${u.id}`, matchBasis: 'STABLE_ID' } });
    unitRow.set(u.id, row.id);
  }

  const positions = await tx.position.findMany({ where: { companyId, deletedAt: null, ...ended, ...(only ? { id: { in: only.positionIds ?? [] } } : {}) }, orderBy: { id: 'asc' } });
  const ledger = new Map((await tx.positionCodeLedger.findMany({ where: { companyId, retiredAt: null, positionId: { not: null } } })).map((l) => [`${l.positionId}|${l.code}`, l.id]));
  const row = (id: number | null) => {
    if (id === null) return null;
    const r = unitRow.get(id);
    if (r === undefined) throw new CoreError(`A position refers to unit ${id}, which is not part of the structure.`);
    return r;
  };
  const posRow = new Map<number, number>();
  if (only) for (const r of await tx.positionVersion.findMany({ where: { versionId, positionId: { not: null } }, select: { id: true, positionId: true } })) posRow.set(r.positionId!, r.id);
  for (const p of positions) {
    const ledgerId = ledger.get(`${p.id}|${p.pcode}`) ?? null;
    const values = {
      externalRef: p.externalRef, reportsToRowId: null,
      unitRowId: row(p.orgUnitId), unit1RowId: row(p.unit1Id), unit2RowId: row(p.unit2Id), unit3RowId: row(p.unit3Id),
      pcode: p.pcode, codeState: ledgerId ? 'ISSUED' : 'LEGACY', ledgerId, rowNo: p.rowNo,
      title: p.title, titleEn: p.titleEn, titleDetail: p.titleDetail, categoryL1: p.categoryL1, categoryL2: p.categoryL2,
      positionCategory: p.positionCategory, jobFamilyGroup: p.jobFamilyGroup, jobFamily: p.jobFamily, jobFamilyId: p.jobFamilyId, jobCategoryId: p.jobCategoryId,
      headcount: p.headcount, approvedHeadcount: p.approvedHeadcount, currentBudget: p.currentBudget, marketMin: p.marketMin, marketMax: p.marketMax,
      active: p.active,
    };
    const held = heldPositions.get(p.id);
    const r = held
      ? await tx.positionVersion.update({ where: { id: held }, data: values })
      : await tx.positionVersion.create({ data: { ...values, companyId, versionId, positionId: p.id, draftKey: `P${p.id}`, matchBasis: 'STABLE_ID' } });
    posRow.set(p.id, r.id);
  }
  // the links between rows, once every row exists ("reports to" and unit managers may point anywhere)
  for (const p of positions) {
    if (p.reportsToId !== null && posRow.has(p.reportsToId)) await tx.positionVersion.update({ where: { id: posRow.get(p.id)! }, data: { reportsToRowId: posRow.get(p.reportsToId)! } });
  }
  for (const u of units) {
    if (u.managerPositionId !== null && posRow.has(u.managerPositionId)) await tx.unitVersion.update({ where: { id: unitRow.get(u.id)! }, data: { managerRowId: posRow.get(u.managerPositionId)! } });
  }
  return { units, positions, unitRow, posRow };
}
