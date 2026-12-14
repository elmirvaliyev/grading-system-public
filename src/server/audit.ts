// Central audit trail. Every important change goes through audit(): who, what, which record, old and
// new value (readable text AND structured JSON), when (timestamptz, UTC), from which module, IP address
// and browser. The AuditLog table is append-only (database trigger); nothing in the application
// updates or deletes audit rows.
//
// Callers describe the change in their own words (entity + CREATE / UPDATE / …); classify() turns it
// into the agreed action vocabulary — MODEL_ACTIVATE, CALCULATION_RULE_CHANGE, ROLE_CHANGE,
// PERMISSION_CHANGE, STRUCTURE_ACCESS_CHANGE, BRANDING_CHANGE, USER_PROVISION, USER_DEACTIVATE,
// LICENSE_CHANGE, ACTIVATE / DEACTIVATE … — so the rules live in one place.

import { db, type Tx } from './db';

export interface AuditUser { id?: number | null; name: string; companyId?: number | null }
export interface AuditEntry {
  action: string;
  entity: string;
  entityLabel?: string;
  /** technical id of the changed record, where known */
  entityId?: string | null;
  field?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  modelVersionId?: number | null;
  /** the company the entry is about; defaults to the acting user's company */
  companyId?: number | null;
  /** core | grading | import | admin | platform | auth | … (default: derived from the entity) */
  moduleCode?: string | null;
  description?: string | null;
  employeeId?: number | null;
  orgUnitId?: number | null;
  /** structured before / after (record snapshots); stored as jsonb. Default: built from field / values */
  oldValueJson?: unknown;
  newValueJson?: unknown;
}

const str = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (v instanceof Date) return v.toISOString();
  return String(v);
};
const plainJson = (v: unknown): unknown => (v === undefined ? undefined : JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? String(x) : x))));

/** Structured value: explicit JSON, else {field: value}, else a parsed JSON text, else {value}. */
function toJson(explicit: unknown, field: string | null | undefined, value: unknown): object | undefined {
  if (explicit !== undefined && explicit !== null) return plainJson(explicit) as object;
  if (value === undefined || value === null) return undefined;
  if (field) return { [field]: plainJson(value) };
  if (typeof value === 'string' && /^\s*[{[]/.test(value)) { try { return JSON.parse(value) as object; } catch { /* plain text */ } }
  return { value: plainJson(value) };
}

const RULE_ENTITY = /^(Factor|Option|Parameter|Formula|Grade boundary|Salary range|Grade name)\b/;
const LICENSE_FIELDS = new Set(['plan', 'licensedUsers', 'status', 'startDate', 'expiryDate', 'license seat']);
const MODULE_OF: [RegExp, string][] = [
  [/^(Employee|Assignment|Lookup|Unit type|Job family|Job category|Core HR)/, 'core'],
  [/^(Position|Organisational unit|Assessment|Workbook|Model version|Factor|Option|Parameter|Formula|Grade|Salary range|Scenario)/, 'grading'],
  [/^(Excel import)/, 'import'],
  [/^(Company|License)/, 'platform'],
  [/^(User|Role|Permission|Branding|Setting|Page|Menu item|Module|Entity|Field|Workflow|Record|AuditLog)/, 'admin'],
];

/** Maps a described change to the agreed action vocabulary and module. Pure; tested in tests/audit.test.ts. */
export function classify(e: AuditEntry): { action: string; moduleCode: string | null; description: string | null } {
  const ent = e.entity, field = e.field ?? null;
  let action = e.action, description = e.description ?? null;
  const verb = (to: string) => { description ??= `${e.action} ${ent}${field ? ` · ${field}` : ''}`; action = to; };
  const isFalse = (v: unknown) => v === false || /^false\b/.test(String(v ?? ''));
  if (ent === 'Model version') {
    const map: Record<string, string> = { CREATE: 'MODEL_CREATE', CLONE: 'MODEL_CLONE', ACTIVATE: 'MODEL_ACTIVATE', ARCHIVE: 'MODEL_ARCHIVE' };
    if (map[action]) action = map[action];
  } else if (RULE_ENTITY.test(ent) && ['CREATE', 'UPDATE', 'DELETE'].includes(action)) verb('CALCULATION_RULE_CHANGE');
  else if (ent.startsWith('Permission')) verb('PERMISSION_CHANGE');
  else if (ent === 'Branding') verb('BRANDING_CHANGE');
  else if (ent === 'User') {
    if (action === 'CREATE' && field === 'license seat') verb('USER_PROVISION');
    else if (field === 'role') verb('ROLE_CHANGE');
    else if (field === 'Access scope') verb('STRUCTURE_ACCESS_CHANGE');
    else if (field === 'active') verb(isFalse(e.newValue) ? 'USER_DEACTIVATE' : 'ACTIVATE');
  } else if ((ent === 'Company' || ent === 'License') && (action === 'UPDATE' || action === 'CREATE') && (!field || LICENSE_FIELDS.has(field))) verb('LICENSE_CHANGE');
  else if (action === 'UPDATE' && field === 'active') verb(isFalse(e.newValue) ? 'DEACTIVATE' : 'ACTIVATE');
  const moduleCode = e.moduleCode ?? (action === 'LOGIN' || action === 'FAILED_LOGIN' || action === 'LOGOUT' ? 'auth' : MODULE_OF.find(([re]) => re.test(ent))?.[1] ?? null);
  return { action, moduleCode, description };
}

/** IP address and browser of the current request, when there is one (server actions, API routes). */
async function requestContext(): Promise<{ ipAddress: string | null; userAgent: string | null }> {
  try {
    const { headers } = await import('next/headers');
    const h = await headers();
    const ip = h.get('x-forwarded-for')?.split(',')[0]?.trim() || h.get('x-real-ip') || null;
    return { ipAddress: ip, userAgent: h.get('user-agent')?.slice(0, 400) ?? null };
  } catch {
    return { ipAddress: null, userAgent: null }; // scripts, seeds, tests: no request
  }
}

export async function audit(user: AuditUser, entries: AuditEntry | AuditEntry[], tx: Tx | typeof db = db) {
  const list = Array.isArray(entries) ? entries : [entries];
  if (!list.length) return;
  const ids = [...new Set(list.map((e) => e.modelVersionId).filter((x): x is number => typeof x === 'number'))];
  const versions = ids.length ? await tx.modelVersion.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  const names = new Map(versions.map((v) => [v.id, v.name]));
  const ctx = await requestContext();
  await tx.auditLog.createMany({
    data: list.map((e) => {
      const c = classify(e);
      return {
        // entries without a company (system actions) belong to the installation's company (id 1)
        companyId: e.companyId !== undefined ? e.companyId : user.companyId ?? 1,
        userId: user.id ?? null,
        userName: user.name,
        action: c.action,
        entity: e.entity,
        entityLabel: e.entityLabel ?? '',
        entityId: e.entityId ?? (e.entity === 'Employee' && e.employeeId ? String(e.employeeId) : null),
        field: e.field ?? null,
        oldValue: str(e.oldValue),
        newValue: str(e.newValue),
        oldValueJson: toJson(e.oldValueJson, e.field, e.oldValue),
        newValueJson: toJson(e.newValueJson, e.field, e.newValue),
        description: c.description,
        moduleCode: c.moduleCode,
        employeeId: e.employeeId ?? (e.entity === 'Employee' && e.entityId && /^\d+$/.test(e.entityId) ? Number(e.entityId) : null),
        orgUnitId: e.orgUnitId ?? (e.entity === 'Organisational unit' && e.entityId && /^\d+$/.test(e.entityId) ? Number(e.entityId) : null),
        modelVersionId: e.modelVersionId ?? null,
        modelVersionName: e.modelVersionId ? names.get(e.modelVersionId) ?? null : null,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
      };
    }),
  });
}

/** One audit entry per changed field; a new record is recorded with its complete snapshot. */
export function diffEntries<T extends Record<string, unknown>>(
  entity: string, entityLabel: string, before: T | null, after: Partial<T>, modelVersionId?: number | null,
): AuditEntry[] {
  if (!before) return [{ action: 'CREATE', entity, entityLabel, newValue: JSON.stringify(after), newValueJson: after, modelVersionId }];
  const out: AuditEntry[] = [];
  for (const key of Object.keys(after)) {
    const o = str(before[key]), n = str(after[key]);
    if (o !== n) out.push({ action: 'UPDATE', entity, entityLabel, field: key, oldValue: o, newValue: n, modelVersionId });
  }
  return out;
}
