'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { db, dec, decOrNull } from '@/server/db';
import { authorize, ORG_WIDE, permit } from '@/server/auth';
import { CORE_POSITIONS, moduleRes } from '@/platform/permissions';
import { audit, diffEntries, type AuditEntry } from '@/server/audit';
import { getActiveVersion, loadModel, RuleError } from '@/server/model-repo';
import { loadPopulation, positionInclude, recalculate, toPositionInput } from '@/server/evaluation';
import { getActivePeriod, requireActivePeriod } from '@/server/periods';
import { checkUnitChain, loadChainUnits, type UnitChain } from '@/core/position-rules';
import { checkRefChoice, KEEP_UNLINKED, loadRef, parseRefId, refKey } from '@/core/reference-rules';
import { issuePcode, isIssued, looksAutomatic } from '@/core/position-codes';
import { budgetByUnit, evaluatePopulation } from '@/engine/engine';
import { fold } from '@/engine/expression';
import type { BreakdownNode, ModelDefinition, PositionAttribute } from '@/engine/types';
import { activeAttributesRead, GRADING_ACK, recalcAfterChange } from '@/server/recalc-guard';
import { flag, InputError, int, optionalNumber, required, run, text, type ActionResult } from './helpers';

/** The engine attribute behind each compared field of a position (src/core/grading-attributes.ts). */
const SCORED_ATTRIBUTE: Record<string, PositionAttribute> = {
  unit1Name: 'unit1_name', unit1Type: 'unit1_type', unit2Name: 'unit2_name', unit2Type: 'unit2_type', unit3Name: 'unit3_name', unit3Type: 'unit3_type',
  categoryL1: 'category_l1', categoryL2: 'category_l2', positionCategory: 'position_category', jobFamilyGroup: 'job_family_group', jobFamily: 'job_family',
};

const POSITION_TEXT_FIELDS = ['title', 'titleDetail', 'categoryL1', 'categoryL2', 'positionCategory', 'jobFamilyGroup', 'jobFamily'] as const;

/** The active evaluation period and its methodology version (answers are written there only). */
async function requireActive() {
  const period = await requireActivePeriod();
  return { id: period.modelVersionId, period };
}

/** Answers posted by the browser are checked against the model's option lists on the server. */
function readAnswers(model: ModelDefinition, fd: FormData, strict: boolean): Record<string, string | null> {
  const answers: Record<string, string | null> = {};
  for (const f of model.factors) {
    if (f.kind !== 'INDICATOR' || f.sourceType !== 'ANSWER' || !f.active) continue;
    const v = String(fd.get(`answer_${f.code}`) ?? '');
    if (v === '') { answers[f.code] = null; continue; }
    if (strict && !f.options.some((o) => o.active && fold(o.label) === fold(v))) throw new InputError(`"${v}" is not a valid option for ${f.name}.`);
    answers[f.code] = v;
  }
  return answers;
}

export async function savePositionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  let createdId: number | null = null;
  const res = await run(async () => {
    const user = await authorize('ADMIN', 'HR');
    const id = text(fd, 'id') ? Number(text(fd, 'id')) : null;
    // the position itself is Core HR master data (B1); grading-relevant changes are checked below
    await permit(CORE_POSITIONS, id ? 'EDIT' : 'CREATE', 'core');
    // PCODE (B4.5): a new position gets it automatically, in the saving transaction below — never from the
    // form. An existing code issued automatically is never edited; an older code typed by hand still may be.
    const typedPcode = id ? text(fd, 'pcode') : '';
    const externalRef = text(fd, 'externalRef') || null;
    if (externalRef && externalRef.length > 100) throw new InputError('The external key may have up to 100 characters.');
    const headcount = int(fd, 'headcount', 'Headcount');
    if (headcount < 0) throw new InputError('Headcount cannot be negative.');
    const currentBudget = optionalNumber(fd, 'currentBudget', 'Current budget') ?? 0;
    const marketMin = optionalNumber(fd, 'marketMin', 'Market min'), marketMax = optionalNumber(fd, 'marketMax', 'Market max');
    // structure: ids of EXISTING units only (B2) — never created here; anything else is refused
    const unitId = (k: string) => { const v = text(fd, k); if (v === '') return null; if (!/^\d+$/.test(v)) throw new InputError('Organisational unit not found — import or create the unit first'); return Number(v); };
    const chain: UnitChain = { unit1Id: unitId('unit1Id'), unit2Id: unitId('unit2Id'), unit3Id: unitId('unit3Id') };
    // positionCategory and jobFamily are set below from the chosen entries (the posted text is ignored)
    const fields = Object.fromEntries(POSITION_TEXT_FIELDS.map((k) => [k, text(fd, k)])) as Record<(typeof POSITION_TEXT_FIELDS)[number], string>;
    if (!fields.title) throw new InputError('Position title is required.');
    // core master-data fields (not read by the grading engine)
    const titleEn = text(fd, 'titleEn') || null;
    const approvedHeadcount = text(fd, 'approvedHeadcount') === '' ? null : int(fd, 'approvedHeadcount', 'Approved headcount');
    if (approvedHeadcount !== null && approvedHeadcount < 0) throw new InputError('Approved headcount cannot be negative.');
    const reportsToId = text(fd, 'reportsToId') ? Number(text(fd, 'reportsToId')) : null;
    if (reportsToId !== null) {
      const boss = await db.position.findUnique({ where: { id: reportsToId } });
      if (!boss || boss.companyId !== (user.companyId ?? 1)) throw new InputError('The position it reports to was not found.');
      if (reportsToId === id) throw new InputError('A position cannot report to itself.');
    }

    let recalcFor: string | null = null;
    await db.$transaction(async (tx) => {
      const before = id ? await tx.position.findUnique({ where: { id }, include: { unit1: true, unit2: true, unit3: true } }) : null;
      if (id && !before) throw new InputError('Position not found.');
      const issued = before ? await isIssued(tx, before.id) : false;
      let pcode = before?.pcode ?? '';
      if (before && !issued && typedPcode !== before.pcode) {
        if (!typedPcode) throw new InputError('Pcode is required.');
        if (looksAutomatic(typedPcode)) throw new InputError('A code of the automatic form (13 digits) is issued only by the system.');
        if (await tx.positionCodeLedger.findFirst({ where: { companyId: before.companyId, code: typedPcode } })) throw new InputError('This code was issued automatically before and is not used again.');
        pcode = typedPcode;
      }
      const chainUnits = await loadChainUnits(tx, chain);
      const current: UnitChain | null = before ? { unit1Id: before.unit1Id, unit2Id: before.unit2Id, unit3Id: before.unit3Id } : null;
      const checked = checkUnitChain(chain, chainUnits, before?.companyId ?? user.companyId ?? 1, current);
      if (!checked.ok) throw new InputError(checked.problem === 'REQUIRED' ? 'Choose the structure (Structure 1).' : checked.reason);
      const units = { ...checked.chain, orgUnitId: checked.orgUnitId };
      // the code says where the position sits: moving it means a new code with history — not available yet
      if (before && issued && (before.unit1Id !== units.unit1Id || before.unit2Id !== units.unit2Id || before.unit3Id !== units.unit3Id)) {
        throw new RuleError('This position has an automatic PCODE that belongs to its unit. Moving it to another unit (a new code, the old one kept in the history) is not available yet.');
      }
      // job family and category: EXISTING entries only, chosen by id (B4.1) — never created here
      const companyId = before?.companyId ?? user.companyId ?? 1;
      if (externalRef && (await tx.position.findFirst({ where: { companyId, externalRef, NOT: before ? { id: before.id } : undefined }, select: { id: true } }))) throw new InputError('Another position already has this external key.');
      const pickRef = async (kind: 'family' | 'category', field: string, was: { id: number | null; text: string } | null) => {
        const raw = text(fd, field);
        if (raw === KEEP_UNLINKED && was && was.id === null) return { id: null, text: was.text };
        const parsed = parseRefId(kind, raw);
        if (parsed !== null && typeof parsed === 'object') throw new InputError(parsed.ok ? 'Invalid value.' : parsed.reason);
        const r = checkRefChoice(kind, parsed, await loadRef(tx, kind, parsed), companyId, was?.id ?? null);
        if (!r.ok) throw new InputError(r.reason);
        return { id: r.row?.id ?? null, text: r.row ? refKey(kind, r.row) : '' };
      };
      const family = await pickRef('family', 'jobFamilyId', before ? { id: before.jobFamilyId, text: before.jobFamily } : null);
      const category = await pickRef('category', 'jobCategoryId', before ? { id: before.jobCategoryId, text: before.positionCategory } : null);
      fields.jobFamily = family.text;
      fields.positionCategory = category.text;
      // names and types of the chosen units: what grading reads, and what the audit shows
      const named = await tx.orgUnit.findMany({ where: { id: { in: [chain.unit1Id, chain.unit2Id, chain.unit3Id].filter((x): x is number => x !== null) } }, select: { id: true, name: true, type: true } });
      const nm = (id: number | null) => named.find((u) => u.id === id);
      const path = {
        unit1Name: nm(chain.unit1Id)?.name ?? '', unit1Type: nm(chain.unit1Id)?.type ?? '', unit2Name: nm(chain.unit2Id)?.name ?? '', unit2Type: nm(chain.unit2Id)?.type ?? '',
        unit3Name: nm(chain.unit3Id)?.name ?? '', unit3Type: nm(chain.unit3Id)?.type ?? '',
      };
      const data = { pcode, externalRef, ...fields, jobFamilyId: family.id, jobCategoryId: category.id, titleEn, approvedHeadcount, reportsToId, headcount, currentBudget: dec(currentBudget), marketMin: decOrNull(marketMin), marketMax: decOrNull(marketMax), active: flag(fd, 'active'), ...units };
      const flat = { pcode, externalRef, ...fields, titleEn, approvedHeadcount, reportsToId, headcount, currentBudget: dec(currentBudget), marketMin: decOrNull(marketMin), marketMax: decOrNull(marketMax), active: data.active, ...path };
      if (before) {
        // a scored attribute or the active flag of an evaluated position moves grading results:
        // that also needs the grading EDIT permission (the transaction is rolled back otherwise)
        const old = {
          unit1Name: before.unit1?.name ?? '', unit1Type: before.unit1?.type ?? '', unit2Name: before.unit2?.name ?? '', unit2Type: before.unit2?.type ?? '',
          unit3Name: before.unit3?.name ?? '', unit3Type: before.unit3?.type ?? '', categoryL1: before.categoryL1, categoryL2: before.categoryL2,
          positionCategory: before.positionCategory, jobFamilyGroup: before.jobFamilyGroup, jobFamily: before.jobFamily, active: before.active,
        };
        const now: typeof old = { ...path, categoryL1: fields.categoryL1, categoryL2: fields.categoryL2, positionCategory: fields.positionCategory, jobFamilyGroup: fields.jobFamilyGroup, jobFamily: fields.jobFamily, active: data.active };
        const changedKeys = (Object.keys(old) as (keyof typeof old)[]).filter((k) => old[k] !== now[k]);
        const gradingChange = changedKeys.length > 0;
        const period = await getActivePeriod(tx);
        const evaluated = period ? await tx.assessment.count({ where: { positionId: before.id, periodId: period.id } }) : 0;
        if (gradingChange && evaluated) await permit(moduleRes('grading'), 'EDIT');
        // the population of the active period: its COMPLETED assessments of active positions. Only a change
        // of an attribute its methodology reads (or of the active flag) moves a result
        const read = await activeAttributesRead(tx);
        const inPopulation = period ? await tx.assessment.count({ where: { positionId: before.id, periodId: period.id, status: 'COMPLETED' } }) : 0;
        recalcFor = inPopulation > 0 && changedKeys.some((k) => k === 'active' || read.has(SCORED_ATTRIBUTE[k])) ? pcode : null;
        await tx.position.update({ where: { id: before.id }, data });
        const auditOld = {
          ...before, unit1Name: before.unit1?.name ?? '', unit1Type: before.unit1?.type ?? '', unit2Name: before.unit2?.name ?? '',
          unit2Type: before.unit2?.type ?? '', unit3Name: before.unit3?.name ?? '', unit3Type: before.unit3?.type ?? '',
        };
        await audit(user, diffEntries('Position', pcode, auditOld as unknown as Record<string, unknown>, flat), tx);
      } else {
        const last = await tx.position.aggregate({ _max: { rowNo: true } });
        // the code is issued here, under the counter's lock; a refusal (not mapped, numbers used up) undoes the save
        const r = await issuePcode(tx, { companyId, orgUnitId: units.orgUnitId, source: 'FORM' }, user, (code) => tx.position.create({ data: { ...data, companyId, pcode: code, rowNo: (last._max.rowNo ?? 0) + 1 } }));
        createdId = r.positionId;
        const issuedCode = r.code;
        await audit(user, { action: 'CREATE', entity: 'Position', entityLabel: issuedCode, entityId: String(createdId), field: 'pcode', newValue: `${issuedCode} · ${fields.title}` }, tx);
      }
      // position attributes feed the score, and the population affects every grade: recalculated with the
      // approval of the effect (src/server/recalc-guard.ts). A new position has no assessment yet, so it
      // moves nothing; neither does a change the methodology does not read (title, headcount, budget…)
      if (recalcFor) await recalcAfterChange(tx, flag(fd, GRADING_ACK), user, `Position ${recalcFor}`);
    }, { timeout: 60000 });
    revalidatePath('/', 'layout');
    return 'Position saved';
  });
  if (res.ok && createdId) redirect(`/positions/${createdId}`);
  return res;
}

export async function saveEvaluationAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN', 'HR');
    await permit(moduleRes('grading'), 'EDIT');
    const version = await requireActive();
    const positionId = Number(text(fd, 'positionId'));
    const position = await db.position.findUnique({ where: { id: positionId } });
    if (!position) throw new InputError('Position not found.');
    const model = await loadModel(version.id);
    const answers = readAnswers(model, fd, true);
    const names = new Map(model.factors.map((f) => [f.code, f.name]));

    const summary = await db.$transaction(async (tx) => {
      const assessment = await tx.assessment.upsert({
        where: { periodId_positionId: { periodId: version.period.id, positionId } },
        create: { positionId, periodId: version.period.id, modelVersionId: version.id, createdBy: user.name, status: 'COMPLETED' },
        // saving the form confirms the answers (an assessment copied into the period is a draft until then)
        update: { note: text(fd, 'note') || null, status: 'COMPLETED' },
        include: { inputs: true, result: true },
      });
      const old = new Map(assessment.inputs.map((i) => [i.factorCode, i.value]));
      const entries: AuditEntry[] = [];
      for (const [factorCode, value] of Object.entries(answers)) {
        if ((old.get(factorCode) ?? null) === value) continue;
        entries.push({ action: old.has(factorCode) ? 'UPDATE' : 'CREATE', entity: 'Assessment', entityLabel: position.pcode, field: names.get(factorCode) ?? factorCode, oldValue: old.get(factorCode) ?? null, newValue: value, modelVersionId: version.id });
        await tx.assessmentInput.upsert({
          where: { assessmentId_factorCode: { assessmentId: assessment.id, factorCode } },
          create: { assessmentId: assessment.id, factorCode, value },
          update: { value },
        });
      }
      const gradeBefore = assessment.result?.grade ?? null;
      const calc = await recalculate(version.period, tx);
      const mine = calc.out.results.find((r) => r.key === position.pcode);
      if (mine && gradeBefore !== mine.grade) entries.push({ action: 'RESULT', entity: 'Assessment', entityLabel: position.pcode, field: 'Grade', oldValue: gradeBefore, newValue: mine.grade, modelVersionId: version.id });
      await audit(user, entries, tx);
      return { mine, othersUpdated: Math.max(0, calc.updated - 1) };
    }, { timeout: 60000 });
    revalidatePath('/', 'layout');
    const g = summary.mine;
    return `Saved. Score ${g?.total.toFixed(2)}, grade ${g?.grade ?? '—'}.${summary.othersUpdated ? ` ${summary.othersUpdated} other position(s) were re-graded because the population changed.` : ''}`;
  });
}

export interface PreviewData {
  before: { total: number; grade: number | null; salaryMin: number | null; salaryMid: number | null; salaryMax: number | null } | null;
  after: { total: number; pct: number; grade: number | null; salaryMin: number | null; salaryMid: number | null; salaryMax: number | null; breakdown: BreakdownNode; warnings: string[] };
  headcount: number;
  /** other positions whose grade would change because the population maximum moved */
  othersChanged: number;
  budgetMidBefore: number;
  budgetMidAfter: number;
  maxScoreBefore: number;
  maxScoreAfter: number;
}

/** What-if for one position: evaluates the given answers against the whole population. Nothing is saved. */
export async function previewEvaluationAction(_: ActionResult<PreviewData>, fd: FormData): Promise<ActionResult<PreviewData>> {
  return run(async () => {
    // the preview evaluates the whole organisation, so it is closed to structure-restricted users
    await authorize(...ORG_WIDE);
    await permit(moduleRes('grading'), 'VIEW');
    const version = await requireActive();
    const positionId = Number(text(fd, 'positionId'));
    const position = await db.position.findUnique({ where: { id: positionId }, include: positionInclude });
    if (!position) throw new InputError('Position not found.');
    const model = await loadModel(version.id);
    const answers = readAnswers(model, fd, false);
    const population = await loadPopulation(version.period);
    const inputs = population.map((p) => p.input);
    const baseline = evaluatePopulation(model, inputs);

    const scenario = toPositionInput(position, answers);
    const idx = inputs.findIndex((i) => i.key === position.pcode);
    const changed = [...inputs];
    if (idx === -1) changed.push(scenario); else changed[idx] = scenario;
    const out = evaluatePopulation(model, changed);

    const mine = out.results.find((r) => r.key === position.pcode)!;
    const old = idx === -1 ? null : baseline.results[idx];
    const beforeGrades = new Map(baseline.results.map((r) => [r.key, r.grade]));
    const othersChanged = out.results.filter((r) => r.key !== position.pcode && beforeGrades.get(r.key) !== r.grade).length;
    return {
      ok: 'Preview calculated — nothing was saved',
      data: {
        before: old && { total: old.total, grade: old.grade, salaryMin: old.salaryMin, salaryMid: old.salaryMid, salaryMax: old.salaryMax },
        after: { total: mine.total, pct: mine.pct, grade: mine.grade, salaryMin: mine.salaryMin, salaryMid: mine.salaryMid, salaryMax: mine.salaryMax, breakdown: mine.breakdown, warnings: mine.warnings },
        headcount: position.headcount,
        othersChanged,
        budgetMidBefore: budgetByUnit(inputs, baseline.results).total.mid,
        budgetMidAfter: budgetByUnit(changed, out.results).total.mid,
        maxScoreBefore: baseline.maxScore,
        maxScoreAfter: out.maxScore,
      },
    };
  });
}
