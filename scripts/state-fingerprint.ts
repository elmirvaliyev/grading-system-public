// Prints fingerprints of the grading methodology and of the stored grading results (read-only).
// Run it before and after a change that must not touch them and compare the two lines.
//
//   npx tsx scripts/state-fingerprint.ts

import { createHash } from 'node:crypto';
import { db } from '@/server/db';

const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

async function main() {
  const versions = await db.modelVersion.findMany({ orderBy: { id: 'asc' } });
  const methodology = [
    versions.map((v) => [v.id, v.name, v.status, v.gradeMethod, v.salaryMethod]),
    await db.factor.findMany({ orderBy: { id: 'asc' }, select: { id: true, modelVersionId: true, code: true, name: true, parentCode: true, weight: true, calcOrder: true, active: true, sourceType: true, attributeKey: true, formula: true } }),
    await db.factorOption.findMany({ orderBy: { id: 'asc' }, select: { id: true, factorId: true, label: true, coefficient: true, active: true } }),
    await db.parameter.findMany({ orderBy: { id: 'asc' }, select: { id: true, modelVersionId: true, code: true, value: true, active: true } }),
    await db.formula.findMany({ orderBy: { id: 'asc' }, select: { id: true, modelVersionId: true, code: true, expression: true, sortOrder: true } }),
    await db.gradeBoundary.findMany({ orderBy: { id: 'asc' } }), await db.salaryRange.findMany({ orderBy: { id: 'asc' } }),
  ];
  const results = await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' }, select: { assessmentId: true, totalScore: true, totalPct: true, grade: true, salaryMin: true, salaryMid: true, salaryMax: true, breakdown: true } });
  const active = versions.find((v) => v.status === 'ACTIVE');
  console.log(`active model: ${active ? `#${active.id} ${active.name}` : 'none'} | versions: ${versions.map((v) => `${v.id}:${v.status}`).join(', ')}`);
  console.log(`methodology ${sha(methodology)} | results ${sha(results)} (${results.length} stored results) | positions ${await db.position.count()} | assessments ${await db.assessment.count()}`);
}

main().catch((e) => { console.error(e.message); process.exit(1); }).finally(() => db.$disconnect());
