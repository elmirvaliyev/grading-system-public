// Adds the system roles and the initial AZ/EN display labels to an existing database.
// Safe to re-run: only empty display fields are filled; rules and results are not touched.

import { db } from '@/server/db';
import { applyDefaultLabels } from '@/server/i18n-labels';

applyDefaultLabels()
  .then((n) => console.log(`${n} display labels / roles added.`))
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => db.$disconnect());
