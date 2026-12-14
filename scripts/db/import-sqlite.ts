// npm run db:import-sqlite -- <path to grading.db> [--production]
//
// Copies an existing SQLite database of this application (the version before PostgreSQL) into the
// PostgreSQL database in DATABASE_URL. The source file is opened READ-ONLY and never changed.
//
//   1 the target must be migrated (done here) and EMPTY — no business data is ever overwritten
//   2 every row is copied with its id; self-references are filled in a second pass
//   3 sequences are set to the highest id, so new rows continue the numbering
//   4 the system seed runs (idempotent: adds what the old version did not have)
//   5 row counts and the grading fingerprint (methodology + stored results) are compared
// Everything runs in one transaction: on any error nothing is kept.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Prisma } from '@prisma/client';
import { loadEnv, target, fail, prisma, line } from './env';

/** Copy order: a table comes after every table it refers to (self-references are deferred). */
const ORDER = ['Company', 'Role', 'User', 'SystemSetting', 'SystemBranding', 'OrganisationalUnitType', 'OrgUnit', 'UserStructureAccess', 'Position',
  'LookupType', 'LookupValue', 'Employee', 'EmployeeAssignment', 'ModelVersion', 'GradeLabel', 'Factor', 'FactorOption', 'Parameter', 'Formula',
  'GradeBoundary', 'SalaryRange', 'Assessment', 'AssessmentInput', 'AssessmentResult', 'ImportRun', 'ImportRowError', 'ImportMapping', 'Module',
  'Workflow', 'WorkflowStatus', 'WorkflowTransition', 'Page', 'MenuItem', 'Entity', 'EntityField', 'EntityRecord', 'Attachment', 'PermissionGrant', 'AuditLog'];
/** Columns filled in a second pass (they point to rows of the same or a later table). */
const DEFERRED: Record<string, string[]> = { User: ['employeeId'], OrgUnit: ['parentId', 'managerPositionId'], Position: ['reportsToId'], LookupType: ['parentTypeId'], LookupValue: ['parentValueId'], MenuItem: ['parentId'] };
/** Field renamed since the SQLite version: new field → old column. */
const RENAMED: Record<string, Record<string, string>> = { AuditLog: { createdAt: 'at' } };

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

async function main() {
  loadEnv();
  const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!file || !fs.existsSync(file)) fail('Give the path of the SQLite database: npm run db:import-sqlite -- path/to/grading.db');
  const t = target();
  if ((t.env === 'production' || /prod|live/i.test(t.db.database)) && !process.argv.includes('--production')) fail('The target is a production database: add --production to confirm.');
  console.log(`\nCopy SQLite → PostgreSQL\nSource: ${path.resolve(file)} (read-only)\nTarget: ${t.label}\n`);

  const m = prisma(['migrate', 'deploy']);
  line('Migrations', m.ok ? 'OK' : 'FAIL');
  if (!m.ok) { console.error(m.output); fail('Applying the migrations failed.'); }

  const { db } = await import('@/server/db');
  const models = Prisma.dmmf.datamodel.models;
  const delegate = (name: string) => (db as unknown as Record<string, { count: () => Promise<number> }>)[name[0].toLowerCase() + name.slice(1)];
  for (const name of ORDER) if ((await delegate(name).count()) > 0) fail(`The target is not empty (table ${name} has rows). Copy only into a new, empty database.`);

  const src = new DatabaseSync(path.resolve(file), { readOnly: true });
  const srcTables = new Set((src.prepare(`select name from sqlite_master where type = 'table'`).all() as { name: string }[]).map((r) => r.name));
  const counts: Record<string, number> = {};
  const convert = (model: string, row: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const f of models.find((x) => x.name === model)!.fields) {
      if (f.kind === 'object') continue;
      const col = RENAMED[model]?.[f.name] ?? f.name;
      if (!(col in row)) continue; // a column the old version did not have: its default applies
      const v = row[col];
      out[f.name] = v === null || v === undefined ? null : f.type === 'DateTime' ? new Date(Number(v)) : f.type === 'Boolean' ? Boolean(v) : f.type === 'Int' ? Number(v) : f.type === 'Json' ? JSON.parse(String(v)) : v;
    }
    return out;
  };

  // audit entries of accounts deleted long ago (the old version allowed it): the name stays, the dangling id goes
  const userIds = new Set((src.prepare('select id from "User"').all() as { id: number }[]).map((r) => r.id));
  let detached = 0;
  await db.$transaction(async (tx) => {
    const later: [string, number, Record<string, unknown>][] = [];
    for (const model of ORDER) {
      if (!srcTables.has(model)) { counts[model] = 0; continue; }
      const rows = src.prepare(`select * from "${model}" order by ${model === 'SystemSetting' ? 'key' : model === 'OrgUnit' ? 'level, id' : 'id'}`).all() as Record<string, unknown>[];
      const data = rows.map((r) => {
        const d = convert(model, r);
        if (model === 'AuditLog' && d.userId !== null && d.userId !== undefined && !userIds.has(d.userId as number)) { d.userId = null; detached++; }
        const deferred = DEFERRED[model]?.filter((c) => d[c] !== null && d[c] !== undefined) ?? [];
        if (deferred.length) { later.push([model, d.id as number, Object.fromEntries(deferred.map((c) => [c, d[c]]))]); for (const c of deferred) d[c] = null; }
        return d;
      });
      const repo = (tx as unknown as Record<string, { createMany: (a: { data: unknown[] }) => Promise<unknown> }>)[model[0].toLowerCase() + model.slice(1)];
      for (let i = 0; i < data.length; i += 1000) await repo.createMany({ data: data.slice(i, i + 1000) });
      counts[model] = rows.length;
    }
    // self-references and forward references, parents before children
    for (const [model, id, data] of later) {
      const repo = (tx as unknown as Record<string, { update: (a: unknown) => Promise<unknown> }>)[model[0].toLowerCase() + model.slice(1)];
      await repo.update({ where: { id }, data });
    }
    // sequences continue after the highest copied id
    for (const model of ORDER) {
      const meta = models.find((x) => x.name === model)!;
      if (!meta.fields.some((f) => f.name === 'id' && f.type === 'Int' && f.hasDefaultValue)) continue;
      const table = meta.dbName ?? meta.name;
      await tx.$executeRawUnsafe(`select setval(pg_get_serial_sequence('"${table}"', 'id'), greatest(coalesce((select max(id) from "${table}"), 0), 1), (select count(*) > 0 from "${table}"))`);
    }
  }, { timeout: 600000, maxWait: 30000 });
  line('Rows copied', 'OK', `${Object.values(counts).reduce((a, b) => a + b, 0)} rows in ${Object.keys(counts).filter((k) => counts[k]).length} tables`);
  if (detached) line('Audit entries of deleted accounts', 'WARN', `${detached} entries keep the user name; the id of the deleted account was not carried over`);

  // counts must match
  const mismatch: string[] = [];
  for (const model of ORDER) if (srcTables.has(model) && (await delegate(model).count()) !== counts[model]) mismatch.push(model);
  line('Row counts', mismatch.length ? 'FAIL' : 'OK', mismatch.length ? `differ: ${mismatch.join(', ')}` : 'identical');

  // grading fingerprint: same rules, same stored results (same ids, same exact decimal text)
  const fingerprint = async () => {
    const versions = await db.modelVersion.findMany({ orderBy: { id: 'asc' } });
    return {
      methodology: sha([versions.map((v) => [v.id, v.name, v.status, v.gradeMethod, v.salaryMethod]),
        await db.factor.findMany({ orderBy: { id: 'asc' }, select: { id: true, modelVersionId: true, code: true, name: true, parentCode: true, weight: true, calcOrder: true, active: true, sourceType: true, attributeKey: true, formula: true } }),
        await db.factorOption.findMany({ orderBy: { id: 'asc' }, select: { id: true, factorId: true, label: true, coefficient: true, active: true } }),
        await db.parameter.findMany({ orderBy: { id: 'asc' }, select: { id: true, modelVersionId: true, code: true, value: true, active: true } }),
        await db.formula.findMany({ orderBy: { id: 'asc' }, select: { id: true, modelVersionId: true, code: true, expression: true, sortOrder: true } }),
        await db.gradeBoundary.findMany({ orderBy: { id: 'asc' } }), await db.salaryRange.findMany({ orderBy: { id: 'asc' } })]),
      results: sha(await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, totalPct: true, grade: true, salaryMin: true, salaryMid: true, salaryMax: true, breakdown: true } })),
    };
  };
  const fp = await fingerprint();
  line('Grading fingerprint', 'OK', `methodology ${fp.methodology} | results ${fp.results}`);

  const { seedSystem } = await import('@/setup/system-seed');
  const seed = await seedSystem();
  line('System seed', 'OK', seed.done.length ? seed.done.join('; ') : 'nothing missing');
  const after = await fingerprint();
  line('Fingerprint after seed', after.methodology === fp.methodology && after.results === fp.results ? 'OK' : 'FAIL', 'the seed must not touch grading data');

  const I = await import('@/setup/integrity');
  const checks = [...(await I.structureChecks()), ...(await I.seedChecks()), ...(await I.integrityChecks())];
  for (const c of checks) line(c.name, c.warning ? 'WARN' : c.ok ? 'OK' : 'FAIL', c.detail);
  await db.$disconnect();
  src.close();
  if (mismatch.length || checks.some((c) => !c.ok) || after.methodology !== fp.methodology || after.results !== fp.results) fail('The copy is NOT complete — see above.');
  console.log('\nThe SQLite data is now in PostgreSQL. The SQLite file was not changed.\n');
}

main().catch((e) => { console.error(e); process.exit(1); });
