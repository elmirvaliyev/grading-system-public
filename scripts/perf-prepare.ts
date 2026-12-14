// For scripts/perf-check.ts only, on its throw-away copy (nexora_test_*): a known password for the administrator and
// an open structure draft (a copy of the active structure) to open. Refuses any other database.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db } from '@/server/db';
import { hashPassword } from '@/server/auth';
import { createDraft } from '@/core/structure-drafts';

async function main() {
  const name = new URL(process.env.DATABASE_URL!).pathname.slice(1);
  if (!/^nexora_test_/.test(name) || process.env.DATABASE_ENV !== 'test') throw new Error(`refusing to prepare ${name}`);
  await db.user.updateMany({ where: { email: 'admin@grading.local' }, data: { passwordHash: await hashPassword('Admin#2026'), active: true, locale: 'en', prefs: '{}' } });
  const admin = await db.user.findFirstOrThrow({ where: { email: 'admin@grading.local' } });
  const open = await db.structureVersion.findFirst({ where: { companyId: 1, status: 'DRAFT' } });
  const draft = open ?? await createDraft(1, { name: 'Performance draft', note: null, from: 'ACTIVE' }, { id: admin.id, name: admin.name, companyId: 1 });
  const closed = await db.evaluationPeriod.findFirst({ where: { domain: 'GRADING', status: { in: ['CLOSED', 'ARCHIVED'] } }, orderBy: { id: 'desc' } });
  const counts = {
    employees: await db.employee.count(), units: await db.orgUnit.count(), positions: await db.position.count(), assessments: await db.assessment.count(),
    snapshotRows: await db.periodSnapshotRow.count(), draftUnits: await db.unitVersion.count({ where: { versionId: draft.id } }), draftPositions: await db.positionVersion.count({ where: { versionId: draft.id } }),
  };
  const active = !!(await db.evaluationPeriod.findFirst({ where: { domain: 'GRADING', status: 'ACTIVE' } }));
  fs.writeFileSync(path.join(os.tmpdir(), `nexora-perf-${name}.json`), JSON.stringify({ draftId: draft.id, closedPeriodId: closed?.id ?? null, activePeriod: active, counts }));
}
main().finally(() => db.$disconnect());
