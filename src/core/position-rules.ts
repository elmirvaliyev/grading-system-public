// The structure rule of a position (roadmap B2) — one rule for the position form and the import.
//
//   • a position sits on existing units only; nothing is created here (units are created on the
//     Organisational Structure page or by the structure import);
//   • unit1 is level 1, unit2 level 2 under unit1, unit3 level 3 under unit2 — or directly under
//     unit1 when there is no unit2 (the workbook structure has such positions);
//   • every unit belongs to the position's company and is not deleted;
//   • an inactive unit cannot be newly assigned, but a position that already sits on it keeps it;
//   • orgUnitId is the deepest unit of the chain.
// Pure: the caller passes the units it loaded, so the same function serves the form (database) and
// the import (rows loaded once for the whole file).

export interface ChainUnit { id: number; companyId: number; parentId: number | null; level: number; active: boolean; deletedAt: Date | null }
export interface UnitChain { unit1Id: number | null; unit2Id: number | null; unit3Id: number | null }
export type ChainField = 'unit1Id' | 'unit2Id' | 'unit3Id';
export type ChainProblem = 'REQUIRED' | 'NOT_FOUND' | 'OTHER_COMPANY' | 'WRONG_LEVEL' | 'WRONG_PARENT' | 'INACTIVE';

/** English reasons; translated for display. Prefixes match the import error codes (engine.ts). */
export const CHAIN_REASONS: Record<ChainProblem, string> = {
  REQUIRED: 'Required field — Structure 1 or the organisational unit code',
  NOT_FOUND: 'Organisational unit not found — import or create the unit first',
  OTHER_COMPANY: 'Organisational unit belongs to another company',
  WRONG_LEVEL: 'The structure levels do not form one chain — the unit is on another level',
  WRONG_PARENT: 'The structure levels do not form one chain — the unit is not below the unit above it',
  INACTIVE: 'Organisational unit is inactive — choose an active unit',
};

export type ChainResult = { ok: true; chain: UnitChain; orgUnitId: number } | { ok: false; field: ChainField; problem: ChainProblem; reason: string };

/**
 * Checks a chain of unit ids. `current` is the chain the position has today (null for a new one):
 * an inactive unit that is already on that level is accepted, a newly chosen inactive unit is not.
 */
export function checkUnitChain(chain: UnitChain, units: Map<number, ChainUnit>, companyId: number, current: UnitChain | null): ChainResult {
  const fail = (field: ChainField, problem: ChainProblem): ChainResult => ({ ok: false, field, problem, reason: CHAIN_REASONS[problem] });
  if (chain.unit1Id === null) return fail('unit1Id', 'REQUIRED');
  const fields: [ChainField, number][] = [['unit1Id', 1], ['unit2Id', 2], ['unit3Id', 3]];
  for (const [field, level] of fields) {
    const id = chain[field];
    if (id === null) continue;
    const u = units.get(id);
    if (!u || u.deletedAt !== null) return fail(field, 'NOT_FOUND');
    if (u.companyId !== companyId) return fail(field, 'OTHER_COMPANY');
    if (u.level !== level) return fail(field, 'WRONG_LEVEL');
    const parent = level === 1 ? null : level === 2 ? chain.unit1Id : chain.unit2Id ?? chain.unit1Id;
    if (u.parentId !== parent) return fail(field, 'WRONG_PARENT');
    if (!u.active && current?.[field] !== id) return fail(field, 'INACTIVE');
  }
  return { ok: true, chain, orgUnitId: (chain.unit3Id ?? chain.unit2Id ?? chain.unit1Id)! };
}

/**
 * Units of a chain, loaded for checkUnitChain (form use). Inside a transaction the rows are locked
 * (FOR SHARE) first, so a parallel move of one of them (src/core/structure-rules.ts) waits for this
 * save, or this save waits for the move and then sees the new structure.
 */
export async function loadChainUnits(tx: { $queryRawUnsafe?: (q: string, ...v: unknown[]) => Promise<unknown>; orgUnit: { findMany: (a: { where: { id: { in: number[] } }; select: Record<keyof ChainUnit, true> }) => Promise<ChainUnit[]> } }, chain: UnitChain): Promise<Map<number, ChainUnit>> {
  const ids = [chain.unit1Id, chain.unit2Id, chain.unit3Id].filter((x): x is number => x !== null);
  if (ids.length && tx.$queryRawUnsafe) await tx.$queryRawUnsafe('SELECT "id" FROM "OrganisationalUnit" WHERE "id" = ANY($1::int[]) ORDER BY "id" FOR SHARE', ids);
  const rows = ids.length ? await tx.orgUnit.findMany({ where: { id: { in: ids } }, select: { id: true, companyId: true, parentId: true, level: true, active: true, deletedAt: true } }) : [];
  return new Map(rows.map((u) => [u.id, u]));
}
