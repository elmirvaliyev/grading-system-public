// Read-only inventory of the database: row counts, unit types per level, highest ids, records per
// configurable entity. Used before and after structural migrations (docs/07-core-master-data.md).
//
//   npx tsx scripts/inventory.ts

import { db } from '@/server/db';

async function main() {
  const models = ['company', 'user', 'role', 'orgUnit', 'position', 'assessment', 'assessmentInput', 'assessmentResult', 'modelVersion', 'auditLog', 'importRun', 'entity', 'entityRecord', 'menuItem', 'permissionGrant'] as const;
  const counts: Record<string, number> = {};
  for (const m of models) counts[m] = await (db[m] as unknown as { count: () => Promise<number> }).count();
  const unitTypes = (await db.orgUnit.groupBy({ by: ['type', 'level'], _count: true })).map((g) => `${g.level}:${g.type}=${g._count}`);
  const maxIds = { position: (await db.position.aggregate({ _max: { id: true } }))._max.id, orgUnit: (await db.orgUnit.aggregate({ _max: { id: true } }))._max.id };
  const records = (await db.entityRecord.groupBy({ by: ['entityId'], _count: true })).map((g) => `${g.entityId}=${g._count}`);
  console.log(JSON.stringify({ counts, unitTypes, maxIds, records }));
}

main().catch((e) => { console.error(e.message); process.exit(1); }).finally(() => db.$disconnect());
