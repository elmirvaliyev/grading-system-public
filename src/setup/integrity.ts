// Database verification shared by `npm run db:setup` and `npm run db:check`. Read-only.
// Expected tables, foreign keys and indexes are derived from the Prisma schema itself, so the check
// can never drift from the schema; the custom SQL objects are listed explicitly.

import fs from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import { db } from '@/server/db';

export interface Check { name: string; ok: boolean; detail: string; warning?: boolean }

const q = <T>(sql: string, ...params: unknown[]) => db.$queryRawUnsafe<T[]>(sql, ...params);

/** Custom database objects created by SQL migrations (docs/06-core-platform-implementation-report.md). */
export const CUSTOM_OBJECTS = {
  triggers: ['OrganisationalUnit_hierarchy_guard', 'Position_integrity_guard', 'EmployeeAssignment_company_guard', 'AuditLog_no_update_delete', 'AuditLog_no_truncate'],
  functions: ['nexora_org_unit_guard', 'nexora_position_guard', 'nexora_assignment_guard', 'nexora_audit_append_only'],
  indexes: ['ModelVersion_one_active_per_company', 'EmployeeAssignment_one_current_primary'],
  checks: ['Company_status_check', 'Company_licensedUsers_check', 'Company_period_check', 'OrganisationalUnit_level_check', 'OrganisationalUnit_not_own_parent', 'OrganisationalUnit_validity_check',
    'Position_headcount_check', 'Position_not_own_manager', 'Position_validity_check', 'Employee_termination_check', 'EmployeeAssignment_status_check', 'EmployeeAssignment_dates_check',
    'ModelVersion_status_check', 'ImportJob_status_check', 'ImportJob_mode_check', 'ImportJob_counts_check', 'ImportRowError_level_check', 'PermissionGrant_subjectType_check', 'PermissionGrant_action_check', 'User_owner_has_no_company'],
};

const models = Prisma.dmmf.datamodel.models;
const tableOf = (model: string) => { const m = models.find((x) => x.name === model)!; return m.dbName ?? m.name; };
const columnOf = (model: string, field: string) => { const f = models.find((x) => x.name === model)!.fields.find((x) => x.name === field)!; return (f as { dbName?: string | null }).dbName ?? f.name; };

export function expectedTables(): string[] { return models.map((m) => m.dbName ?? m.name); }
export function expectedForeignKeys(): string[] {
  const out: string[] = [];
  for (const m of models) for (const f of m.fields) {
    if (f.kind === 'object' && f.relationFromFields?.length) out.push(`${tableOf(m.name)}_${f.relationFromFields.map((c) => columnOf(m.name, c)).join('_')}_fkey`);
  }
  return out;
}
/** Every index the migrations create (unique constraints, indexes, partial indexes) plus each primary key. */
export function expectedIndexes(): string[] {
  const dir = path.resolve(process.cwd(), 'prisma/migrations');
  const names = new Set<string>(expectedTables().map((t) => `${t}_pkey`));
  // in migration order: an index dropped by a later migration (e.g. one replaced by another) is not expected
  for (const d of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, d, 'migration.sql');
    if (!fs.existsSync(file)) continue;
    for (const m of fs.readFileSync(file, 'utf8').matchAll(/(CREATE (?:UNIQUE )?INDEX|DROP INDEX) "([^"]+)"/g)) {
      if (m[1] === 'DROP INDEX') names.delete(m[2]); else names.add(m[2]);
    }
  }
  return [...names];
}

export async function connectionCheck(): Promise<Check> {
  try {
    const [r] = await q<{ v: string; db: string }>('select version() as v, current_database() as db');
    return { name: 'Database connection', ok: true, detail: `${r.db} · ${r.v.split(',')[0]}` };
  } catch (e) {
    return { name: 'Database connection', ok: false, detail: (e as Error).message.split('\n').slice(-1)[0] };
  }
}

export async function structureChecks(): Promise<Check[]> {
  const out: Check[] = [];
  const dir = path.resolve(process.cwd(), 'prisma/migrations');
  const wanted = fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'migration.sql'))).sort();
  const applied = await q<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>('select migration_name, finished_at, rolled_back_at from "_prisma_migrations"').catch(() => []);
  const done = new Set(applied.filter((m) => m.finished_at && !m.rolled_back_at).map((m) => m.migration_name));
  const missing = wanted.filter((m) => !done.has(m));
  out.push({ name: 'Migrations', ok: missing.length === 0, detail: missing.length ? `not applied: ${missing.join(', ')}` : `${wanted.length} applied` });

  const tables = new Set((await q<{ t: string }>(`select table_name as t from information_schema.tables where table_schema = current_schema() and table_type = 'BASE TABLE'`)).map((r) => r.t));
  const noTable = expectedTables().filter((t) => !tables.has(t));
  out.push({ name: 'Core tables', ok: noTable.length === 0, detail: noTable.length ? `missing: ${noTable.join(', ')}` : `${expectedTables().length} tables` });

  const cons = await q<{ n: string; t: string }>(`select conname as n, contype as t from pg_constraint c join pg_namespace s on s.oid = c.connamespace where s.nspname = current_schema()`);
  const fks = new Set(cons.filter((c) => c.t === 'f').map((c) => c.n));
  const noFk = expectedForeignKeys().filter((n) => !fks.has(n));
  out.push({ name: 'Relations (foreign keys)', ok: noFk.length === 0, detail: noFk.length ? `missing: ${noFk.join(', ')}` : `${expectedForeignKeys().length} foreign keys` });

  const idx = new Set((await q<{ n: string }>(`select indexname as n from pg_indexes where schemaname = current_schema()`)).map((r) => r.n));
  const noIdx = expectedIndexes().filter((n) => !idx.has(n));
  out.push({ name: 'Indexes and unique constraints', ok: noIdx.length === 0, detail: noIdx.length ? `missing: ${noIdx.join(', ')}` : `${expectedIndexes().length} indexes` });

  const checks = new Set(cons.filter((c) => c.t === 'c').map((c) => c.n));
  const noCheck = CUSTOM_OBJECTS.checks.filter((n) => !checks.has(n));
  const triggers = new Set((await q<{ n: string }>(`select tgname as n from pg_trigger where not tgisinternal`)).map((r) => r.n));
  const noTrig = CUSTOM_OBJECTS.triggers.filter((n) => !triggers.has(n));
  const fns = new Set((await q<{ n: string }>(`select proname as n from pg_proc p join pg_namespace s on s.oid = p.pronamespace where s.nspname = current_schema()`)).map((r) => r.n));
  const noFn = CUSTOM_OBJECTS.functions.filter((n) => !fns.has(n));
  const missingCustom = [...noCheck, ...noTrig, ...noFn];
  out.push({ name: 'Check constraints and triggers', ok: missingCustom.length === 0, detail: missingCustom.length ? `missing: ${missingCustom.join(', ')}` : `${CUSTOM_OBJECTS.checks.length} checks, ${CUSTOM_OBJECTS.triggers.length} triggers` });
  return out;
}

export const SYSTEM_ROLES = ['ADMIN', 'HR', 'VIEWER', 'STRUCTURE_MANAGER'];
export const SYSTEM_MODULES = ['core', 'grading', 'reports', 'import', 'admin'];
export const SYSTEM_LOOKUP_TYPES = ['GENDER', 'EMPLOYEE_STATUS', 'EMPLOYMENT_TYPE', 'TERMINATION_REASON', 'EDUCATION_LEVEL', 'TRAINING_TYPE', 'COMPETENCY_CATEGORY'];

export async function seedChecks(): Promise<Check[]> {
  const out: Check[] = [];
  const roles = (await db.role.findMany({ where: { code: { in: SYSTEM_ROLES }, system: true } })).map((r) => r.code);
  const noRole = SYSTEM_ROLES.filter((r) => !roles.includes(r));
  const modules = (await db.module.findMany({ where: { code: { in: SYSTEM_MODULES } } })).map((m) => m.code);
  const noModule = SYSTEM_MODULES.filter((m) => !modules.includes(m));
  const grants = await db.permissionGrant.count({ where: { subjectType: 'ROLE', subjectKey: 'HR', resource: 'module:core' } });
  out.push({ name: 'System roles and permissions', ok: !noRole.length && !noModule.length && grants > 0, detail: [noRole.length ? `missing roles: ${noRole.join(', ')}` : `${SYSTEM_ROLES.length} system roles`, noModule.length ? `missing modules: ${noModule.join(', ')}` : `${SYSTEM_MODULES.length} system modules`, grants ? 'default grants' : 'no default grants'].join(' · ') });
  const lookups = await db.lookupType.findMany({ where: { companyId: null, code: { in: SYSTEM_LOOKUP_TYPES } }, include: { _count: { select: { values: true } } } });
  const noLookup = SYSTEM_LOOKUP_TYPES.filter((c) => !lookups.some((l) => l.code === c && l._count.values > 0));
  out.push({ name: 'System lookups', ok: noLookup.length === 0, detail: noLookup.length ? `missing: ${noLookup.join(', ')}` : `${SYSTEM_LOOKUP_TYPES.length} system lists` });
  const company = await db.company.count();
  const model = await db.modelVersion.count({ where: { status: 'ACTIVE' } });
  const owner = await db.user.count({ where: { platformOwner: true, active: true } });
  out.push({ name: 'System seed', ok: company > 0 && model > 0, detail: `${company} company · ${model} active grading model · ${owner} Platform Owner` });
  if (!owner) out.push({ name: 'Platform Owner', ok: true, warning: true, detail: 'no Platform Owner yet — set SETUP_OWNER_EMAIL and run db:setup, or npm run platform:owner' });
  return out;
}

/** Orphans, duplicate business keys, invalid hierarchy and broken relations. */
export async function integrityChecks(): Promise<Check[]> {
  const out: Check[] = [];
  const count = async (sql: string) => Number((await q<{ n: bigint }>(sql))[0].n);
  const problems: [string, number][] = [
    ['unit hierarchy cycles', await count(`with recursive up as (select id as start, "parentId" as p, 1 as d from "OrganisationalUnit" where "parentId" is not null
       union all select up.start, u."parentId", up.d + 1 from up join "OrganisationalUnit" u on u.id = up.p where up.p is not null and up.d < 1000)
       select count(distinct start) as n from up where p = start`)],
    ['child unit not below its parent level', await count(`select count(*) as n from "OrganisationalUnit" c join "OrganisationalUnit" p on p.id = c."parentId" where c.level <= p.level`)],
    ['unit with a parent of another company', await count(`select count(*) as n from "OrganisationalUnit" c join "OrganisationalUnit" p on p.id = c."parentId" where c."companyId" <> p."companyId"`)],
    ['position home unit differs from its deepest grading unit', await count(`select count(*) as n from "Position" where "orgUnitId" is distinct from coalesce("unit3Id", "unit2Id", "unit1Id")`)],
    ['position reporting-line cycles', await count(`with recursive up as (select id as start, "reportsToId" as p, 1 as d from "Position" where "reportsToId" is not null
       union all select up.start, x."reportsToId", up.d + 1 from up join "Position" x on x.id = up.p where up.p is not null and up.d < 1000)
       select count(distinct start) as n from up where p = start`)],
    ['assignment across companies', await count(`select count(*) as n from "EmployeeAssignment" a join "Employee" e on e.id = a."employeeId" join "Position" p on p.id = a."positionId" where e."companyId" <> a."companyId" or p."companyId" <> a."companyId"`)],
    ['employee with more than one current primary assignment', await count(`select count(*) as n from (select "employeeId" from "EmployeeAssignment" where "isPrimary" and status = 'ACTIVE' group by "employeeId" having count(*) > 1) x`)],
    ['user with an unknown role', await count(`select count(*) as n from "User" u where not u."platformOwner" and not exists (select 1 from "Role" r where r.code = u.role)`)],
    ['lookup value whose parent is not in the parent list', await count(`select count(*) as n from "LookupValue" v join "LookupType" t on t.id = v."typeId" join "LookupValue" pv on pv.id = v."parentValueId" where pv."typeId" is distinct from t."parentTypeId"`)],
    ['assessment answer for an indicator not in its model', await count(`select count(*) as n from "AssessmentInput" i join "Assessment" a on a.id = i."assessmentId" where not exists (select 1 from "Factor" f where f."modelVersionId" = a."modelVersionId" and f.code = i."factorCode")`)],
    ['more than one active grading model', await count(`select count(*) as n from (select "companyId" from "ModelVersion" where status = 'ACTIVE' group by "companyId" having count(*) > 1) x`)],
  ];
  const bad = problems.filter(([, n]) => n > 0);
  out.push({ name: 'Integrity check', ok: bad.length === 0, detail: bad.length ? bad.map(([k, n]) => `${n} × ${k}`).join('; ') : `${problems.length} rules, no violations` });
  const dupes: [string, number][] = [
    ['employee numbers differing only in case', await count(`select count(*) as n from (select "companyId", lower("employeeNo") from "Employee" group by 1, 2 having count(*) > 1) x`)],
    ['position codes differing only in case', await count(`select count(*) as n from (select "companyId", lower(pcode) from "Position" group by 1, 2 having count(*) > 1) x`)],
    ['unit codes differing only in case', await count(`select count(*) as n from (select "companyId", lower(code) from "OrganisationalUnit" where code is not null group by 1, 2 having count(*) > 1) x`)],
    ['user e-mails differing only in case', await count(`select count(*) as n from (select lower(email) from "User" group by 1 having count(*) > 1) x`)],
  ];
  const dup = dupes.filter(([, n]) => n > 0);
  out.push({ name: 'Duplicate business keys', ok: dup.length === 0, detail: dup.length ? dup.map(([k, n]) => `${n} × ${k}`).join('; ') : 'none' });
  return out;
}

export function printChecks(checks: Check[]) {
  for (const c of checks) console.log(`${(c.name + ' ').padEnd(34, '.')} ${c.warning ? 'WARN' : c.ok ? 'OK  ' : 'FAIL'}  ${c.detail}`);
}

/**
 * Text ↔ ID consistency of the shared HR data (roadmap B0). Reported as a warning, never as a
 * failure: it does not block db:setup, and nothing is corrected automatically.
 */
export async function consistencyChecks(): Promise<{ checks: Check[]; issues: import('@/core/consistency').ConsistencyIssue[] }> {
  const C = await import('@/core/consistency');
  const issues = await C.consistencyReport(null, null);
  const counts = C.countByKind(issues);
  const NAMES: Record<string, string> = { structure: 'Text/ID: structure chain', unitType: 'Text/ID: unit type', category: 'Text/ID: job category', family: 'Text/ID: job family' };
  const checks = C.RELATIONS.map((r) => {
    const n = C.PROBLEM_KINDS.reduce((s, k) => s + counts[r][k], 0);
    return { name: NAMES[r], ok: true, warning: n > 0, detail: n ? C.PROBLEM_KINDS.filter((k) => counts[r][k]).map((k) => `${counts[r][k]} ${k}`).join(', ') : 'consistent' };
  });
  return { checks, issues };
}
