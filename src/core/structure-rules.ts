// Integrity of the organisational structure when a unit is created, moved or changes level
// (roadmap B3.1). ONE rule for the structure page and the import (src/app/actions/manage.ts,
// src/server/import/engine.ts).
//
// A position stores its structure chain (unit1Id/unit2Id/unit3Id, orgUnitId). Moving a unit (new
// parent) or changing its level would leave the chain of every position in the unit or below it
// stale, change which units employee assignments sit under, and change what users with access
// "including sub-units" may see. Nothing of that is repaired silently: such a change is refused
// with the reason, and the user moves the dependants first. Changes without dependants are allowed.
//
// Concurrency: the check and the write run in one transaction that first locks the company's unit
// rows (lockStructure). A move takes FOR UPDATE; whoever adds a dependant takes FOR SHARE (position
// form: loadChainUnits; position and unit import: commitImport) or the foreign-key lock of PostgreSQL
// (FOR KEY SHARE on the referenced unit: assignments, access grants), which FOR UPDATE also blocks.
// So a dependant added in parallel is either seen by the check or waits until the move is done,
// and then sees the new structure.

import type { Prisma } from '@prisma/client';

type Tx = Prisma.TransactionClient;

export type PlacementProblem =
  | 'LEVEL_RANGE' | 'LEVEL1_NO_PARENT' | 'PARENT_REQUIRED' | 'PARENT_NOT_FOUND' | 'PARENT_OTHER_COMPANY' | 'PARENT_LEVEL'
  | 'UNIT_NOT_FOUND' | 'CIRCULAR' | 'CHILD_LEVEL' | 'HAS_POSITIONS' | 'HAS_ASSIGNMENTS' | 'ACCESS_CHANGES' | 'SEGMENT_ORDER' | 'CODED';

/** English reasons (translated for display); {count} is filled in. */
export const PLACEMENT_REASONS: Record<PlacementProblem, string> = {
  LEVEL_RANGE: 'Level must be 1, 2 or 3.',
  SEGMENT_ORDER: 'The coding level of the unit must be below the coding level of the parent unit.',
  LEVEL1_NO_PARENT: 'A level 1 unit has no parent.',
  PARENT_REQUIRED: 'Choose the parent unit.',
  PARENT_NOT_FOUND: 'The parent unit was not found.',
  PARENT_OTHER_COMPANY: 'The parent unit belongs to another company.',
  PARENT_LEVEL: 'The parent must be a unit of a higher level.',
  UNIT_NOT_FOUND: 'Unit not found.',
  CIRCULAR: 'A unit cannot be placed below itself or below one of its own sub-units.',
  CHILD_LEVEL: 'The unit has sub-units on this level or above it. Change the level of the sub-units first.',
  HAS_POSITIONS: 'The parent unit or level cannot change: {count} position(s) belong to this unit or its sub-units and would keep their old structure. Move these positions to other units first.',
  HAS_ASSIGNMENTS: 'The parent unit or level cannot change: {count} employee assignment(s) refer to this unit or its sub-units.',
  CODED: 'The parent unit or level cannot change: this unit or a unit below it is coded (structure code and automatic PCODEs below it). Moving coded units is not available yet.',
  ACCESS_CHANGES: 'The parent unit cannot change: it would change the structure access of {count} user access grant(s) that include sub-units. Change that access first.',
};

export type PlacementResult =
  | { ok: true; moved: boolean }
  | { ok: false; problem: PlacementProblem; reason: string; count?: number };

/** Locks the unit rows of a company until the end of the transaction (see the header). */
export async function lockStructure(tx: Tx, companyId: number, mode: 'UPDATE' | 'SHARE') {
  if (mode === 'UPDATE') await tx.$queryRaw`SELECT "id" FROM "OrganisationalUnit" WHERE "companyId" = ${companyId} ORDER BY "id" FOR UPDATE`;
  else await tx.$queryRaw`SELECT "id" FROM "OrganisationalUnit" WHERE "companyId" = ${companyId} ORDER BY "id" FOR SHARE`;
}

const fail = (problem: PlacementProblem, count?: number): PlacementResult =>
  ({ ok: false, problem, count, reason: PLACEMENT_REASONS[problem].replace('{count}', String(count ?? '')) });

/**
 * May the unit (unitId; null = a new unit) be placed on `level` below `parentId`? Call it inside the
 * transaction that writes, after lockStructure. Reads only.
 */
export async function checkPlacement(tx: Tx, p: { companyId: number; unitId: number | null; level: number; parentId: number | null }): Promise<PlacementResult> {
  if (![1, 2, 3].includes(p.level)) return fail('LEVEL_RANGE');
  if (p.level === 1 && p.parentId !== null) return fail('LEVEL1_NO_PARENT');
  if (p.level > 1 && p.parentId === null) return fail('PARENT_REQUIRED');

  const units = await tx.orgUnit.findMany({ where: { companyId: p.companyId, deletedAt: null }, select: { id: true, parentId: true, level: true, segmentCode: true, segment: { select: { position: true } } } });
  const byId = new Map(units.map((u) => [u.id, u]));
  if (p.parentId !== null) {
    const parent = byId.get(p.parentId);
    if (!parent) {
      const elsewhere = await tx.orgUnit.findUnique({ where: { id: p.parentId }, select: { companyId: true, deletedAt: true } });
      return fail(elsewhere && elsewhere.deletedAt === null && elsewhere.companyId !== p.companyId ? 'PARENT_OTHER_COMPANY' : 'PARENT_NOT_FOUND');
    }
    if (parent.level >= p.level) return fail('PARENT_LEVEL');
  }
  if (p.unitId === null) return { ok: true, moved: false };

  const before = byId.get(p.unitId);
  if (!before) return fail('UNIT_NOT_FOUND');
  if (before.level === p.level && before.parentId === p.parentId) return { ok: true, moved: false };
  // the unit and everything below it
  const children = new Map<number, number[]>();
  for (const u of units) if (u.parentId !== null) children.set(u.parentId, [...(children.get(u.parentId) ?? []), u.id]);
  const subtree = new Set<number>([p.unitId]);
  for (const stack = [p.unitId]; stack.length;) for (const c of children.get(stack.pop()!) ?? []) if (!subtree.has(c)) { subtree.add(c); stack.push(c); }
  if (p.parentId !== null && subtree.has(p.parentId)) return fail('CIRCULAR');
  if ((children.get(p.unitId) ?? []).some((c) => byId.get(c)!.level <= p.level)) return fail('CHILD_LEVEL');

  const ids = [...subtree];
  const positions = await tx.position.count({ where: { deletedAt: null, OR: [{ unit1Id: { in: ids } }, { unit2Id: { in: ids } }, { unit3Id: { in: ids } }, { orgUnitId: { in: ids } }] } });
  if (positions) return fail('HAS_POSITIONS', positions);
  const assignments = await tx.employeeAssignment.count({ where: { orgUnitId: { in: ids } } });
  if (assignments) return fail('HAS_ASSIGNMENTS', assignments);
  // a coded unit keeps its place (B4.4 apply): its code and the PCODEs below it would change silently
  if (ids.some((id) => byId.get(id)?.segmentCode)) return fail('CODED');
  // the coding levels (B4.4 foundation) follow the tree as well; the database guards the same rule
  const parentSegment = p.parentId !== null ? byId.get(p.parentId)?.segment?.position : undefined;
  if (before.segment && parentSegment !== undefined && parentSegment >= before.segment.position) return fail('SEGMENT_ORDER');

  // access "including sub-units" granted on an old or a new upper unit (but not on both) would change
  const ancestors = (start: number | null) => { const out = new Set<number>(); for (let id = start, guard = 0; id !== null && guard < 10; guard++) { out.add(id); id = byId.get(id)?.parentId ?? null; } return out; };
  const was = ancestors(before.parentId), will = ancestors(p.parentId);
  const changed = [...was].filter((x) => !will.has(x)).concat([...will].filter((x) => !was.has(x)));
  if (changed.length) {
    const grants = await tx.userStructureAccess.count({ where: { active: true, includeChildren: true, orgUnitId: { in: changed } } });
    if (grants) return fail('ACCESS_CHANGES', grants);
  }
  return { ok: true, moved: true };
}
