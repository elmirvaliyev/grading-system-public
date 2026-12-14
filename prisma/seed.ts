// One-time migration of the Excel workbook into the database:
// model v1 (rules, weights, options, parameters, formulas) + positions + their answers.

import path from 'node:path';
import fs from 'node:fs';
import bcrypt from 'bcryptjs';
import { db } from '@/server/db';
import { readLegacyWorkbook } from '@/server/excel/legacy-workbook';
import { applyImport } from '@/server/excel/import';
import { createVersionFromDefinition } from '@/server/model-repo';
import { recalculate } from '@/server/evaluation';
import { ensureInitialPeriod } from '@/server/periods';
import { audit } from '@/server/audit';
import { legacyWorkbookPath } from '@/server/excel/workbook-path';
import { createHiddenParametersDraft, CURRENT_MODEL_NAME } from '@/server/excel/hidden-model';
import { applyDefaultLabels } from '@/server/i18n-labels';
import { ensurePlatformDefaults } from '@/platform/defaults';

function loadEnv() {
  const file = path.resolve(__dirname, '../.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z_]+)="?([^"]*)"?$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}

async function main() {
  loadEnv();
  if (await db.modelVersion.count()) {
    console.log('Database already contains a model — seed skipped. Run "npm run db:reset" to start over.');
    return;
  }
  const workbook = legacyWorkbookPath();
  console.log(`Reading ${workbook}`);
  const legacy = await readLegacyWorkbook(workbook);

  const users = [
    { email: 'admin@grading.local', name: 'Administrator', role: 'ADMIN', password: 'Admin#2026' },
    { email: 'hr@grading.local', name: 'HR User', role: 'HR', password: 'HrUser#2026' },
    { email: 'viewer@grading.local', name: 'Viewer', role: 'VIEWER', password: 'Viewer#2026' },
  ];
  for (const u of users) {
    await db.user.create({ data: { email: u.email, name: u.name, role: u.role, passwordHash: await bcrypt.hash(u.password, 10) } });
  }
  await db.systemSetting.createMany({ data: [
    { key: 'organisation', value: 'Nexora' },
    { key: 'currency', value: 'AZN' },
  ] });

  const system = { name: 'System (Excel migration)' };
  const result = await db.$transaction(async (tx) => {
    const versionId = await createVersionFromDefinition(legacy.model, {
      name: CURRENT_MODEL_NAME, status: 'ACTIVE', effectiveFrom: new Date('2026-01-01'), createdBy: system.name,
      notes: 'Imported from Grading Rev1.xlsx (Indicators, ToRate). Verified bit-identical to the workbook by the parity test.',
    }, tx);
    // the answers of the workbook belong to an initial evaluation period (docs/08 §6.0)
    const period = await ensureInitialPeriod(tx, versionId, system.name);
    const imp = await applyImport(tx, period, legacy.positions, system.name);
    const calc = await recalculate(period, tx);
    await audit(system, { action: 'IMPORT', entity: 'Workbook', entityLabel: path.basename(workbook), newValue: `${imp.created} positions, model v1`, modelVersionId: versionId }, tx);
    return { versionId, imp, calc };
  }, { timeout: 300000, maxWait: 20000 });

  console.log(`Model version ${result.versionId} created; ${result.imp.created} positions imported and evaluated.`);
  console.log(`Highest score ${result.calc.out.maxScore}`);
  // the unreferenced hidden-sheet methodology is kept as a draft for review only; it is never activated here
  const hidden = await createHiddenParametersDraft(workbook, result.versionId, system);
  console.log(`Draft version ${hidden.id} created from the hidden "Calculation parameters" sheet.`);
  await applyDefaultLabels();
  await ensurePlatformDefaults();
  console.log('\nSign-in accounts:');
  for (const u of users) console.log(`  ${u.role.padEnd(6)} ${u.email}  /  ${u.password}`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
