// Prints the leadership-experience scenario ladder (Current Excel Model vs Hidden Parameters Model).
// Read-only: the same calculation as What-If → Model comparison.

import { db } from '@/server/db';
import { runComparison } from '@/server/compare';

async function main() {
  const baseline = await db.modelVersion.findFirstOrThrow({ where: { status: 'ACTIVE' } });
  const scenario = await db.modelVersion.findFirstOrThrow({ where: { status: 'DRAFT', factors: { some: { code: 'leadership_experience' } } } });
  // same default as the page: categories where most positions are classified as management
  const all = await db.position.findMany({ where: { active: true } });
  const mgmt = [...new Set(all.map((p) => p.positionCategory))].filter((c) => {
    const list = all.filter((p) => p.positionCategory === c);
    return list.filter((p) => p.categoryL2 === 'Rəhbər').length * 2 > list.length;
  });
  const fd = new FormData();
  fd.set('baselineId', String(baseline.id)); fd.set('scenarioId', String(scenario.id)); fd.set('indicator', 'leadership_experience'); fd.set('mode', 'ladder');
  mgmt.forEach((m) => fd.append('mgmtCategory', m));
  const d = await runComparison(fd, 'ADMIN');
  console.log(`${d.baselineName}  vs  ${d.scenarioName}\nManagement categories: ${mgmt.join(', ')} (${d.scenarios[0].assigned} positions); indicator max ${d.indicatorMaxPoints} points`);
  console.log(`Baseline: monthly ${d.scenarios[0].stats.monthlyBefore.toFixed(0)}, highest ${d.scenarios[0].stats.maxScoreBefore.toFixed(2)}, average ${d.scenarios[0].stats.avgScoreBefore.toFixed(2)}`);
  for (const s of d.scenarios) {
    const t = s.stats;
    console.log(`${s.label.padEnd(30)} up ${t.up} down ${t.down} same ${t.unchanged} avgMove ${t.avgMove.toFixed(2)} max +${t.maxUp}/${t.maxDown} high ${t.maxScoreAfter.toFixed(2)} avg ${t.avgScoreAfter.toFixed(2)} monthly ${t.monthlyAfter.toFixed(0)} diff ${t.diff.toFixed(0)} (${((t.diffPct ?? 0) * 100).toFixed(1)}%) | indicator: regraded ${s.indicator.gradeChanged} (${s.indicator.up} up, ${s.indicator.down} down, ${s.indicator.indirect} without a value) payroll ${s.indicator.monthlyDelta.toFixed(0)}`);
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
