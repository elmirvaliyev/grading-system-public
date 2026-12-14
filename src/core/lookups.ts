// Central reference data: lookup types and their values, and organisational unit types.
// Records store the id of a value (Employee.genderId → LookupValue.id), never its text, so a label
// can be renamed or a value deactivated without touching history: inactive values are no longer
// offered, but old records keep showing them.

import type { Prisma } from '@prisma/client';
import { db, type Tx } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import type { Locale } from '@/i18n/core';
import { fold } from '@/engine/expression';

type Client = Tx | typeof db;
export class CoreError extends Error {}

/** Lookup lists the application itself relies on. Their codes never change. */
export const SYSTEM_LOOKUPS = {
  GENDER: 'GENDER',
  EMPLOYEE_STATUS: 'EMPLOYEE_STATUS',
  EMPLOYMENT_TYPE: 'EMPLOYMENT_TYPE',
  TERMINATION_REASON: 'TERMINATION_REASON',
  EDUCATION_LEVEL: 'EDUCATION_LEVEL',
  TRAINING_TYPE: 'TRAINING_TYPE',
  COMPETENCY_CATEGORY: 'COMPETENCY_CATEGORY',
} as const;

const CODE = /^[A-Z][A-Z0-9_]{0,39}$/;
export const normCode = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
export const lookupLabel = (v: { labelAz: string; labelEn: string } | null | undefined, locale: Locale) => (v ? (locale === 'az' ? v.labelAz : v.labelEn) || v.labelAz || v.labelEn : '');

/** Types visible to a company: the shared system lists and the company's own. */
export const typeWhere = (companyId: number): Prisma.LookupTypeWhereInput => ({ OR: [{ companyId: null }, { companyId }] });

export async function lookupType(companyId: number, code: string, tx: Client = db) {
  return tx.lookupType.findFirst({ where: { code, ...typeWhere(companyId) }, orderBy: { companyId: 'desc' } });
}

/** Values to choose from: active ones, plus `keep` (the value a record already has, even if inactive). */
export async function lookupChoices(companyId: number, code: string, keep: (number | null | undefined)[] = []) {
  const type = await lookupType(companyId, code);
  if (!type) return [];
  const ids = keep.filter((x): x is number => typeof x === 'number');
  return db.lookupValue.findMany({ where: { typeId: type.id, OR: [{ active: true }, ...(ids.length ? [{ id: { in: ids } }] : [])] }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
}

/**
 * Finds the value a text refers to (code, Azerbaijani or English label, case-insensitive), for imports.
 * Inactive values are reported, never silently accepted.
 */
export async function resolveLookup(companyId: number, code: string, text: string, tx: Client = db): Promise<{ id: number } | { error: 'unknown' | 'inactive' | 'no-type' }> {
  const type = await lookupType(companyId, code, tx);
  if (!type) return { error: 'no-type' };
  const t = text.trim().toLocaleLowerCase('az');
  const values = await tx.lookupValue.findMany({ where: { typeId: type.id } });
  const hit = values.find((v) => [v.code, v.labelAz, v.labelEn].some((x) => x.trim().toLocaleLowerCase('az') === t));
  if (!hit) return { error: 'unknown' };
  if (!hit.active) return { error: 'inactive' };
  return { id: hit.id };
}

export interface TypeInput { code: string; nameAz: string; nameEn: string; parentTypeId: number | null }
export async function createLookupType(companyId: number, input: TypeInput, user: AuditUser) {
  const code = normCode(input.code);
  if (!CODE.test(code)) throw new CoreError('The code must start with a letter and contain only letters, digits and "_".');
  if (!input.nameAz.trim() || !input.nameEn.trim()) throw new CoreError('Both names are required.');
  if (await lookupType(companyId, code)) throw new CoreError('A list with this code already exists.');
  if (input.parentTypeId && !(await db.lookupType.findFirst({ where: { id: input.parentTypeId, ...typeWhere(companyId) } }))) throw new CoreError('Unknown parent list.');
  const type = await db.lookupType.create({ data: { companyId, code, nameAz: input.nameAz.trim(), nameEn: input.nameEn.trim(), parentTypeId: input.parentTypeId } });
  await audit(user, { action: 'CREATE', entity: 'Lookup list', entityLabel: code, entityId: String(type.id), newValue: `${type.nameAz} / ${type.nameEn}`, companyId });
  return type;
}

export async function updateLookupType(companyId: number, id: number, input: Omit<TypeInput, 'code'> & { active: boolean }, user: AuditUser) {
  const before = await db.lookupType.findFirst({ where: { id, ...typeWhere(companyId) } });
  if (!before) throw new CoreError('Lookup list not found.');
  // a shared system list may be renamed for display, but not switched off
  if (before.isSystem && !input.active) throw new CoreError('A system list cannot be deactivated.');
  const after = { nameAz: input.nameAz.trim(), nameEn: input.nameEn.trim(), active: input.active };
  await db.lookupType.update({ where: { id }, data: after });
  await audit(user, Object.entries(after).filter(([k, v]) => (before as Record<string, unknown>)[k] !== v)
    .map(([k, v]) => ({ action: 'UPDATE', entity: 'Lookup list', entityLabel: before.code, entityId: String(id), field: k, oldValue: (before as Record<string, unknown>)[k], newValue: v, companyId })));
}

export interface ValueInput { code: string; labelAz: string; labelEn: string; sortOrder: number | null; parentValueId: number | null; active: boolean; metadataJson: string | null; descriptionAz?: string | null; descriptionEn?: string | null }

/** Adds or edits a value. The code of an existing value is kept: records and imports may refer to it. */
export async function saveLookupValue(companyId: number, typeId: number, id: number | null, input: ValueInput, user: AuditUser) {
  const type = await db.lookupType.findFirst({ where: { id: typeId, ...typeWhere(companyId) } });
  if (!type) throw new CoreError('Lookup list not found.');
  if (!input.labelAz.trim() || !input.labelEn.trim()) throw new CoreError('Both labels are required.');
  if (input.metadataJson) { try { JSON.parse(input.metadataJson); } catch { throw new CoreError('Metadata must be valid JSON.'); } }
  if (input.parentValueId) {
    const parent = await db.lookupValue.findUnique({ where: { id: input.parentValueId } });
    if (!parent || !type.parentTypeId || parent.typeId !== type.parentTypeId) throw new CoreError('The parent value must belong to the parent list.');
  }
  if (id) {
    const before = await db.lookupValue.findFirst({ where: { id, typeId } });
    if (!before) throw new CoreError('Value not found.');
    if (before.isSystem && !input.active) throw new CoreError('The application relies on this value; it cannot be deactivated.');
    const after = { labelAz: input.labelAz.trim(), labelEn: input.labelEn.trim(), descriptionAz: input.descriptionAz?.trim() || null, descriptionEn: input.descriptionEn?.trim() || null, sortOrder: input.sortOrder ?? before.sortOrder, parentValueId: input.parentValueId, active: input.active, metadataJson: input.metadataJson };
    await db.lookupValue.update({ where: { id }, data: after });
    await audit(user, Object.entries(after).filter(([k, v]) => (before as Record<string, unknown>)[k] !== v)
      .map(([k, v]) => ({ action: 'UPDATE', entity: 'Lookup value', entityLabel: `${type.code}.${before.code}`, entityId: String(id), field: k, oldValue: (before as Record<string, unknown>)[k], newValue: v, companyId })));
    return before;
  }
  const code = normCode(input.code);
  if (!CODE.test(code)) throw new CoreError('The code must start with a letter and contain only letters, digits and "_".');
  if (await db.lookupValue.findUnique({ where: { typeId_code: { typeId, code } } })) throw new CoreError('A value with this code already exists in the list.');
  const last = (await db.lookupValue.aggregate({ where: { typeId }, _max: { sortOrder: true } }))._max.sortOrder ?? 0;
  const value = await db.lookupValue.create({ data: { typeId, code, labelAz: input.labelAz.trim(), labelEn: input.labelEn.trim(), descriptionAz: input.descriptionAz?.trim() || null, descriptionEn: input.descriptionEn?.trim() || null, sortOrder: input.sortOrder ?? last + 1, parentValueId: input.parentValueId, active: input.active, metadataJson: input.metadataJson } });
  await audit(user, { action: 'CREATE', entity: 'Lookup value', entityLabel: `${type.code}.${code}`, entityId: String(value.id), newValue: `${value.labelAz} / ${value.labelEn}`, companyId });
  return value;
}

// ───────────────────────────── organisational unit types

export interface UnitTypeInput { code: string; nameAz: string; nameEn: string; sortOrder: number | null; active: boolean; descriptionAz?: string | null; descriptionEn?: string | null }

/**
 * The code of a unit type is the text the grading hierarchy rule reads, so it is fixed once created;
 * only the display names, the order and the active flag can change.
 */
export async function saveUnitType(companyId: number, id: number | null, input: UnitTypeInput, user: AuditUser) {
  if (!input.nameAz.trim() || !input.nameEn.trim()) throw new CoreError('Both names are required.');
  if (id) {
    const before = await db.organisationalUnitType.findFirst({ where: { id, companyId } });
    if (!before) throw new CoreError('Unit type not found.');
    const after = { nameAz: input.nameAz.trim(), nameEn: input.nameEn.trim(), descriptionAz: input.descriptionAz?.trim() || null, descriptionEn: input.descriptionEn?.trim() || null, sortOrder: input.sortOrder ?? before.sortOrder, active: input.active };
    await db.organisationalUnitType.update({ where: { id }, data: after });
    await audit(user, Object.entries(after).filter(([k, v]) => (before as Record<string, unknown>)[k] !== v)
      .map(([k, v]) => ({ action: 'UPDATE', entity: 'Unit type', entityLabel: before.code, entityId: String(id), field: k, oldValue: (before as Record<string, unknown>)[k], newValue: v, companyId })));
    return;
  }
  const code = input.code.trim();
  if (!code) throw new CoreError('The code is required.');
  // the code is matched by the grading model as the engine compares (fold), not only exactly (B4.2)
  if ((await db.organisationalUnitType.findMany({ where: { companyId }, select: { code: true } })).some((x) => fold(x.code) === fold(code))) throw new CoreError('A unit type with this code already exists.');
  const last = (await db.organisationalUnitType.aggregate({ where: { companyId }, _max: { sortOrder: true } }))._max.sortOrder ?? 0;
  const row = await db.organisationalUnitType.create({ data: { companyId, code, nameAz: input.nameAz.trim(), nameEn: input.nameEn.trim(), descriptionAz: input.descriptionAz?.trim() || null, descriptionEn: input.descriptionEn?.trim() || null, sortOrder: input.sortOrder ?? last + 1, active: input.active } });
  await audit(user, { action: 'CREATE', entity: 'Unit type', entityLabel: code, entityId: String(row.id), newValue: `${row.nameAz} / ${row.nameEn}`, companyId });
}

// ───────────────────────────── job families and job categories
//
// B4.2: gradingKey is the fixed key the grading model matches (Position.jobFamily / positionCategory
// are copies of it). It is set once when an entry is created and never changed by an edit or an
// import. nameAz / nameEn are display names: renaming them changes no attribute and no result, so
// nothing is recalculated. Two rules keep every text unambiguous:
//   · keys are unique per company under the ENGINE's comparison (fold = toUpperCase), checked here
//     inside the writing transaction under an advisory lock — PostgreSQL's upper() folds only ASCII
//     letters on this server, so a database index alone cannot express it (the exact key is unique there);
//   · no name or key of an entry may equal (case-insensitively, AZ and EN rules) a code, key or name of
//     another entry of the list, so an import text always points to one entry (src/core/reference-rules.ts).

type JobKind = 'family' | 'category';
const jobRepo = (tx: Client, kind: JobKind) => (kind === 'family' ? tx.jobFamily : tx.jobCategory) as typeof db.jobFamily;
const jobEntity = (kind: JobKind) => (kind === 'family' ? 'Job family' : 'Job category');

/** Serialises key and name checks of one list of one company until the end of the transaction. */
export async function lockJobRefs(tx: Tx, kind: JobKind, companyId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`job-ref:${kind}:${companyId}`}))`;
}

/** The problem with a name set or a key for an entry (exceptId = the entry itself), or null. */
export async function jobRefProblem(tx: Client, kind: JobKind, companyId: number, p: { names: string[]; key?: string }, exceptId: number | null): Promise<string | null> {
  const rows = await jobRepo(tx, kind).findMany({ where: { companyId, ...(exceptId ? { NOT: { id: exceptId } } : {}) }, select: { code: true, gradingKey: true, nameAz: true, nameEn: true } });
  if (p.key !== undefined && rows.some((r) => fold(r.gradingKey) === fold(p.key!))) return 'Another entry already has this grading key (the grading model does not tell upper and lower case apart).';
  // the same comparison as the import (src/core/reference-rules.ts): Azerbaijani and English case rules
  const folds = (x: string) => { const t = x.trim(); return t ? [t.toLocaleLowerCase('az'), t.toLowerCase()] : []; };
  const wanted = new Set([...p.names, p.key ?? ''].flatMap(folds));
  if (rows.some((r) => [r.code, r.gradingKey, r.nameAz, r.nameEn ?? ''].some((x) => folds(x).some((f) => wanted.has(f))))) return 'Another entry already uses this name or code.';
  return null;
}

/**
 * Display names and the active flag (B4.2). The grading key is not part of the input: it cannot be
 * changed here. A rename recalculates nothing (the calculation reads the key), and is audited.
 */
export async function saveJobRef(companyId: number, kind: JobKind, id: number, input: { nameAz: string; nameEn: string | null; active: boolean; descriptionAz?: string | null; descriptionEn?: string | null }, user: AuditUser) {
  const after = { nameAz: input.nameAz.trim(), nameEn: input.nameEn?.trim() || null, descriptionAz: input.descriptionAz?.trim() || null, descriptionEn: input.descriptionEn?.trim() || null, active: input.active };
  if (!after.nameAz) throw new CoreError('The Azerbaijani name is required.');
  const before = await db.$transaction(async (tx) => {
    await lockJobRefs(tx, kind, companyId);
    const was = await jobRepo(tx, kind).findFirst({ where: { id, companyId } });
    if (!was) throw new CoreError('Record not found.');
    const renamed = [after.nameAz !== was.nameAz ? after.nameAz : '', after.nameEn && after.nameEn !== was.nameEn ? after.nameEn : ''].filter(Boolean);
    const problem = renamed.length ? await jobRefProblem(tx, kind, companyId, { names: renamed }, id) : null;
    if (problem) throw new CoreError(problem);
    await jobRepo(tx, kind).update({ where: { id }, data: after });
    return was;
  });
  await audit(user, Object.entries(after).filter(([k, v]) => (before as Record<string, unknown>)[k] !== v)
    .map(([k, v]) => ({ action: k === 'active' ? (v ? 'ACTIVATE' : 'DEACTIVATE') : 'UPDATE', entity: jobEntity(kind), entityLabel: before.code, entityId: String(id), moduleCode: 'core', field: k, oldValue: (before as Record<string, unknown>)[k], newValue: v, companyId })));
}

/**
 * Adds a job family or job category (B4.1/B4.2: the only place besides their own import type where
 * one is created). The grading key is given explicitly or defaults to the Azerbaijani name, and is
 * fixed from then on. A new key scores only once a model version has an option for it — no rule is
 * added to any model here. The code is assigned (JF…/JC…).
 */
export async function createJobRef(companyId: number, kind: JobKind, input: { nameAz: string; nameEn: string | null; gradingKey?: string; groupName?: string; descriptionAz?: string | null; descriptionEn?: string | null }, user: AuditUser) {
  const nameAz = input.nameAz.trim(), nameEn = input.nameEn?.trim() || null;
  const gradingKey = input.gradingKey?.trim() || nameAz;
  if (!nameAz) throw new CoreError('The Azerbaijani name is required.');
  const prefix = kind === 'family' ? 'JF' : 'JC';
  const row = await db.$transaction(async (tx) => {
    await lockJobRefs(tx, kind, companyId);
    const problem = await jobRefProblem(tx, kind, companyId, { names: [nameAz, nameEn ?? ''], key: gradingKey }, null);
    if (problem) throw new CoreError(problem);
    // next number after the highest code of the list (under the lock; the unique (companyId, code) backs it)
    const codes = await jobRepo(tx, kind).findMany({ where: { companyId, code: { startsWith: prefix } }, select: { code: true } });
    const next = Math.max(0, ...codes.map((c) => Number(c.code.slice(prefix.length)) || 0)) + 1;
    // a new entry goes to the end of the list (B4.1)
    const last = (await jobRepo(tx, kind).aggregate({ where: { companyId }, _max: { sortOrder: true } }))._max.sortOrder ?? 0;
    return jobRepo(tx, kind).create({ data: { companyId, code: `${prefix}${String(next).padStart(4, '0')}`, gradingKey, nameAz, nameEn, descriptionAz: input.descriptionAz?.trim() || null, descriptionEn: input.descriptionEn?.trim() || null, sortOrder: last + 1, ...(kind === 'family' ? { groupName: input.groupName?.trim() ?? '' } : {}) } });
  });
  await audit(user, { action: 'CREATE', entity: jobEntity(kind), entityLabel: row.code, entityId: String(row.id), moduleCode: 'core', newValue: `${nameEn ? `${nameAz} / ${nameEn}` : nameAz} (grading key: ${gradingKey})`, companyId });
  return row;
}
