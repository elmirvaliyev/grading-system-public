import { db, type Tx } from './db';
import { syncUnitCore } from '@/core/units';

type Client = Tx | typeof db;

export interface UnitPath {
  unit1Name: string; unit1Type: string;
  unit2Name: string; unit2Type: string;
  unit3Name: string; unit3Type: string;
}

async function findOrCreateUnit(tx: Client, name: string, type: string, level: number, parentId: number | null): Promise<number> {
  const found = await tx.orgUnit.findFirst({ where: { name, type, level, parentId } });
  if (found) return found.id;
  const id = (await tx.orgUnit.create({ data: { name, type, level, parentId } })).id;
  // development/test reference data from the workbook: a new type text gets its type row here only
  await syncUnitCore(tx, id, { createType: true });
  return id;
}

/**
 * Resolves the three structure levels to org-unit ids, creating units as needed.
 * A level may carry a type without a name (the workbook does this); the type is kept because the
 * hierarchy rule reads it.
 */
export async function resolveUnits(tx: Client, p: UnitPath) {
  // names are kept exactly as entered: budget grouping matches on the full name, as Excel does
  const name = (s: string) => s;
  const unit1Id = p.unit1Name || p.unit1Type ? await findOrCreateUnit(tx, name(p.unit1Name), p.unit1Type, 1, null) : null;
  const unit2Id = p.unit2Name || p.unit2Type ? await findOrCreateUnit(tx, name(p.unit2Name), p.unit2Type, 2, unit1Id) : null;
  const unit3Id = p.unit3Name || p.unit3Type ? await findOrCreateUnit(tx, name(p.unit3Name), p.unit3Type, 3, unit2Id ?? unit1Id) : null;
  // the home unit of the position (core master data) is its deepest level
  return { unit1Id, unit2Id, unit3Id, orgUnitId: unit3Id ?? unit2Id ?? unit1Id };
}
