// End-to-end parity: compares the results STORED IN THE DATABASE (model loaded from tables,
// inputs from tables, engine run by the server code) with Excel's cached values.
// Complements tests/parity.test.ts, which checks the engine directly.

import { legacyWorkbookPath } from '@/server/excel/workbook-path';
import { db } from '@/server/db';
import { FACTOR_MAP, readLegacyWorkbook } from '@/server/excel/legacy-workbook';
import type { BreakdownNode } from '@/engine/types';
import { loadResults } from '@/server/evaluation';
import { frozenRows, isFrozen } from '@/server/period-close';

async function main() {
  const file = legacyWorkbookPath();
  const legacy = await readLegacyWorkbook(file);
  // the workbook answers live in the first (initial, migrated) evaluation period
  const first = await db.evaluationPeriod.findFirst({ where: { domain: 'GRADING', modelVersionId: { not: null } }, orderBy: { id: 'asc' } });
  if (!first) throw new Error('No evaluation period in the database — run "npm run setup" first.');
  // a closed or archived period is read from its snapshot (the results as they were frozen)
  const frozen = isFrozen(first) ? await frozenRows(first) : null;
  const rows = frozen
    ? frozen.rows.filter((r) => r.inPopulation).map((r) => ({ position: { pcode: r.pcode }, result: r.breakdown ? { breakdown: r.breakdown, totalScore: r.totalScore, totalPct: r.totalPct, grade: r.grade, salaryMin: r.salaryMin, salaryMid: r.salaryMid, salaryMax: r.salaryMax } : null }))
    : await loadResults(first);
  let compared = 0;
  const diffs: string[] = [];
  const check = (pcode: string, what: string, stored: string | number | null | undefined, expected: number) => {
    const actual = stored === null || stored === undefined ? null : Number(stored);
    compared++;
    if (actual !== expected) diffs.push(`${pcode} ${what}: system ${actual} vs Excel ${expected}`);
  };
  for (const row of rows) {
    const e = legacy.expected.rows.get(row.position.pcode);
    if (!e || !row.result) { diffs.push(`${row.position.pcode}: missing in ${e ? 'database results' : 'workbook'}`); continue; }
    // intermediate values from the stored calculation breakdown
    const nodes = new Map<string, BreakdownNode>();
    const walk = (n: BreakdownNode) => { nodes.set(n.code, n); n.children?.forEach(walk); };
    walk(JSON.parse(row.result.breakdown));
    for (const m of FACTOR_MAP) {
      const node = nodes.get(m.code);
      if (m.indicator) check(row.position.pcode, `coefficient ${m.code}`, node?.coefficient, e.coefficients[m.code]);
      if (m.pctCol) check(row.position.pcode, `% ${m.code}`, node?.pct, e.pct[m.code]);
      if (m.pointsCol) check(row.position.pcode, `points ${m.code}`, node?.points, e.points[m.code]);
    }
    check(row.position.pcode, 'total', row.result.totalScore, e.total);
    check(row.position.pcode, 'total %', row.result.totalPct, e.totalPct);
    check(row.position.pcode, 'grade', row.result.grade, e.grade);
    check(row.position.pcode, 'salary min', row.result.salaryMin, e.salaryMin);
    check(row.position.pcode, 'salary mid', row.result.salaryMid, e.salaryMid);
    check(row.position.pcode, 'salary max', row.result.salaryMax, e.salaryMax);
  }
  const version = await db.modelVersion.findUnique({ where: { id: first.modelVersionId! } });
  console.log(`Model "${version?.name}" · period "${first.name}"${frozen ? ` (${first.status.toLowerCase()}, snapshot ${frozen.snapshot.closeNo})` : ''}: ${rows.length} positions, ${compared} stored values compared with Excel, ${diffs.length} differences.`);
  diffs.slice(0, 20).forEach((d) => console.log('  ' + d));
  if (diffs.length || rows.length !== legacy.positions.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
