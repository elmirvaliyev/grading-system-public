'use server';

// Admin Panel mutations. Every action: (1) checks the ADMIN role on the server, (2) refuses to
// touch a version that is not a draft, (3) writes an audit entry per changed value.

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { ForbiddenError } from '@/server/auth';
import { db, dec } from '@/server/db';
import { authorize, hashPassword } from '@/server/auth';
import { audit, diffEntries } from '@/server/audit';
import { assertDraft, cloneVersion, getActiveVersion, loadModel, RuleError } from '@/server/model-repo';
import { activateVersion, deactivateVersion, simulate } from '@/server/evaluation';
import { allowedFormulaVars, REQUIRED_FORMULAS } from '@/engine/engine';
import { validate } from '@/engine/expression';
import { POSITION_ATTRIBUTES } from '@/engine/types';
import { code, flag, InputError, int, number, parseNumber, raw, required, run, text, type ActionResult } from './helpers';
import { latestEvaluatedPeriod } from '@/server/periods';

const admin = () => authorize('ADMIN');
const versionOf = (fd: FormData) => Number(text(fd, 'versionId'));
const done = (msg = 'Saved') => { revalidatePath('/', 'layout'); return msg; };

// ---- versions ---------------------------------------------------------------------------------

export async function cloneVersionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  let id = 0;
  const res = await run(async () => {
    const user = await admin();
    id = await cloneVersion(Number(text(fd, 'sourceId')), required(fd, 'name', 'Name'), user);
    return done('Draft created');
  });
  if (res.ok) redirect(`/admin/models/${id}`);
  return res;
}

export async function updateVersionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const before = await assertDraft(versionOf(fd));
    const gradeMethod = text(fd, 'gradeMethod'), salaryMethod = text(fd, 'salaryMethod');
    if (!['FORMULA', 'FIXED'].includes(gradeMethod) || !['FORMULA', 'MANUAL'].includes(salaryMethod)) throw new InputError('Unknown method.');
    const after = { name: required(fd, 'name', 'Name'), notes: text(fd, 'notes') || null, gradeMethod, salaryMethod };
    await db.modelVersion.update({ where: { id: before.id }, data: after });
    await audit(user, diffEntries('Model version', before.name, before, after, before.id));
    return done();
  });
}

export async function activateVersionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const date = new Date(required(fd, 'effectiveFrom', 'Effective from'));
    if (Number.isNaN(date.getTime())) throw new InputError('Effective date is not valid.');
    const res = await activateVersion(versionOf(fd), date, user);
    return done(`Activated. ${res.positions} positions were re-evaluated under the new rules; earlier results are kept under the previous version.`);
  });
}

export async function deactivateVersionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    await deactivateVersion(versionOf(fd), await admin());
    return done('Version deactivated. No model is active until another version is activated.');
  });
}

export async function deleteDraftAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  const res = await run(async () => {
    const user = await admin();
    const v = await assertDraft(versionOf(fd));
    await db.modelVersion.delete({ where: { id: v.id } });
    await audit(user, { action: 'DELETE', entity: 'Model version', entityLabel: v.name });
    return done('Draft deleted');
  });
  if (res.ok) redirect('/admin');
  return res;
}

// ---- factors and indicators -------------------------------------------------------------------

async function checkIndicatorFormula(versionId: number, formula: string) {
  const model = await loadModel(versionId);
  const problems = validate(formula, [...POSITION_ATTRIBUTES, ...model.parameters.map((p) => p.code)], ['COEF']);
  if (problems.length) throw new InputError(`Formula: ${problems.join('; ')}`);
}

export async function saveFactorAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const id = text(fd, 'id') ? Number(text(fd, 'id')) : null;
    const kind = text(fd, 'kind') === 'INDICATOR' ? 'INDICATOR' : 'GROUP';
    const weight = number(fd, 'weight', 'Weight');
    if (weight < 0) throw new InputError('Weight cannot be negative.');
    const sourceType = kind === 'INDICATOR' ? text(fd, 'sourceType') || 'ANSWER' : null;
    if (sourceType && !['ANSWER', 'ATTRIBUTE', 'FORMULA'].includes(sourceType)) throw new InputError('Unknown source.');
    const attributeKey = sourceType === 'ATTRIBUTE' ? text(fd, 'attributeKey') : null;
    if (sourceType === 'ATTRIBUTE' && !(POSITION_ATTRIBUTES as readonly string[]).includes(attributeKey ?? '')) throw new InputError('Choose the position attribute this indicator reads.');
    const formula = sourceType === 'FORMULA' ? raw(fd, 'formula').trim() : null;
    if (sourceType === 'FORMULA') await checkIndicatorFormula(version.id, formula ?? '');

    const parentCode = text(fd, 'parentCode') || null;
    const before = id ? await db.factor.findFirst({ where: { id, modelVersionId: version.id } }) : null;
    if (id && !before) throw new InputError('Factor not found.');
    const selfCode = before?.code ?? code(fd, 'code');
    if (parentCode) {
      const all = await db.factor.findMany({ where: { modelVersionId: version.id } });
      const parent = all.find((f) => f.code === parentCode);
      if (!parent || parent.kind !== 'GROUP') throw new InputError('The parent must be an existing group.');
      // walking up from the parent must never reach the factor itself
      for (let c: string | null = parentCode; c; c = all.find((f) => f.code === c)?.parentCode ?? null) {
        if (c === selfCode) throw new InputError('A factor cannot be placed under itself.');
      }
    } else if (before?.parentCode !== null || !before) {
      throw new InputError('Choose a parent group. Only the root factor has no parent.');
    }
    const after = {
      name: required(fd, 'name', 'Name'), parentCode, kind, weight: dec(weight), calcOrder: int(fd, 'calcOrder', 'Calculation order'),
      sortOrder: int(fd, 'sortOrder', 'Display order'), active: flag(fd, 'active'), sourceType, attributeKey, formula, description: text(fd, 'description') || null,
      nameAz: text(fd, 'nameAz') || null, nameEn: text(fd, 'nameEn') || null,
    };
    if (before) {
      await db.factor.update({ where: { id: before.id }, data: after });
      await audit(user, diffEntries('Factor', after.name, before, after, version.id));
    } else {
      await db.factor.create({ data: { ...after, code: selfCode, modelVersionId: version.id } });
      await audit(user, { action: 'CREATE', entity: 'Factor', entityLabel: after.name, newValue: `${kind}, weight ${weight}`, modelVersionId: version.id });
    }
    return done();
  });
}

export async function deleteFactorAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const f = await db.factor.findFirst({ where: { id: Number(text(fd, 'id')), modelVersionId: version.id } });
    if (!f) throw new InputError('Factor not found.');
    if (f.parentCode === null) throw new InputError('The root factor cannot be deleted.');
    if (await db.factor.count({ where: { modelVersionId: version.id, parentCode: f.code } })) throw new InputError('Move or delete the child factors first.');
    await db.factor.delete({ where: { id: f.id } });
    await audit(user, { action: 'DELETE', entity: 'Factor', entityLabel: f.name, oldValue: `weight ${f.weight}`, modelVersionId: version.id });
    return done('Deleted');
  });
}

export async function saveOptionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const factor = await db.factor.findFirst({ where: { id: Number(text(fd, 'factorId')), modelVersionId: version.id } });
    if (!factor) throw new InputError('Indicator not found.');
    const id = text(fd, 'id') ? Number(text(fd, 'id')) : null;
    // labels are matched exactly against stored answers, so surrounding spaces are preserved
    const label = raw(fd, 'label');
    if (!label.trim()) throw new InputError('Label is required.');
    const after = {
      label, coefficient: dec(number(fd, 'coefficient', 'Coefficient')), groupCode: text(fd, 'groupCode') || null,
      description: text(fd, 'description') || null, sortOrder: int(fd, 'sortOrder', 'Order'), active: flag(fd, 'active'),
      labelAz: text(fd, 'labelAz') || null, labelEn: text(fd, 'labelEn') || null,
    };
    const entity = `Option · ${factor.name}`;
    if (id) {
      const before = await db.factorOption.findFirst({ where: { id, factorId: factor.id } });
      if (!before) throw new InputError('Option not found.');
      await db.factorOption.update({ where: { id }, data: after });
      await audit(user, diffEntries(entity, before.label, before, after, version.id));
    } else {
      await db.factorOption.create({ data: { ...after, factorId: factor.id } });
      await audit(user, { action: 'CREATE', entity, entityLabel: label, newValue: after.coefficient, modelVersionId: version.id });
    }
    return done();
  });
}

export async function deleteOptionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const o = await db.factorOption.findFirst({ where: { id: Number(text(fd, 'id')), factor: { modelVersionId: version.id } }, include: { factor: true } });
    if (!o) throw new InputError('Option not found.');
    await db.factorOption.delete({ where: { id: o.id } });
    await audit(user, { action: 'DELETE', entity: `Option · ${o.factor.name}`, entityLabel: o.label, oldValue: o.coefficient, modelVersionId: version.id });
    return done('Deleted');
  });
}

// ---- parameters and formulas ------------------------------------------------------------------

export async function saveParameterAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const id = text(fd, 'id') ? Number(text(fd, 'id')) : null;
    const type = text(fd, 'type') || 'number';
    if (!['number', 'percent', 'integer', 'text'].includes(type)) throw new InputError('Unknown type.');
    let value = text(fd, 'value');
    if (type !== 'text') {
      const n = parseNumber(value, 'Value');
      if (type === 'integer' && !Number.isInteger(n)) throw new InputError('Value must be a whole number.');
      value = String(n);
    }
    const after = { name: required(fd, 'name', 'Name'), value, type, usedBy: text(fd, 'usedBy') || null, description: text(fd, 'description') || null, active: flag(fd, 'active'), nameAz: text(fd, 'nameAz') || null, nameEn: text(fd, 'nameEn') || null };
    if (id) {
      const before = await db.parameter.findFirst({ where: { id, modelVersionId: version.id } });
      if (!before) throw new InputError('Parameter not found.');
      await db.parameter.update({ where: { id }, data: after });
      await audit(user, diffEntries('Parameter', after.name, before, after, version.id));
    } else {
      await db.parameter.create({ data: { ...after, code: code(fd, 'code'), modelVersionId: version.id } });
      await audit(user, { action: 'CREATE', entity: 'Parameter', entityLabel: after.name, newValue: value, modelVersionId: version.id });
    }
    return done();
  });
}

export async function saveFormulaAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const id = text(fd, 'id') ? Number(text(fd, 'id')) : null;
    const before = id ? await db.formula.findFirst({ where: { id, modelVersionId: version.id } }) : null;
    if (id && !before) throw new InputError('Formula not found.');
    const fcode = before?.code ?? code(fd, 'code');
    const after = { name: required(fd, 'name', 'Name'), expression: raw(fd, 'expression').trim(), sortOrder: int(fd, 'sortOrder', 'Order'), description: text(fd, 'description') || null, nameAz: text(fd, 'nameAz') || null, nameEn: text(fd, 'nameEn') || null };
    // validate against the model as it would look after this save
    const model = await loadModel(version.id);
    model.formulas = [...model.formulas.filter((f) => f.code !== fcode), { code: fcode, name: after.name, expression: after.expression, sortOrder: after.sortOrder, description: after.description }];
    const problems = validate(after.expression, allowedFormulaVars(model, fcode));
    if (problems.length) throw new InputError(`${problems.join('; ')}. A formula may use: g, max_score, parameters, columns placed before it, and prev_<column>.`);
    if (before) {
      await db.formula.update({ where: { id: before.id }, data: after });
      await audit(user, diffEntries('Formula', fcode, before, after, version.id));
    } else {
      await db.formula.create({ data: { ...after, code: fcode, modelVersionId: version.id } });
      await audit(user, { action: 'CREATE', entity: 'Formula', entityLabel: fcode, newValue: after.expression, modelVersionId: version.id });
    }
    return done();
  });
}

export async function deleteFormulaAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const f = await db.formula.findFirst({ where: { id: Number(text(fd, 'id')), modelVersionId: version.id } });
    if (!f) throw new InputError('Formula not found.');
    if ((REQUIRED_FORMULAS as readonly string[]).includes(f.code)) throw new InputError(`"${f.code}" is required by the engine and cannot be deleted.`);
    const model = await loadModel(version.id);
    const users = model.formulas.filter((x) => x.code !== f.code && validate(x.expression, allowedFormulaVars({ ...model, formulas: model.formulas.filter((y) => y.code !== f.code) }, x.code)).length);
    if (users.length) throw new InputError(`Still used by: ${users.map((u) => u.code).join(', ')}.`);
    await db.formula.delete({ where: { id: f.id } });
    await audit(user, { action: 'DELETE', entity: 'Formula', entityLabel: f.code, oldValue: f.expression, modelVersionId: version.id });
    return done('Deleted');
  });
}

// ---- grade boundaries and salary ranges -------------------------------------------------------

function gradeRows(fd: FormData, fields: string[]): { grade: number; values: number[] }[] {
  const rows: { grade: number; values: number[] }[] = [];
  for (const g of fd.getAll('grade').map(String)) {
    if (g.trim() === '') continue;
    const grade = Number(g);
    if (!Number.isInteger(grade) || grade < 0) throw new InputError(`Grade "${g}" must be a whole number of 0 or more.`);
    if (rows.some((r) => r.grade === grade)) throw new InputError(`Grade ${grade} appears twice.`);
    rows.push({ grade, values: fields.map((f) => parseNumber(String(fd.get(`${f}_${g}`) ?? ''), `Grade ${grade} ${f}`)) });
  }
  return rows.sort((a, b) => a.grade - b.grade);
}

export async function saveBoundariesAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const rows = gradeRows(fd, ['minScore']);
    for (let i = 1; i < rows.length; i++) {
      if (rows[i].values[0] <= rows[i - 1].values[0]) throw new InputError(`Grade ${rows[i].grade} must start above grade ${rows[i - 1].grade}.`);
    }
    const before = new Map((await db.gradeBoundary.findMany({ where: { modelVersionId: version.id } })).map((b) => [b.grade, b.minScore]));
    await db.$transaction(async (tx) => {
      await tx.gradeBoundary.deleteMany({ where: { modelVersionId: version.id } });
      await tx.gradeBoundary.createMany({ data: rows.map((r) => ({ modelVersionId: version.id, grade: r.grade, minScore: dec(r.values[0]) })) });
      const entries = rows.filter((r) => before.get(r.grade) !== dec(r.values[0])).map((r) => ({
        action: before.has(r.grade) ? 'UPDATE' : 'CREATE', entity: 'Grade boundary', entityLabel: `Grade ${r.grade}`, field: 'Minimum score',
        oldValue: before.get(r.grade) ?? null, newValue: dec(r.values[0]), modelVersionId: version.id,
      }));
      for (const g of before.keys()) if (!rows.some((r) => r.grade === g)) entries.push({ action: 'DELETE', entity: 'Grade boundary', entityLabel: `Grade ${g}`, field: 'Minimum score', oldValue: before.get(g) ?? null, newValue: null as unknown as string, modelVersionId: version.id });
      await audit(user, entries, tx);
    });
    return done();
  });
}

export async function saveSalaryRangesAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const rows = gradeRows(fd, ['min', 'mid', 'max']);
    for (const r of rows) if (!(r.values[0] <= r.values[1] && r.values[1] <= r.values[2])) throw new InputError(`Grade ${r.grade}: minimum ≤ midpoint ≤ maximum is required.`);
    const before = new Map((await db.salaryRange.findMany({ where: { modelVersionId: version.id } })).map((s) => [s.grade, `${s.min} / ${s.mid} / ${s.max}`]));
    await db.$transaction(async (tx) => {
      await tx.salaryRange.deleteMany({ where: { modelVersionId: version.id } });
      await tx.salaryRange.createMany({ data: rows.map((r) => ({ modelVersionId: version.id, grade: r.grade, min: dec(r.values[0]), mid: dec(r.values[1]), max: dec(r.values[2]) })) });
      const entries = rows.map((r) => ({ r, now: r.values.map(dec).join(' / ') })).filter(({ r, now }) => before.get(r.grade) !== now).map(({ r, now }) => ({
        action: before.has(r.grade) ? 'UPDATE' : 'CREATE', entity: 'Salary range', entityLabel: `Grade ${r.grade}`, field: 'Min / mid / max', oldValue: before.get(r.grade) ?? null, newValue: now, modelVersionId: version.id,
      }));
      await audit(user, entries, tx);
    });
    return done();
  });
}

/**
 * Copies the thresholds (or salary ranges) the formulas currently produce for the evaluated
 * population into the fixed tables, and switches the draft to the fixed method.
 */
export async function freezeTableAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const what = text(fd, 'what');
    // the answers of the active period (or the most recent closed one) are the population of the table
    const source = await latestEvaluatedPeriod();
    if (!source) throw new RuleError('There are no evaluated positions to derive the table from.');
    const model = await loadModel(version.id);
    const { out } = await simulate({ ...model, gradeMethod: what === 'grades' ? 'FORMULA' : model.gradeMethod, salaryMethod: what === 'salary' ? 'FORMULA' : model.salaryMethod }, source);
    if (out.errors.length) throw new RuleError(out.errors.join('; '));
    await db.$transaction(async (tx) => {
      if (what === 'grades') {
        const rows = out.gradeTable.filter((g) => g.scoreMin !== null);
        await tx.gradeBoundary.deleteMany({ where: { modelVersionId: version.id } });
        await tx.gradeBoundary.createMany({ data: rows.map((g) => ({ modelVersionId: version.id, grade: g.grade, minScore: dec(g.scoreMin!) })) });
        await tx.modelVersion.update({ where: { id: version.id }, data: { gradeMethod: 'FIXED' } });
        await audit(user, { action: 'UPDATE', entity: 'Model version', entityLabel: version.name, field: 'gradeMethod', oldValue: version.gradeMethod, newValue: `FIXED (${rows.length} boundaries frozen at highest score ${out.maxScore})`, modelVersionId: version.id }, tx);
      } else {
        const rows = out.gradeTable.filter((g) => g.salaryMin !== null && g.salaryMid !== null && g.salaryMax !== null);
        await tx.salaryRange.deleteMany({ where: { modelVersionId: version.id } });
        await tx.salaryRange.createMany({ data: rows.map((g) => ({ modelVersionId: version.id, grade: g.grade, min: dec(g.salaryMin!), mid: dec(g.salaryMid!), max: dec(g.salaryMax!) })) });
        await tx.modelVersion.update({ where: { id: version.id }, data: { salaryMethod: 'MANUAL' } });
        await audit(user, { action: 'UPDATE', entity: 'Model version', entityLabel: version.name, field: 'salaryMethod', oldValue: version.salaryMethod, newValue: `MANUAL (${rows.length} ranges frozen)`, modelVersionId: version.id }, tx);
      }
    });
    return done(what === 'grades' ? 'Current thresholds copied into fixed boundaries' : 'Current salary ranges copied into the manual table');
  });
}

// ---- users and settings -----------------------------------------------------------------------

/**
 * Edits an account that was provisioned for the company: name, role, structure access, password.
 * It cannot create an account — licensed accounts are provisioned only by the Platform Owner
 * (actions/licensing.ts) — and it does not change whether the account is active (toggleUserAction).
 */
export async function saveUserAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const id = text(fd, 'id') ? Number(text(fd, 'id')) : null;
    if (!id) throw new ForbiddenError('New users are provisioned by the system provider. Contact the system provider for additional users.');
    const role = text(fd, 'role');
    const roleRow = await db.role.findUnique({ where: { code: role } });
    if (!roleRow || !roleRow.active) throw new InputError('Unknown role.');
    const password = raw(fd, 'password');
    if (password && password.length < 8) throw new InputError('Password must have at least 8 characters.');
    const after = { name: required(fd, 'name', 'Name'), role };
    // organisational access: one assigned unit here; the grant table allows more per user later
    const unitId = text(fd, 'orgUnitId') ? Number(text(fd, 'orgUnitId')) : null;
    const includeChildren = flag(fd, 'includeChildren');
    const unit = unitId ? await db.orgUnit.findUnique({ where: { id: unitId } }) : null;
    if (unitId && !unit) throw new InputError('Unit not found.');
    if (roleRow.permission === 'STRUCTURE' && !unit) throw new InputError('Assigned organisational unit is required for this role.');
    const describe = (g: { orgUnit: { name: string; type: string }; includeChildren: boolean } | null | undefined) =>
      (g ? `${g.orgUnit.name || g.orgUnit.type}${g.includeChildren ? ' + child units' : ''}` : null);
    let targetId: number, label: string;
    {
      const before = await db.user.findUnique({ where: { id } });
      // only the accounts of the administrator's own company
      if (!before || before.platformOwner || before.companyId !== user.companyId) throw new InputError('User not found.');
      if (id === user.id && roleRow.permission !== 'ADMIN') throw new InputError('You cannot remove your own administrator access.');
      await db.user.update({ where: { id }, data: { ...after, ...(password ? { passwordHash: await hashPassword(password) } : {}) } });
      const entries = diffEntries('User', before.email, before, after);
      if (password) entries.push({ action: 'UPDATE', entity: 'User', entityLabel: before.email, field: 'password', oldValue: '•••', newValue: '•••' });
      await audit(user, entries);
      targetId = id; label = before.email;
    }
    const old = await db.userStructureAccess.findFirst({ where: { userId: targetId, active: true }, include: { orgUnit: true } });
    await db.userStructureAccess.deleteMany({ where: { userId: targetId } });
    // grants are kept only for roles that are restricted by them, so the user list never suggests a limit that is not enforced
    const now = unit && roleRow.permission === 'STRUCTURE' ? await db.userStructureAccess.create({ data: { userId: targetId, orgUnitId: unit.id, includeChildren }, include: { orgUnit: true } }) : null;
    if (describe(old) !== describe(now)) await audit(user, { action: 'UPDATE', entity: 'User', entityLabel: label, field: 'Access scope', oldValue: describe(old), newValue: describe(now) });
    return done();
  });
}

export async function saveSettingsAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    for (const key of ['organisation', 'currency']) {
      const value = text(fd, key);
      const before = await db.systemSetting.findUnique({ where: { key } });
      if (before?.value === value) continue;
      await db.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
      await audit(user, { action: 'UPDATE', entity: 'Setting', entityLabel: key, field: 'value', oldValue: before?.value ?? null, newValue: value });
    }
    return done();
  });
}
