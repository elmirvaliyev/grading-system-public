// READ-ONLY timing of the data loads behind the list pages (positions, evaluation, dashboard).
//   npx tsx scripts/perf-queries.ts

import { getActivePeriod } from '@/server/periods';
import { db } from '@/server/db';
import { getActiveVersion } from '@/server/model-repo';
import { loadResults } from '@/server/evaluation';
import { getResultViews } from '@/server/views';

const time = async <T>(label: string, fn: () => Promise<T>, n = 7) => {
  await fn(); // warm-up
  const ms: number[] = [];
  for (let i = 0; i < n; i++) { const s = performance.now(); await fn(); ms.push(performance.now() - s); }
  ms.sort((a, b) => a - b);
  console.log(`  ${label.padEnd(58)} median ${ms[Math.floor(n / 2)].toFixed(1).padStart(7)} ms`);
};

async function main() {
  const v = (await getActivePeriod())!;
  const sizes = await db.$queryRaw<{ n: bigint; breakdown: bigint; warnings: bigint }[]>`SELECT count(*) AS n, coalesce(sum(length("breakdown")), 0) AS breakdown, coalesce(sum(length("warnings")), 0) AS warnings FROM "AssessmentResult"`;
  console.log(`stored results: ${sizes[0].n}, breakdown text ${Math.round(Number(sizes[0].breakdown) / 1024)} KB in total`);
  await time('loadResults (as now: result incl. breakdown, grading refs)', () => loadResults(v));
  await time('getResultViews (positions / evaluation pages)', () => getResultViews(v, null));
  await time('results without breakdown (omit)', () => db.assessment.findMany({ where: { periodId: v.id, position: { active: true } }, include: { result: { omit: { breakdown: true } }, position: true } }));
  await time('positions page list (unit1..3)', () => db.position.findMany({ include: { unit1: true, unit2: true, unit3: true, _count: { select: { assessments: true } } }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }] }));
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
