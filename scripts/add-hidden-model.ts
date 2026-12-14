// Names the active Excel model clearly and adds the hidden "Calculation parameters" methodology
// as a DRAFT version. Safe to re-run. Verifies that production results are untouched.

import { getActivePeriod } from '@/server/periods';
import { legacyWorkbookPath } from '@/server/excel/workbook-path';
import { db } from '@/server/db';
import { audit } from '@/server/audit';
import { loadModel, modelProblems } from '@/server/model-repo';
import { simulate } from '@/server/evaluation';
import { compareResults } from '@/engine/engine';
import { createHiddenParametersDraft, CURRENT_MODEL_NAME, HIDDEN_MODEL_NAME } from '@/server/excel/hidden-model';

const user = { name: 'System (Excel migration)' };
const fingerprint = async (versionId: number) =>
  (await db.assessmentResult.findMany({ where: { assessment: { modelVersionId: versionId } }, orderBy: { assessmentId: 'asc' } }))
    .map((r) => `${r.assessmentId}|${r.totalScore}|${r.grade}|${r.salaryMin}|${r.salaryMid}|${r.salaryMax}|${r.breakdown}`).join('\n');

async function main() {
  const active = await db.modelVersion.findFirst({ where: { status: 'ACTIVE' } });
  if (!active) throw new Error('No active model version.');
  const before = await fingerprint(active.id);

  if (active.name !== CURRENT_MODEL_NAME) {
    // the name is a label, not a rule; results are unaffected
    await db.modelVersion.update({ where: { id: active.id }, data: { name: CURRENT_MODEL_NAME } });
    await audit(user, { action: 'UPDATE', entity: 'Model version', entityLabel: CURRENT_MODEL_NAME, field: 'name', oldValue: active.name, newValue: CURRENT_MODEL_NAME, modelVersionId: active.id });
    console.log(`Active version renamed: "${active.name}" → "${CURRENT_MODEL_NAME}"`);
  }

  const workbook = legacyWorkbookPath();
  const res = await createHiddenParametersDraft(workbook, active.id, user);
  console.log(res.created ? `Draft created: "${HIDDEN_MODEL_NAME}" (id ${res.id})` : `Draft already exists (id ${res.id})`);
  res.changes.forEach((c) => console.log('  ' + c));

  const draft = await db.modelVersion.findUniqueOrThrow({ where: { id: res.id } });
  const model = await loadModel(res.id);
  console.log(`\nStatus of hidden model: ${draft.status}; problems: ${modelProblems(model).join('; ') || 'none'}`);
  for (const g of model.factors.filter((f) => f.kind === 'GROUP')) {
    const sum = model.factors.filter((f) => f.parentCode === g.code && f.active).reduce((s, f) => s + f.weight, 0);
    if (Math.abs(sum - 1) > 1e-9) console.log(`  WARNING weights under "${g.name}" sum to ${sum}`);
  }

  // What-If comparison (nothing saved)
  const period = await getActivePeriod();
  if (!period) throw new Error('No active evaluation period.');
  const base = await simulate(await loadModel(active.id), period);
  const alt = await simulate(model, period);
  const cmp = compareResults(base.inputs, base.out, alt.out);
  console.log(`\nWhat-If, ${cmp.positions} positions: ${cmp.changed} change grade (${cmp.up} up, ${cmp.down} down); highest score ${base.out.maxScore} → ${alt.out.maxScore}; budget at midpoint ${cmp.budgetBefore.mid.toFixed(2)} → ${cmp.budgetAfter.mid.toFixed(2)}`);

  const stillActive = await db.modelVersion.findMany({ where: { status: 'ACTIVE' } });
  const untouched = (await fingerprint(active.id)) === before;
  const draftAssessments = await db.assessment.count({ where: { modelVersionId: res.id } });
  console.log(`\nActive version: ${stillActive.map((v) => v.name).join(', ')}`);
  console.log(`Production results unchanged: ${untouched}; assessments stored under the draft: ${draftAssessments}`);
  if (!untouched || stillActive.length !== 1 || stillActive[0].id !== active.id || draft.status !== 'DRAFT' || draftAssessments !== 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
