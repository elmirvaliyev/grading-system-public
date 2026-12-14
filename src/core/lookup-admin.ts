// Order and safe deletion of the reference lists (roadmap B4.1, docs/09-lookups-structure-position-codes-plan.md):
// job families, job categories, organisational unit types and the values of the general lookup lists.
//
// An entry is deleted only when NOTHING uses it. "Uses" is more than the foreign keys:
//   · records that point to it (positions, units, employees, assignments, child values) — also deleted
//     or inactive ones, which still carry history;
//   · records that hold its key as text without a reference (data from before the references);
//   · the grading methodology of ANY model version: an option whose label is the entry's key under the
//     engine's comparison (fold), and for unit types a formula that names the type;
//   · stored results whose calculation breakdown shows the key as a value (history);
//   · values the application itself relies on (isSystem).
// Otherwise the reasons are returned and the entry can be deactivated instead.
//
// Concurrency: the check and the DELETE run in one transaction. The foreign keys are RESTRICT, so a
// record that starts to point to the entry in parallel either is seen by the check, or makes the
// DELETE fail (reported as "in use"); the list's advisory lock serialises edits of the same list.

import type { Prisma } from '@prisma/client';
import { db, type Tx } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { fold } from '@/engine/expression';
import { CoreError, lockJobRefs, typeWhere } from './lookups';

export type ListKind = 'family' | 'category' | 'unitType' | 'value';
const ENTITY: Record<ListKind, string> = { family: 'Job family', category: 'Job category', unitType: 'Unit type', value: 'Lookup value' };

/** One reason an entry cannot be deleted (English, translated for display). */
export interface Usage { reason: string; count: number }

async function lockList(tx: Tx, kind: ListKind, companyId: number) {
  if (kind === 'family' || kind === 'category') return lockJobRefs(tx, kind, companyId);
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lookup-list:${kind}:${companyId}`}))`;
}

/** Stored results whose breakdown shows this exact value (a JSON string, as JSON.stringify writes it). */
async function resultsShowing(tx: Tx | typeof db, value: string): Promise<number> {
  const needle = `"value":${JSON.stringify(value)}`;
  return (await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM "AssessmentResult" WHERE position(${needle} in "breakdown") > 0`)[0].n;
}

/** Options of any model version that the engine would match with this key, for these attributes. */
async function modelOptions(tx: Tx | typeof db, key: string, attributes: string[], formulaTypes: boolean): Promise<number> {
  const factors = await tx.factor.findMany({
    where: { OR: [{ attributeKey: { in: attributes } }, ...(formulaTypes ? [{ sourceType: 'FORMULA', formula: { contains: '_type' } }] : [])] },
    select: { options: { select: { label: true } } },
  });
  return factors.reduce((n, f) => n + f.options.filter((o) => fold(o.label) === fold(key)).length, 0);
}

/** What uses an entry (empty = it may be deleted). The entry must belong to the company. */
export async function usageOf(tx: Tx | typeof db, kind: ListKind, companyId: number, id: number): Promise<{ label: string; usages: Usage[] } | null> {
  const u: Usage[] = [];
  const add = (reason: string, count: number) => { if (count > 0) u.push({ reason, count }); };
  if (kind === 'family' || kind === 'category') {
    const row = kind === 'family' ? await tx.jobFamily.findFirst({ where: { id, companyId } }) : await tx.jobCategory.findFirst({ where: { id, companyId } });
    if (!row) return null;
    const ref = kind === 'family' ? { jobFamilyId: id } : { jobCategoryId: id };
    const text = kind === 'family' ? { jobFamily: row.gradingKey, jobFamilyId: null } : { positionCategory: row.gradingKey, jobCategoryId: null };
    add('{n} position(s) refer to it', await tx.position.count({ where: ref }));
    add('{n} position(s) carry its grading key without a reference', await tx.position.count({ where: { companyId, ...text } }));
    add('{n} option(s) of a grading model use its grading key', await modelOptions(tx, row.gradingKey, [kind === 'family' ? 'job_family' : 'position_category'], false));
    add('{n} stored result(s) show it in their calculation', await resultsShowing(tx, row.gradingKey));
    return { label: row.code, usages: u };
  }
  if (kind === 'unitType') {
    const row = await tx.organisationalUnitType.findFirst({ where: { id, companyId } });
    if (!row) return null;
    add('{n} organisational unit(s) refer to it', await tx.orgUnit.count({ where: { unitTypeId: id } }));
    add('{n} organisational unit(s) carry its code without a reference', await tx.orgUnit.count({ where: { companyId, type: row.code, unitTypeId: null } }));
    add('{n} option(s) of a grading model use its code', await modelOptions(tx, row.code, ['unit1_type', 'unit2_type', 'unit3_type'], true));
    const literal = JSON.stringify(row.code);
    add('{n} formula(s) of a grading model name it', (await tx.factor.count({ where: { formula: { contains: literal } } })) + (await tx.formula.count({ where: { expression: { contains: literal } } })));
    add('{n} stored result(s) show it in their calculation', await resultsShowing(tx, row.code));
    return { label: row.code, usages: u };
  }
  const row = await tx.lookupValue.findFirst({ where: { id, type: typeWhere(companyId) }, include: { type: true } });
  if (!row) return null;
  if (row.isSystem) u.push({ reason: 'the application relies on this value', count: 1 });
  add('{n} value(s) of a child list point to it', await tx.lookupValue.count({ where: { parentValueId: id } }));
  add('{n} employee(s) use it', await tx.employee.count({ where: { OR: [{ genderId: id }, { statusId: id }, { terminationReasonId: id }] } }));
  add('{n} assignment(s) use it', await tx.employeeAssignment.count({ where: { employmentTypeId: id } }));
  return { label: `${row.type.code}.${row.code}`, usages: u };
}

/** "3 position(s) refer to it; …" — each part is a translatable template. */
export const usageText = (usages: Usage[]) => usages.map((x) => x.reason.replace('{n}', String(x.count))).join('; ');

/** Deletes an entry nothing uses; otherwise refuses with the reasons (deactivate it instead). */
export async function deleteListItem(companyId: number, kind: ListKind, id: number, user: AuditUser) {
  const label = await db.$transaction(async (tx) => {
    await lockList(tx, kind, companyId);
    const usage = await usageOf(tx, kind, companyId, id);
    if (!usage) throw new CoreError('Record not found.');
    if (usage.usages.length) throw new CoreError(`This entry is in use, so it cannot be deleted — deactivate it instead: ${usageText(usage.usages)}`);
    try {
      if (kind === 'family') await tx.jobFamily.delete({ where: { id } });
      else if (kind === 'category') await tx.jobCategory.delete({ where: { id } });
      else if (kind === 'unitType') await tx.organisationalUnitType.delete({ where: { id } });
      else await tx.lookupValue.delete({ where: { id } });
    } catch (e) {
      // a record started to refer to it in parallel: the RESTRICT foreign key refused the delete
      if ((e as { code?: string }).code === 'P2003') throw new CoreError('This entry has just been taken into use, so it cannot be deleted — deactivate it instead.');
      throw e;
    }
    await audit(user, { action: 'DELETE', entity: ENTITY[kind], entityLabel: usage.label, entityId: String(id), moduleCode: 'core', companyId }, tx);
    return usage.label;
  });
  return label;
}

/** Moves an entry one place up or down; the list is renumbered 1…n (ties by id) and every changed order is audited. */
export async function moveListItem(companyId: number, kind: ListKind, id: number, dir: -1 | 1, user: AuditUser) {
  await db.$transaction(async (tx) => {
    await lockList(tx, kind, companyId);
    const order = [{ sortOrder: 'asc' as const }, { id: 'asc' as const }];
    let list: { id: number; sortOrder: number; label: string }[];
    let write: (rowId: number, sortOrder: number) => Promise<unknown>;
    if (kind === 'value') {
      const v = await tx.lookupValue.findFirst({ where: { id, type: typeWhere(companyId) } });
      if (!v) throw new CoreError('Value not found.');
      list = (await tx.lookupValue.findMany({ where: { typeId: v.typeId }, orderBy: order, select: { id: true, sortOrder: true, code: true } })).map((r) => ({ id: r.id, sortOrder: r.sortOrder, label: r.code }));
      write = (rowId, sortOrder) => tx.lookupValue.update({ where: { id: rowId }, data: { sortOrder } });
    } else {
      const repo = (kind === 'family' ? tx.jobFamily : kind === 'category' ? tx.jobCategory : tx.organisationalUnitType) as unknown as {
        findMany: (a: Prisma.JobFamilyFindManyArgs) => Promise<{ id: number; sortOrder: number; code: string }[]>; update: (a: { where: { id: number }; data: { sortOrder: number } }) => Promise<unknown>;
      };
      list = (await repo.findMany({ where: { companyId }, orderBy: order, select: { id: true, sortOrder: true, code: true } })).map((r) => ({ id: r.id, sortOrder: r.sortOrder, label: r.code }));
      write = (rowId, sortOrder) => repo.update({ where: { id: rowId }, data: { sortOrder } });
    }
    const i = list.findIndex((r) => r.id === id);
    if (i < 0) throw new CoreError('Record not found.');
    const j = i + dir;
    if (j < 0 || j >= list.length) return;
    [list[i], list[j]] = [list[j], list[i]];
    const entries = [];
    for (const [k, r] of list.entries()) {
      if (r.sortOrder === k + 1) continue;
      await write(r.id, k + 1);
      entries.push({ action: 'UPDATE', entity: ENTITY[kind], entityLabel: r.label, entityId: String(r.id), moduleCode: 'core', field: 'sortOrder', oldValue: r.sortOrder, newValue: k + 1, companyId });
    }
    await audit(user, entries, tx);
  });
}
