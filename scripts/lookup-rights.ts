// READ-ONLY: what every role and user can do with the reference lists (lookups, job families and
// categories, unit types), along every path — the Lookups page and its actions, the import of the
// lookup types (upload/preview, commit with new rows, commit with updates) and the export.
//
// Two columns per capability: "before" is the rule as it was until B4.1-rest (Administrator level for
// the page; the core module for import and export), "after" is the rule with the core:lookups
// resource. The run fails if any subject differs.
//
//   npx tsx scripts/lookup-rights.ts            one line per subject
//   npx tsx scripts/lookup-rights.ts --hash     only the summary

import { createHash } from 'node:crypto';
import { db } from '@/server/db';
import { CORE_LOOKUPS, decide, loadGrants, moduleRes, type Action, type GrantSet } from '@/platform/permissions';
import { importRes } from '@/server/import/engine';

const TYPES = ['lookups', 'jobFamilies', 'jobCategories'] as const;

function capabilities(g: GrantSet, role: string, resource: string | null): Record<string, boolean> {
  const admin = role === 'ADMIN';
  const d = (res: string, a: Action, parent?: string) => decide(g, admin, res, a, parent);
  // the lookup right: the core module before, core:lookups (parent core) after
  const L = (a: Action) => (resource ? d(resource, a, 'core') : d(moduleRes('core'), a));
  const out: Record<string, boolean> = {};
  for (const a of ['VIEW', 'CREATE', 'EDIT', 'DELETE'] as const) out[`page.${a}`] = admin && (resource ? L(a) : true);
  for (const t of TYPES) {
    const level = admin || role === 'HR';
    const preview = level && d(moduleRes('import'), 'VIEW') && d(importRes(t), 'VIEW', 'import') && L('VIEW');
    out[`import.${t}.preview`] = preview;
    out[`import.${t}.create`] = preview && L('EDIT') && d(importRes(t), 'CREATE', 'import');
    out[`import.${t}.update`] = preview && L('EDIT') && d(importRes(t), 'EDIT', 'import');
  }
  out.export = d(moduleRes('core'), 'EXPORT') && L('EXPORT');
  return out;
}

async function main() {
  const roles = await db.role.findMany({ orderBy: { code: 'asc' } });
  const users = await db.user.findMany({ where: { platformOwner: false }, orderBy: { id: 'asc' }, select: { id: true, role: true } });
  const level = new Map(roles.map((r) => [r.code, r.permission]));
  const subjects = [
    ...roles.map((r) => ({ label: `role ${r.code}`, id: -1, role: r.permission, roleCode: r.code, own: false })),
    ...users.map((u) => ({ label: `user ${u.id}`, id: u.id, role: level.get(u.role) ?? 'NONE', roleCode: u.role, own: true })),
  ];
  const lines: string[] = [];
  let differ = 0;
  for (const s of subjects) {
    const g = await loadGrants({ id: s.id, role: s.role, roleCode: s.roleCode });
    if (!s.own) g.user = new Map();
    const before = capabilities(g, s.role, null), after = capabilities(g, s.role, CORE_LOOKUPS);
    const diff = Object.keys(before).filter((k) => before[k] !== after[k]);
    differ += diff.length;
    const yes = Object.keys(before).filter((k) => before[k]);
    lines.push(`${s.label.padEnd(24)} ${s.role.padEnd(9)} ${yes.length}/${Object.keys(before).length} capabilities${diff.length ? `  DIFFERS: ${diff.join(', ')}` : ''}${process.argv.includes('--hash') ? '' : `  [${yes.join(' ')}]`}`);
  }
  lines.forEach((l) => console.log(l));
  console.log(`${subjects.length} subjects; before ${createHash('sha256').update(lines.map((l) => l.replace(/ {2}DIFFERS.*$/, '')).join('\n')).digest('hex').slice(0, 12)}; ${differ} capability difference(s) between the old rule and core:lookups`);
  if (differ) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
