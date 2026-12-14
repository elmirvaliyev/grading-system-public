// READ-ONLY: the B0 text/ID consistency result as counts per relation and kind (for before/after comparisons).
//   npx tsx scripts/b0-summary.ts
import { db } from '@/server/db';
import { consistencyReport, countByKind } from '@/core/consistency';

consistencyReport(null, null)
  .then((issues) => { const c = countByKind(issues); for (const [rel, kinds] of Object.entries(c)) console.log(`${rel.padEnd(10)} ${Object.entries(kinds).map(([k, n]) => `${k}:${n}`).join(' ')}`); console.log(`issues: ${issues.map((i) => `${i.relation}/${i.kind} ${i.code}`).join(', ') || 'none'}`); })
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => db.$disconnect());
