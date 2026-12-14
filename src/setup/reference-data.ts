// Reference data for DEVELOPMENT and TESTS only — never for a customer database.
//
// Loads the positions and evaluation answers of Grading Rev1.xlsx into the active model (exactly as
// the original one-time workbook migration did), keeps the hidden-sheet methodology as a DRAFT, and
// creates three demo accounts with known passwords. This reproduces the data set the Excel parity
// checks (npm run parity:db) and the automated tests are written against.

import bcrypt from 'bcryptjs';
import path from 'node:path';
import { db } from '@/server/db';
import { readLegacyWorkbook } from '@/server/excel/legacy-workbook';
import { applyImport } from '@/server/excel/import';
import { recalculate } from '@/server/evaluation';
import { ensureInitialPeriod } from '@/server/periods';
import { audit } from '@/server/audit';
import { getActiveVersion } from '@/server/model-repo';
import { legacyWorkbookPath } from '@/server/excel/workbook-path';
import { createHiddenParametersDraft } from '@/server/excel/hidden-model';
import { ensurePlatformDefaults } from '@/platform/defaults';
import { applyDefaultLabels } from '@/server/i18n-labels';
import { databaseEnv } from '@/server/db-env';

export const DEMO_USERS = [
  { email: 'admin@grading.local', name: 'Administrator', role: 'ADMIN', password: 'Admin#2026' },
  { email: 'hr@grading.local', name: 'HR User', role: 'HR', password: 'HrUser#2026' },
  { email: 'viewer@grading.local', name: 'Viewer', role: 'VIEWER', password: 'Viewer#2026' },
];

export async function seedReferenceData(): Promise<string[]> {
  if (databaseEnv() === 'production') throw new Error('Reference (demo) data is never loaded into a production database.');
  const done: string[] = [];
  const company = await db.company.findFirstOrThrow({ orderBy: { id: 'asc' } });
  // demo accounts (dev/test only: real accounts are provisioned by the Platform Owner)
  for (const u of DEMO_USERS) {
    if (await db.user.findUnique({ where: { email: u.email } })) continue;
    await db.user.create({ data: { email: u.email, name: u.name, role: u.role, companyId: company.id, passwordHash: await bcrypt.hash(u.password, 10) } });
    done.push(`demo user ${u.email}`);
  }
  const active = await db.user.count({ where: { companyId: company.id, platformOwner: false, active: true } });
  if (company.licensedUsers < active) await db.company.update({ where: { id: company.id }, data: { licensedUsers: active } });

  const version = await getActiveVersion();
  if (!version) throw new Error('No active grading model — run the system seed first.');
  if (!(await db.position.count())) {
    const workbook = legacyWorkbookPath();
    const legacy = await readLegacyWorkbook(workbook);
    const system = { name: 'System (Excel migration)' };
    const res = await db.$transaction(async (tx) => {
      const period = await ensureInitialPeriod(tx, version.id, system.name);
      const imp = await applyImport(tx, period, legacy.positions, system.name);
      await recalculate(period, tx);
      await audit(system, { action: 'IMPORT', entity: 'Workbook', entityLabel: path.basename(workbook), moduleCode: 'grading', newValue: `${imp.created} positions with evaluation answers`, modelVersionId: version.id }, tx);
      return imp;
    }, { timeout: 300000, maxWait: 20000 });
    done.push(`${res.created} positions with answers from ${path.basename(workbook)}`);
    const hidden = await createHiddenParametersDraft(workbook, version.id, system);
    if (hidden.created) done.push(`draft model ${hidden.id} (hidden "Calculation parameters" sheet)`);
    await applyDefaultLabels();
    done.push(...(await ensurePlatformDefaults()));
  }
  return done;
}
