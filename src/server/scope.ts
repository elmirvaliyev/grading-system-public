// Organisational access scope.
//
// A user whose role has the STRUCTURE permission level may only see positions that belong to the
// organisational units granted to them (table UserStructureAccess), optionally with all descendant
// units. The scope is always resolved on the server from the signed-in user; unit ids sent by the
// browser are never trusted. Data functions take a Scope argument, so a caller cannot forget it.

import type { Prisma } from '@prisma/client';
import { db } from './db';

export interface StructureScope {
  /** every unit the user may see: granted units plus descendants where the grant includes children */
  unitIds: Set<number>;
  grants: { unitId: number; name: string; type: string; includeChildren: boolean }[];
}
/** null = unrestricted (Administrator, HR user, Viewer). */
export type Scope = StructureScope | null;

/** Permission level whose holders are restricted to their granted units. */
export const SCOPED_PERMISSION = 'STRUCTURE';

export async function resolveScope(userId: number, permission: string): Promise<Scope> {
  if (permission !== SCOPED_PERMISSION) return null;
  const [grants, units] = await Promise.all([
    db.userStructureAccess.findMany({ where: { userId, active: true }, include: { orgUnit: true } }),
    db.orgUnit.findMany({ select: { id: true, parentId: true } }),
  ]);
  const children = new Map<number, number[]>();
  for (const u of units) if (u.parentId !== null) children.set(u.parentId, [...(children.get(u.parentId) ?? []), u.id]);
  const unitIds = new Set<number>();
  for (const g of grants) {
    unitIds.add(g.orgUnitId);
    if (!g.includeChildren) continue;
    // recursive descent through the unit tree
    const stack = [g.orgUnitId];
    while (stack.length) {
      for (const child of children.get(stack.pop()!) ?? []) {
        if (!unitIds.has(child)) { unitIds.add(child); stack.push(child); }
      }
    }
  }
  // a structure manager without a grant sees nothing
  return { unitIds, grants: grants.map((g) => ({ unitId: g.orgUnitId, name: g.orgUnit.name, type: g.orgUnit.type, includeChildren: g.includeChildren })) };
}

type UnitRefs = { unit1Id: number | null; unit2Id: number | null; unit3Id: number | null };

/** The unit a position sits in: its deepest structure level. */
export const homeUnitId = (p: UnitRefs): number | null => p.unit3Id ?? p.unit2Id ?? p.unit1Id;

export function inScope(scope: Scope, p: UnitRefs): boolean {
  if (!scope) return true;
  const home = homeUnitId(p);
  return home !== null && scope.unitIds.has(home);
}

/** Prisma filter equivalent of inScope(). */
export function positionWhere(scope: Scope): Prisma.PositionWhereInput {
  if (!scope) return {};
  const ids = [...scope.unitIds];
  return {
    OR: [
      { unit3Id: { in: ids } },
      { unit3Id: null, unit2Id: { in: ids } },
      { unit3Id: null, unit2Id: null, unit1Id: { in: ids } },
    ],
  };
}

export const unitInScope = (scope: Scope, unitId: number): boolean => !scope || scope.unitIds.has(unitId);
