// Keeps the core fields of organisational units in step when a unit is created or edited through the
// grading screens (structure page, position form, workbook import). Since B3 the calculation reads the
// type through unitTypeId (src/core/grading-attributes.ts); the type text is still written, and the two
// must agree — that is what these helpers keep.

import { db, type Tx } from '@/server/db';

type Client = Tx | typeof db;

/** English names and order of the unit types of the reference workbook (display only). */
export const TYPE_EN: Record<string, string> = { Rəhbərlik: 'Management', Departament: 'Department', Şöbə: 'Division', Bölmə: 'Section', Sex: 'Workshop', Sahə: 'Site' };
export const TYPE_ORDER: Record<string, number> = { Rəhbərlik: 1, Departament: 2, Şöbə: 3, Bölmə: 4 };

/** The unit type row for a type text, created when a new type text appears. */
export async function unitTypeIdFor(tx: Client, companyId: number, type: string): Promise<number> {
  const found = await tx.organisationalUnitType.findUnique({ where: { companyId_code: { companyId, code: type } } });
  if (found) return found.id;
  const last = (await tx.organisationalUnitType.aggregate({ where: { companyId }, _max: { sortOrder: true } }))._max.sortOrder ?? 0;
  return (await tx.organisationalUnitType.create({ data: { companyId, code: type, nameAz: type || '—', nameEn: TYPE_EN[type] ?? (type || '—'), sortOrder: TYPE_ORDER[type] ?? last + 1 } })).id;
}

/**
 * Code, display name and type reference of a unit just created or renamed. The type row is only
 * looked up: business screens and imports never create one (B4.1, src/core/reference-rules.ts).
 * createType is for the development/test reference data built from the workbook (src/server/positions.ts).
 */
export async function syncUnitCore(tx: Client, unitId: number, opts: { createType?: boolean } = {}) {
  const u = await tx.orgUnit.findUniqueOrThrow({ where: { id: unitId } });
  const found = await tx.organisationalUnitType.findUnique({ where: { companyId_code: { companyId: u.companyId, code: u.type } } });
  await tx.orgUnit.update({ where: { id: unitId }, data: {
    code: u.code ?? `OU${String(u.id).padStart(4, '0')}`,
    nameAz: u.name,
    unitTypeId: found?.id ?? (opts.createType ? await unitTypeIdFor(tx, u.companyId, u.type) : u.unitTypeId),
  } });
}

// ───────────────────────────── job families and categories

/**
 * The JobFamily / JobCategory rows of a position's scored texts (Position.jobFamily and
 * Position.positionCategory), created when a new text appears. Since B4.2 the calculation reads the
 * fixed gradingKey through these references (src/core/grading-attributes.ts); the texts are copies of it.
 * Used only for the development/test reference data and the setup backfill — business screens and
 * imports never create entries (src/core/reference-rules.ts).
 */
export async function syncPositionRefs(tx: Client, positionId: number) {
  const p = await tx.position.findUniqueOrThrow({ where: { id: positionId } });
  const family = p.jobFamily.trim() ? await jobFamilyIdFor(tx, p.companyId, p.jobFamily, p.jobFamilyGroup) : null;
  const category = p.positionCategory.trim() ? await jobCategoryIdFor(tx, p.companyId, p.positionCategory) : null;
  if (family !== p.jobFamilyId || category !== p.jobCategoryId) await tx.position.update({ where: { id: positionId }, data: { jobFamilyId: family, jobCategoryId: category } });
}

export async function jobFamilyIdFor(tx: Client, companyId: number, name: string, group = ''): Promise<number> {
  // the scored text is the key (B4.2); for a new entry it is also the first display name
  const found = await tx.jobFamily.findUnique({ where: { companyId_gradingKey: { companyId, gradingKey: name } } });
  if (found) return found.id;
  const n = (await tx.jobFamily.count({ where: { companyId } })) + 1;
  const row = await tx.jobFamily.create({ data: { companyId, code: `JF${String(n).padStart(4, '0')}`, gradingKey: name, nameAz: name, groupName: group, sortOrder: n } });
  return row.id;
}

export async function jobCategoryIdFor(tx: Client, companyId: number, name: string): Promise<number> {
  const found = await tx.jobCategory.findUnique({ where: { companyId_gradingKey: { companyId, gradingKey: name } } });
  if (found) return found.id;
  const n = (await tx.jobCategory.count({ where: { companyId } })) + 1;
  const row = await tx.jobCategory.create({ data: { companyId, code: `JC${String(n).padStart(4, '0')}`, gradingKey: name, nameAz: name, sortOrder: n } });
  return row.id;
}
