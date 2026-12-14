// Configurable business entities: metadata-driven records with validation, lookups, safe
// formulas, workflow status and organisational scope. No SQL and no code come from configuration:
// an entity is a list of typed fields, and its records are validated against that list.

import type { Entity, EntityField, EntityRecord, Workflow, WorkflowStatus, WorkflowTransition } from '@prisma/client';
import { db } from '@/server/db';
import { getActiveVersion } from '@/server/model-repo';
import { homeUnitId, positionWhere, type Scope } from '@/server/scope';
import { evaluate, parse, validate, ExpressionError, type Value } from '@/engine/expression';
import type { Locale } from '@/i18n/core';
import { isVisible } from './visible';
import { employeeWhere } from '@/core/employees';
import { lookupChoices, lookupLabel } from '@/core/lookups';
import { installationCompanyId } from '@/server/licensing';

export const FIELD_TYPES = ['text', 'textarea', 'number', 'date', 'select', 'multiselect', 'boolean', 'lookup', 'formula', 'attachment'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
// 'employees' is the core Employee master (src/core); 'lookup:<CODE>' a central reference list
export const LOOKUP_SOURCES = ['positions', 'orgUnits', 'employees', 'users', 'roles', 'grades'] as const;
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const ATTACHMENT_TYPES = /\.(pdf|png|jpe?g|docx?|xlsx?|txt|csv)$/i;

export class EntityError extends Error {}

export type FullEntity = Entity & { fields: EntityField[]; workflow: (Workflow & { statuses: WorkflowStatus[]; transitions: WorkflowTransition[] }) | null; module: { code: string } | null };
export type RecordData = Record<string, string | number | boolean | string[] | null>;
export interface FieldOption { value: string; label: string }

export async function loadEntity(code: string): Promise<FullEntity | null> {
  return db.entity.findUnique({
    where: { code },
    include: { fields: { where: { active: true }, orderBy: { sortOrder: 'asc' } }, workflow: { include: { statuses: { orderBy: { sortOrder: 'asc' } }, transitions: true } }, module: { select: { code: true } } },
  });
}

// ---- safe formulas ------------------------------------------------------------------------------

/** Extra functions for record formulas, on top of IF / AND / OR / NOT / MIN / MAX / SUM / ABS / ROUND. */
const FORMULA_FUNCS: Record<string, (args: Value[]) => Value> = {
  AVG: (args) => (args.length ? args.reduce<number>((s, a) => s + Number(a), 0) / args.length : 0),
  // WEIGHTED(score1, weight1, score2, weight2, …) = Σ score × weight
  WEIGHTED: (args) => { let s = 0; for (let i = 0; i + 1 < args.length; i += 2) s += Number(args[i]) * Number(args[i + 1]); return s; },
  // MAP(value, key1, result1, key2, result2, …, default) — conditional mapping
  MAP: (args) => { for (let i = 1; i + 1 < args.length; i += 2) if (String(args[i]).toUpperCase() === String(args[0]).toUpperCase()) return args[i + 1]; return args.length % 2 === 0 ? args[args.length - 1] : 0; },
};
export const FORMULA_FUNCTION_NAMES = Object.keys(FORMULA_FUNCS);

/** Problems in a field formula; it may only use the entity's own field codes and the functions above. */
export function formulaProblems(expression: string, fieldCodes: string[]): string[] {
  return validate(expression, fieldCodes, FORMULA_FUNCTION_NAMES);
}

function compute(fields: EntityField[], data: RecordData): void {
  const vars: Record<string, Value> = {};
  for (const f of fields) {
    const v = data[f.code];
    vars[f.code] = typeof v === 'number' || typeof v === 'boolean' ? v : Array.isArray(v) ? v.length : v ?? (f.type === 'number' || f.type === 'formula' ? 0 : '');
  }
  for (const f of fields.filter((x) => x.type === 'formula')) {
    try {
      const v = evaluate(parse(f.formula ?? ''), { vars, funcs: FORMULA_FUNCS });
      data[f.code] = typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'boolean' ? v : String(v);
    } catch (e) {
      if (!(e instanceof ExpressionError)) throw e;
      data[f.code] = null;
    }
    const out = data[f.code];
    vars[f.code] = typeof out === 'number' || typeof out === 'boolean' ? out : 0;
  }
}

export { isVisible };

// ---- lookups ------------------------------------------------------------------------------------

/** Options of a lookup field. Positions and organisational units are limited to the caller's scope. */
export async function lookupOptions(source: string, scope: Scope, locale: Locale): Promise<FieldOption[]> {
  if (source === 'positions') {
    return (await db.position.findMany({ where: { active: true, ...positionWhere(scope) }, orderBy: { rowNo: 'asc' } })).map((p) => ({ value: String(p.id), label: `${p.pcode} · ${p.titleDetail || p.title}` }));
  }
  if (source === 'orgUnits') {
    const units = await db.orgUnit.findMany({ where: { active: true, ...(scope ? { id: { in: [...scope.unitIds] } } : {}) }, orderBy: [{ level: 'asc' }, { name: 'asc' }] });
    return units.map((u) => ({ value: String(u.id), label: `${u.name || '—'} (${u.type})` }));
  }
  if (source === 'employees') {
    // the core Employee master, limited to the employees whose current unit is in the caller's scope
    const companyId = (await installationCompanyId()) ?? 1;
    return (await db.employee.findMany({ where: { AND: [employeeWhere(companyId, scope), { active: true }] }, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }] })).map((e) => ({ value: String(e.id), label: `${e.employeeNo} · ${e.fullName}` }));
  }
  if (source.startsWith('lookup:')) {
    const companyId = (await installationCompanyId()) ?? 1;
    return (await lookupChoices(companyId, source.slice(7))).map((v) => ({ value: String(v.id), label: lookupLabel(v, locale) }));
  }
  if (source === 'users') return (await db.user.findMany({ where: { active: true, platformOwner: false }, orderBy: { name: 'asc' } })).map((u) => ({ value: String(u.id), label: u.name }));
  if (source === 'roles') return (await db.role.findMany({ where: { active: true } })).map((r) => ({ value: r.code, label: locale === 'az' ? r.nameAz : r.nameEn }));
  if (source === 'grades') {
    const version = await getActiveVersion();
    const count = Number((await db.parameter.findFirst({ where: { modelVersionId: version?.id ?? 0, code: 'grade_count' } }))?.value ?? 0);
    return Array.from({ length: count + 1 }, (_, g) => ({ value: String(g), label: String(g) }));
  }
  if (source.startsWith('entity:')) {
    const target = await loadEntity(source.slice(7));
    if (!target) return [];
    const records = await listRecords(target, scope);
    return records.map((r) => ({ value: String(r.id), label: recordTitle(target, r.data, locale) }));
  }
  return [];
}

export function recordTitle(entity: FullEntity, data: RecordData, locale: Locale): string {
  const candidates = [entity.titleField, locale === 'az' ? 'name_az' : 'name_en', 'name', entity.fields.find((f) => f.type === 'text')?.code].filter(Boolean) as string[];
  for (const c of candidates) if (data[c] !== undefined && data[c] !== null && data[c] !== '') return String(data[c]);
  return '—';
}

export function fieldOptions(field: EntityField, locale: Locale): FieldOption[] {
  try {
    return (JSON.parse(field.options) as { value: string; labelAz?: string; labelEn?: string }[]).map((o) => ({ value: String(o.value), label: (locale === 'az' ? o.labelAz : o.labelEn) || o.labelEn || o.labelAz || String(o.value) }));
  } catch {
    return [];
  }
}

/** Options of every select / lookup field of an entity, keyed by field code. */
export async function allOptions(entity: FullEntity, scope: Scope, locale: Locale): Promise<Record<string, FieldOption[]>> {
  const out: Record<string, FieldOption[]> = {};
  for (const f of entity.fields) {
    if (f.type === 'select' || f.type === 'multiselect') out[f.code] = fieldOptions(f, locale);
    if (f.type === 'lookup' && f.source) out[f.code] = await lookupOptions(f.source, scope, locale);
  }
  return out;
}

// ---- records ------------------------------------------------------------------------------------

export interface RecordView { id: number; data: RecordData; status: string | null; orgUnitId: number | null; createdBy: string | null; updatedAt: Date; attachments: { id: number; fieldCode: string; name: string }[] }

const view = (r: EntityRecord & { attachments?: { id: number; fieldCode: string; name: string }[] }): RecordView =>
  ({ id: r.id, data: JSON.parse(r.data) as RecordData, status: r.status, orgUnitId: r.orgUnitId, createdBy: r.createdBy, updatedAt: r.updatedAt, attachments: r.attachments ?? [] });

/**
 * A record is visible to a restricted user only when it is tied (through the entity's scope field)
 * to a unit inside their scope. Entities without a scope field are shared catalogues.
 */
export const recordInScope = (entity: Pick<Entity, 'scopeField'>, scope: Scope, r: { orgUnitId: number | null }): boolean =>
  !scope || !entity.scopeField || (r.orgUnitId !== null && scope.unitIds.has(r.orgUnitId));

export async function listRecords(entity: FullEntity, scope: Scope): Promise<RecordView[]> {
  const rows = await db.entityRecord.findMany({ where: { entityId: entity.id }, orderBy: { id: 'asc' }, include: { attachments: { select: { id: true, fieldCode: true, name: true } } } });
  return rows.filter((r) => recordInScope(entity, scope, r)).map(view);
}

export async function getRecord(entity: FullEntity, id: number, scope: Scope): Promise<RecordView | null> {
  const r = await db.entityRecord.findFirst({ where: { id, entityId: entity.id }, include: { attachments: { select: { id: true, fieldCode: true, name: true } } } });
  return r && recordInScope(entity, scope, r) ? view(r) : null;
}

/** The organisational unit a record belongs to, derived from the entity's scope field. */
async function resolveOrgUnit(entity: FullEntity, data: RecordData): Promise<number | null> {
  const field = entity.fields.find((f) => f.code === entity.scopeField);
  const raw = field ? data[field.code] : null;
  if (!field || raw === null || raw === undefined || raw === '' || Array.isArray(raw)) return null;
  const id = Number(raw);
  if (field.source === 'orgUnits') return id;
  if (field.source === 'employees') {
    const a = await db.employeeAssignment.findFirst({ where: { employeeId: id, status: 'ACTIVE' }, orderBy: [{ isPrimary: 'desc' }, { startDate: 'desc' }] });
    return a?.orgUnitId ?? null;
  }
  if (field.source === 'positions') { const p = await db.position.findUnique({ where: { id } }); return p ? homeUnitId(p) : null; }
  if (field.source?.startsWith('entity:')) return (await db.entityRecord.findUnique({ where: { id } }))?.orgUnitId ?? null;
  return null;
}

export type Input = Record<string, string | string[] | undefined>;

/** Turns submitted values into validated record data. Throws EntityError with a message for the form. */
export async function buildData(entity: FullEntity, input: Input, existing: RecordData | null, scope: Scope, locale: Locale): Promise<RecordData> {
  const data: RecordData = { ...(existing ?? {}) };
  const label = (f: EntityField) => (locale === 'az' ? f.labelAz : f.labelEn) || f.code;
  const options = await allOptions(entity, scope, locale);
  // first pass: take the values, so "visible if" can look at the whole record
  for (const f of entity.fields) {
    if (f.type === 'formula' || f.type === 'attachment') continue;
    if (!f.visible || !f.editable) { if (!existing && f.defaultValue) data[f.code] = f.type === 'number' ? Number(f.defaultValue) : f.type === 'boolean' ? f.defaultValue === 'true' : f.defaultValue; continue; }
    const raw = input[f.code];
    const multi = f.type === 'multiselect' || (f.type === 'lookup' && f.multiple);
    if (multi) data[f.code] = (Array.isArray(raw) ? raw : raw ? [raw] : []).filter(Boolean);
    else {
      const s = (Array.isArray(raw) ? raw[0] : raw ?? '').trim();
      if (f.type === 'boolean') data[f.code] = s === 'on' || s === 'true' || s === '1';
      else if (f.type === 'number') {
        if (s === '') data[f.code] = null;
        else { const n = Number(s.replace(',', '.')); if (!Number.isFinite(n)) throw new EntityError(`${label(f)}: "${s}" is not a number.`); data[f.code] = n; }
      } else data[f.code] = s === '' ? null : s;
    }
  }
  for (const f of entity.fields) {
    if (f.type === 'formula' || f.type === 'attachment' || !f.visible || !f.editable) continue;
    if (!isVisible(f, data)) { data[f.code] = Array.isArray(data[f.code]) ? [] : null; continue; }
    const v = data[f.code];
    const empty = v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
    if (f.required && empty && f.type !== 'boolean') throw new EntityError(`${label(f)} is required.`);
    if (empty) continue;
    if (f.type === 'number') {
      if (f.min !== null && f.min !== '' && (v as number) < Number(f.min)) throw new EntityError(`${label(f)} must be at least ${f.min}.`);
      if (f.max !== null && f.max !== '' && (v as number) > Number(f.max)) throw new EntityError(`${label(f)} must be at most ${f.max}.`);
    }
    if ((f.type === 'text' || f.type === 'textarea') && f.maxLength && String(v).length > f.maxLength) throw new EntityError(`${label(f)} must be at most ${f.maxLength} characters.`);
    if (f.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new EntityError(`${label(f)} is not a valid date.`);
    if (f.type === 'select' || f.type === 'multiselect' || f.type === 'lookup') {
      // only values the server itself offers are accepted — this also keeps lookups inside the user's scope
      const allowedValues = new Set((options[f.code] ?? []).map((o) => o.value));
      for (const x of Array.isArray(v) ? v : [String(v)]) if (!allowedValues.has(x)) throw new EntityError(`${label(f)}: "${x}" is not a valid option.`);
    }
  }
  compute(entity.fields, data);
  return data;
}

export async function createRecord(entity: FullEntity, input: Input, scope: Scope, locale: Locale, userName: string): Promise<RecordView> {
  const data = await buildData(entity, input, null, scope, locale);
  const orgUnitId = await resolveOrgUnit(entity, data);
  if (scope && entity.scopeField && (orgUnitId === null || !scope.unitIds.has(orgUnitId))) throw new EntityError('This record would be outside your organisational scope.');
  const initial = entity.workflow?.statuses.find((s) => s.isInitial) ?? entity.workflow?.statuses[0];
  return view(await db.entityRecord.create({ data: { entityId: entity.id, data: JSON.stringify(data), status: initial?.code ?? null, orgUnitId, createdBy: userName } }));
}

export async function updateRecord(entity: FullEntity, id: number, input: Input, scope: Scope, locale: Locale): Promise<{ before: RecordView; after: RecordView }> {
  const before = await getRecord(entity, id, scope);
  if (!before) throw new EntityError('Record not found.');
  if (entity.workflow?.statuses.find((s) => s.code === before.status)?.readOnly) throw new EntityError('This record is read-only in its current status.');
  const data = await buildData(entity, input, before.data, scope, locale);
  const orgUnitId = await resolveOrgUnit(entity, data);
  if (scope && entity.scopeField && (orgUnitId === null || !scope.unitIds.has(orgUnitId))) throw new EntityError('This record would be outside your organisational scope.');
  const after = view(await db.entityRecord.update({ where: { id }, data: { data: JSON.stringify(data), orgUnitId } }));
  return { before, after };
}

export async function deleteRecord(entity: FullEntity, id: number, scope: Scope): Promise<RecordView> {
  const before = await getRecord(entity, id, scope);
  if (!before) throw new EntityError('Record not found.');
  await db.entityRecord.delete({ where: { id } });
  return before;
}

/** Transitions available from a record's status to a user with the given role and permissions. */
export function availableTransitions(entity: FullEntity, status: string | null, roleCode: string, isAdmin: boolean, has: (p: 'EDIT' | 'APPROVE') => boolean): WorkflowTransition[] {
  return (entity.workflow?.transitions ?? []).filter((t) => {
    if (t.fromCode !== status) return false;
    const roles = JSON.parse(t.roles) as string[];
    return (isAdmin || roles.length === 0 || roles.includes(roleCode)) && has(t.permission === 'APPROVE' ? 'APPROVE' : 'EDIT');
  });
}

export async function transitionRecord(entity: FullEntity, id: number, toCode: string, comment: string, scope: Scope, roleCode: string, isAdmin: boolean, has: (p: 'EDIT' | 'APPROVE') => boolean): Promise<{ from: string | null; to: string }> {
  const record = await getRecord(entity, id, scope);
  if (!record) throw new EntityError('Record not found.');
  const t = availableTransitions(entity, record.status, roleCode, isAdmin, has).find((x) => x.toCode === toCode);
  if (!t) throw new EntityError('This status change is not allowed for you.');
  if (t.commentRequired && !comment.trim()) throw new EntityError('A comment is required for this status change.');
  await db.entityRecord.update({ where: { id }, data: { status: toCode } });
  return { from: record.status, to: toCode };
}

export function checkAttachment(name: string, size: number): void {
  if (size > MAX_ATTACHMENT_BYTES) throw new EntityError(`The attachment is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`);
  if (!ATTACHMENT_TYPES.test(name)) throw new EntityError('This file type cannot be attached. Allowed: PDF, PNG, JPG, DOC, DOCX, XLS, XLSX, TXT, CSV.');
}

/** Simple aggregates over the records the caller may see (KPI cards, progress bars, charts). */
export function aggregate(records: RecordView[], agg: string, field?: string): number {
  if (agg === 'count' || !field) return records.length;
  const nums = records.map((r) => Number(r.data[field])).filter((n) => Number.isFinite(n));
  if (!nums.length) return 0;
  const sum = nums.reduce((s, n) => s + n, 0);
  return agg === 'avg' ? sum / nums.length : agg === 'min' ? Math.min(...nums) : agg === 'max' ? Math.max(...nums) : sum;
}
