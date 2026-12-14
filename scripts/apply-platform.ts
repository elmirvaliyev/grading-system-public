// Adds the platform defaults to an existing database: system modules, the menu, the default role
// permissions, and the sample Performance Management configuration.
// Safe to re-run: each part is created only if it is missing; nothing existing is changed, and the
// grading tables are not touched.

import { db } from '@/server/db';
import { applyDefaultLabels } from '@/server/i18n-labels';
import { ensurePlatformDefaults } from '@/platform/defaults';

async function main() {
  await applyDefaultLabels();
  const done = await ensurePlatformDefaults();
  console.log(done.length ? `Added: ${done.join('; ')}` : 'Nothing to add — the platform defaults are already in place.');
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
