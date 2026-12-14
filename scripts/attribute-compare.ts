// Roadmap B3 check (READ-ONLY): the engine attributes built from the ID sources against the texts read
// before B3, for every position; then every version with evaluations is recalculated IN MEMORY with
// the new inputs and compared with its stored results (nothing is written).
//
//   npx tsx scripts/attribute-compare.ts

import { db, dec, decOrNull } from '@/server/db';
import { gradingAttributes, GRADING_INCLUDE, legacyAttributes } from '@/core/grading-attributes';
import { loadModel } from '@/server/model-repo';
import { AttributeConflictError, loadPopulation } from '@/server/evaluation';
import { evaluatePopulation } from '@/engine/engine';
import { POSITION_ATTRIBUTES } from '@/engine/types';

async function main() {
  let failed = false;
  const positions = await db.position.findMany({ include: GRADING_INCLUDE, orderBy: { id: 'asc' } });
  const diffs = Object.fromEntries(POSITION_ATTRIBUTES.map((a) => [a, 0])) as Record<string, number>;
  let conflicts = 0;
  const samples: string[] = [];
  for (const p of positions) {
    const before = legacyAttributes(p);
    const now = gradingAttributes(p);
    conflicts += now.conflicts.length;
    for (const c of now.conflicts) if (samples.length < 10) samples.push(`conflict ${c.pcode} ${c.attribute} ${c.kind}: text "${c.text}" / ID "${c.idValue}"`);
    for (const a of POSITION_ATTRIBUTES) if (before[a] !== now.attributes[a]) { diffs[a]++; if (samples.length < 10) samples.push(`differs ${p.pcode} ${a}: "${before[a]}" → "${now.attributes[a]}"`); }
  }
  const changed = Object.values(diffs).reduce((s, n) => s + n, 0);
  console.log(`attributes: ${positions.length} positions × ${POSITION_ATTRIBUTES.length} attributes compared, ${changed} differ, ${conflicts} text/ID conflicts`);
  for (const a of POSITION_ATTRIBUTES) if (diffs[a]) console.log(`  ${a}: ${diffs[a]} differ`);
  samples.forEach((s) => console.log('  ' + s));
  if (changed || conflicts) failed = true;

  // every period with assessments (a closed one is compared as well: its stored results must still follow)
  const versions = (await db.evaluationPeriod.findMany({ where: { modelVersionId: { not: null }, assessments: { some: {} } }, orderBy: { id: 'asc' } })).map((p) => ({ ...p, period: p, id: p.modelVersionId! }));
  for (const v of versions) {
    let population;
    try { population = await loadPopulation(v.period); } catch (e) {
      if (e instanceof AttributeConflictError) { console.log(`period #${v.period.id}: refused — ${e.conflicts.length} conflicts`); failed = true; continue; }
      throw e;
    }
    const out = evaluatePopulation(await loadModel(v.id), population.map((p) => p.input));
    const stored = new Map((await db.assessmentResult.findMany({ where: { assessment: { periodId: v.period.id } } })).map((r) => [r.assessmentId, r]));
    let differ = 0, missing = 0;
    population.forEach((p, i) => {
      const r = out.results[i], s = stored.get(p.assessmentId);
      if (!s) { missing++; return; }
      const same = s.breakdown === JSON.stringify(r.breakdown) && s.totalScore === dec(r.total) && s.totalPct === dec(r.pct) && s.grade === r.grade
        && s.salaryMin === decOrNull(r.salaryMin) && s.salaryMid === decOrNull(r.salaryMid) && s.salaryMax === decOrNull(r.salaryMax) && s.maxScore === dec(out.maxScore);
      if (!same) { differ++; if (differ <= 5) console.log(`  #${v.id} ${p.position.pcode}: recalculated result differs from the stored one`); }
    });
    console.log(`version #${v.id} ${v.name} (${v.status}): ${population.length} positions recalculated in memory, ${differ} differ from the stored results, ${missing} without a stored result${out.errors.length ? `, model errors: ${out.errors.join('; ')}` : ''}`);
    if (differ || out.errors.length) failed = true;
  }
  console.log(failed ? 'Attribute comparison FAILED.' : 'Attribute comparison passed: same attributes, same results.');
  if (failed) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
