'use server';

// Add / edit / delete / activate / deactivate for management data.
// Rule: anything that historical results depend on is never deleted — it is deactivated instead,
// and the action says so. Every change is audited.

import { revalidatePath } from 'next/cache';
import { db } from '@/server/db';
import { authorize, permit, ROLES } from '@/server/auth';
import { copyGradingRightsToCore, CORE_POSITIONS, CORE_STRUCTURE, moduleRes, seedRoleDefaults } from '@/platform/permissions';
import { setUserActive } from '@/server/licensing';
import { audit, diffEntries } from '@/server/audit';
import { assertDraft, getActiveVersion, loadModel, RuleError } from '@/server/model-repo';
import { activeAttributesRead, GRADING_ACK, recalcAfterChange } from '@/server/recalc-guard';
import type { Tx } from '@/server/db';
import type { PositionAttribute } from '@/engine/types';
import { getActivePeriod } from '@/server/periods';
import { referencedNames } from '@/engine/expression';
import { code, flag, InputError, int, required, run, text, type ActionResult } from './helpers';
import { syncUnitCore } from '@/core/units';
import { checkPlacement, lockStructure, PLACEMENT_REASONS } from '@/core/structure-rules';
import { checkRefChoice, KEEP_UNLINKED, loadRef, parseRefId } from '@/core/reference-rules';

const admin = () => authorize('ADMIN');
const done = (msg = 'Saved') => { revalidatePath('/', 'layout'); return msg; };
const id = (fd: FormData) => Number(text(fd, 'id'));
const versionOf = (fd: FormData) => Number(text(fd, 'versionId'));
const optional = (fd: FormData, key: string) => text(fd, key) || null;

/** A COMPLETED assessment of the position in the active period: the position is part of its population. */
async function evaluatedInActivePeriod(tx: Tx, positionId: number) {
  const period = await getActivePeriod(tx);
  return !!period && (await tx.assessment.count({ where: { positionId, periodId: period.id, status: 'COMPLETED' } })) > 0;
}

// ---- display labels (allowed in every version: they never enter a calculation) ------------------

const LABEL_TABLES = { factor: 'Factor', option: 'Option', parameter: 'Parameter', formula: 'Formula' } as const;

export async function saveLabelsAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const kind = text(fd, 'kind') as keyof typeof LABEL_TABLES;
    if (!(kind in LABEL_TABLES)) throw new InputError('Unknown item.');
    const az = optional(fd, 'nameAz'), en = optional(fd, 'nameEn');
    if (kind === 'option') {
      const o = await db.factorOption.findUnique({ where: { id: id(fd) }, include: { factor: true } });
      if (!o) throw new InputError('Option not found.');
      await db.factorOption.update({ where: { id: o.id }, data: { labelAz: az, labelEn: en } });
      await audit(user, diffEntries(`Option · ${o.factor.name}`, o.label, { labelAz: o.labelAz, labelEn: o.labelEn }, { labelAz: az, labelEn: en }, o.factor.modelVersionId));
    } else {
      const table = db[kind] as unknown as typeof db.parameter;
      const row = await table.findUnique({ where: { id: id(fd) } });
      if (!row) throw new InputError('Item not found.');
      await table.update({ where: { id: row.id }, data: { nameAz: az, nameEn: en } });
      await audit(user, diffEntries(LABEL_TABLES[kind], row.name, { nameAz: row.nameAz, nameEn: row.nameEn }, { nameAz: az, nameEn: en }, row.modelVersionId));
    }
    return done();
  });
}

export async function saveGradeLabelsAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const versionId = versionOf(fd);
    const before = new Map((await db.gradeLabel.findMany({ where: { modelVersionId: versionId } })).map((g) => [g.grade, g]));
    const entries = [];
    for (const g of fd.getAll('grade').map(String)) {
      const grade = Number(g);
      if (!Number.isInteger(grade)) continue;
      const nameAz = text(fd, `nameAz_${g}`), nameEn = text(fd, `nameEn_${g}`);
      const old = before.get(grade);
      if ((old?.nameAz ?? '') === nameAz && (old?.nameEn ?? '') === nameEn) continue;
      await db.gradeLabel.upsert({ where: { modelVersionId_grade: { modelVersionId: versionId, grade } }, create: { modelVersionId: versionId, grade, nameAz, nameEn }, update: { nameAz, nameEn } });
      entries.push(...diffEntries('Grade name', `Grade ${grade}`, { nameAz: old?.nameAz ?? '', nameEn: old?.nameEn ?? '' }, { nameAz, nameEn }, versionId));
    }
    await audit(user, entries);
    return done();
  });
}

// ---- activate / deactivate rule items (drafts only) -------------------------------------------

export async function toggleRuleItemAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const kind = text(fd, 'kind');
    const active = flag(fd, 'active');
    if (kind === 'factor') {
      const f = await db.factor.findFirst({ where: { id: id(fd), modelVersionId: version.id } });
      if (!f) throw new InputError('Factor not found.');
      if (f.parentCode === null && !active) throw new InputError('The root factor cannot be deactivated.');
      await db.factor.update({ where: { id: f.id }, data: { active } });
      await audit(user, diffEntries('Factor', f.name, f, { active }, version.id));
    } else if (kind === 'option') {
      const o = await db.factorOption.findFirst({ where: { id: id(fd), factor: { modelVersionId: version.id } }, include: { factor: true } });
      if (!o) throw new InputError('Option not found.');
      await db.factorOption.update({ where: { id: o.id }, data: { active } });
      await audit(user, diffEntries(`Option · ${o.factor.name}`, o.label, o, { active }, version.id));
    } else if (kind === 'parameter') {
      const p = await db.parameter.findFirst({ where: { id: id(fd), modelVersionId: version.id } });
      if (!p) throw new InputError('Parameter not found.');
      if (!active) await assertUnused(version.id, p.code, 'deactivated');
      await db.parameter.update({ where: { id: p.id }, data: { active } });
      await audit(user, diffEntries('Parameter', p.name, p, { active }, version.id));
    } else {
      throw new InputError('Unknown item.');
    }
    return done(active ? 'Activated' : 'Deactivated');
  });
}

async function assertUnused(versionId: number, paramCode: string, verb: string) {
  const model = await loadModel(versionId);
  const users = [
    ...model.formulas.filter((f) => referencedNames(f.expression).includes(paramCode)).map((f) => f.code),
    ...model.factors.filter((f) => f.formula && referencedNames(f.formula).includes(paramCode)).map((f) => f.code),
  ];
  if (paramCode === 'total_point') users.push('factor tree');
  if (users.length) throw new InputError(`This parameter cannot be ${verb}: it is used by {users}.`.replace('{users}', users.join(', ')));
}

export async function deleteParameterAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const version = await assertDraft(versionOf(fd));
    const p = await db.parameter.findFirst({ where: { id: id(fd), modelVersionId: version.id } });
    if (!p) throw new InputError('Parameter not found.');
    await assertUnused(version.id, p.code, 'deleted');
    await db.parameter.delete({ where: { id: p.id } });
    await audit(user, { action: 'DELETE', entity: 'Parameter', entityLabel: p.name, oldValue: p.value, modelVersionId: version.id });
    return done('Deleted');
  });
}

// ---- positions ----------------------------------------------------------------------------------

/** A change that moves grading results needs the grading EDIT permission besides the position one. */
async function requireGradingEditIfEvaluated(positionId: number) {
  const active = await getActivePeriod();
  if (active && (await db.assessment.count({ where: { positionId, periodId: active.id } }))) await permit(moduleRes('grading'), 'EDIT');
}

export async function togglePositionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN', 'HR');
    await permit(CORE_POSITIONS, 'EDIT', 'core');
    const p = await db.position.findUnique({ where: { id: id(fd) } });
    if (!p) throw new InputError('Position not found.');
    // an evaluated position leaving or joining the population moves grades: that is a grading change too
    await requireGradingEditIfEvaluated(p.id);
    const active = flag(fd, 'active');
    await db.$transaction(async (tx) => {
      await tx.position.update({ where: { id: p.id }, data: { active } });
      await audit(user, diffEntries('Position', p.pcode, p, { active }), tx);
      // a position evaluated in the active period leaves or joins its population: every grade may move, so
      // the period is recalculated — with the approval of the effect (src/server/recalc-guard.ts)
      if (await evaluatedInActivePeriod(tx, p.id)) await recalcAfterChange(tx, flag(fd, GRADING_ACK), user, `Position ${p.pcode} ${active ? 'activated' : 'deactivated'}`);
    }, { timeout: 120000, maxWait: 20000 });
    return done(active ? 'Activated' : 'Deactivated');
  });
}

export async function deletePositionAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN', 'HR');
    await permit(CORE_POSITIONS, 'DELETE', 'core');
    const p = await db.position.findUnique({ where: { id: id(fd) }, include: { assessments: true, _count: { select: { assignments: true, managedUnits: true, reports: true } } } });
    if (!p) throw new InputError('Position not found.');
    if (p.assessments.length) throw new RuleError('This position has evaluations that historical results depend on, so it cannot be deleted. Deactivate it instead.');
    if (p._count.assignments) throw new RuleError('Employees are or were assigned to this position, so it cannot be deleted. Deactivate it instead.');
    if (p._count.managedUnits || p._count.reports) throw new RuleError('Other records refer to this position (unit manager or reporting line). Change them first, or deactivate the position.');
    // an automatic PCODE belongs to the code history, and a closed period keeps the position in its snapshot
    if (await db.positionCodeLedger.count({ where: { positionId: p.id } })) throw new RuleError('This position has an automatic PCODE that stays in the code history, so it cannot be deleted. Deactivate it instead.');
    if (await db.periodSnapshotRow.count({ where: { positionId: p.id } })) throw new RuleError('A closed evaluation period keeps this position in its snapshot, so it cannot be deleted. Deactivate it instead.');
    // a structure version (a draft or an archived one) refers to it by its id (docs/11)
    if (await db.positionVersion.count({ where: { positionId: p.id } }) + await db.structureLineage.count({ where: { fromPositionId: p.id } })) throw new RuleError('A structure version (a draft or an archived one) refers to this position, so it cannot be deleted. Take it out of the draft first, or deactivate it.');
    await db.position.delete({ where: { id: p.id } });
    await audit(user, { action: 'DELETE', entity: 'Position', entityLabel: p.pcode, entityId: String(p.id), oldValue: p.title });
    return done('Deleted');
  });
}

// ---- organisational structure -------------------------------------------------------------------

export async function saveOrgUnitAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN', 'HR');
    const unitId = text(fd, 'id') ? id(fd) : null;
    await permit(CORE_STRUCTURE, unitId ? 'EDIT' : 'CREATE', 'core');
    const companyId = user.companyId ?? 1;
    const level = int(fd, 'level', 'Level');
    const rawParent = text(fd, 'parentId');
    if (rawParent && !/^\d+$/.test(rawParent)) throw new InputError(PLACEMENT_REASONS.PARENT_NOT_FOUND);
    const parentId = rawParent ? Number(rawParent) : null;
    const unitCode = text(fd, 'code') || null;
    if (unitCode && !/^[A-Za-z0-9][A-Za-z0-9_.\-]{0,39}$/.test(unitCode)) throw new InputError('The unit code may contain letters, digits, ".", "-" and "_" (up to 40 characters).');
    const base = { name: required(fd, 'name', 'Name'), level, parentId, active: flag(fd, 'active'), nameEn: text(fd, 'nameEn') || null, ...(unitCode ? { code: unitCode } : {}) };
    const rawType = text(fd, 'unitTypeId');
    // check and write in one transaction, with the company's units locked (B3.1, src/core/structure-rules.ts)
    await db.$transaction(async (tx) => {
      await lockStructure(tx, companyId, unitId ? 'UPDATE' : 'SHARE');
      const before = unitId ? await tx.orgUnit.findFirst({ where: { id: unitId, companyId, deletedAt: null } }) : null;
      if (unitId && !before) throw new InputError('Unit not found.');
      const placement = await checkPlacement(tx, { companyId, unitId, level, parentId });
      if (!placement.ok) throw new RuleError(placement.reason);
      if (unitCode && (await tx.orgUnit.findFirst({ where: { companyId, code: unitCode, NOT: unitId ? { id: unitId } : undefined } }))) throw new InputError('Another unit already has this code.');
      // the unit type: an EXISTING entry of the company, chosen by id (B4.1) — never created here.
      // The grading reads its code, so that is what goes into the type text.
      let type: { type: string; unitTypeId: number | null };
      if (rawType === KEEP_UNLINKED && before && before.unitTypeId === null) type = { type: before.type, unitTypeId: null };
      else {
        const parsed = parseRefId('unitType', rawType);
        if (parsed !== null && typeof parsed === 'object') throw new InputError(parsed.ok ? 'Invalid value.' : parsed.reason);
        if (parsed === null) throw new InputError('Choose the unit type.');
        const r = checkRefChoice('unitType', parsed, await loadRef(tx, 'unitType', parsed), companyId, before?.unitTypeId ?? null);
        if (!r.ok) throw new InputError(r.reason);
        type = { type: r.row!.code, unitTypeId: r.row!.id };
      }
      const after = { ...base, ...type };
      if (before && unitId) {
        // name and type feed the grading of the unit's positions: changing them is a grading change too
        const renamed = before.name !== after.name, retyped = before.type !== after.type;
        const hasPositions = (renamed || retyped) && (await tx.position.count({ where: { OR: [{ unit1Id: unitId }, { unit2Id: unitId }, { unit3Id: unitId }] } })) > 0;
        if (hasPositions) await permit(moduleRes('grading'), 'EDIT');
        await tx.orgUnit.update({ where: { id: unitId }, data: after });
        await syncUnitCore(tx, unitId);
        // the unit id goes with every entry: unit names may repeat (B3.1)
        await audit(user, diffEntries('Organisational unit', before.name, before, after).map((e) => ({ ...e, entityId: String(unitId), orgUnitId: unitId })), tx);
        // recalculated only when the methodology of the active period reads what changed, and only with the
        // approval of its effect (src/server/recalc-guard.ts); a name the model does not read is a display name
        if (hasPositions) {
          const read = await activeAttributesRead(tx);
          const reads = (k: 'name' | 'type') => [1, 2, 3].some((n) => read.has(`unit${n}_${k}` as PositionAttribute));
          if ((renamed && reads('name')) || (retyped && reads('type'))) await recalcAfterChange(tx, flag(fd, GRADING_ACK), user, `Organisational unit ${before.name}`);
        }
        return;
      }
      const created = await tx.orgUnit.create({ data: { companyId, ...after } });
      await syncUnitCore(tx, created.id);
      await audit(user, { action: 'CREATE', entity: 'Organisational unit', entityLabel: base.name, entityId: String(created.id), orgUnitId: created.id, newValue: `${after.type}, level ${level}` }, tx);
    }, { timeout: 120000, maxWait: 20000 });
    return done();
  });
}

export async function toggleOrgUnitAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN', 'HR');
    await permit(CORE_STRUCTURE, 'EDIT', 'core');
    const u = await db.orgUnit.findUnique({ where: { id: id(fd) } });
    if (!u) throw new InputError('Unit not found.');
    const active = flag(fd, 'active');
    await db.orgUnit.update({ where: { id: u.id }, data: { active } });
    await audit(user, diffEntries('Organisational unit', u.name, u, { active }).map((e) => ({ ...e, entityId: String(u.id), orgUnitId: u.id })));
    return done(active ? 'Activated' : 'Deactivated');
  });
}

export async function deleteOrgUnitAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN', 'HR');
    await permit(CORE_STRUCTURE, 'DELETE', 'core');
    const u = await db.orgUnit.findUnique({ where: { id: id(fd) }, include: { _count: { select: { children: true, positions1: true, positions2: true, positions3: true, homePositions: true, assignments: true } } } });
    if (!u) throw new InputError('Unit not found.');
    const c = u._count;
    if (c.positions1 + c.positions2 + c.positions3 > 0) throw new RuleError('Positions belong to this unit, so it cannot be deleted. Deactivate it instead.');
    if (c.homePositions || c.assignments) throw new RuleError('Positions or employee assignments refer to this unit, so it cannot be deleted. Deactivate it instead.');
    if (c.children) throw new RuleError('This unit has sub-units. Delete or move them first.');
    if (await db.userStructureAccess.count({ where: { orgUnitId: u.id } })) throw new RuleError('This unit is assigned to a user as access scope. Change the user first, or deactivate the unit.');
    // a structure version (a draft or an archived one) refers to it by its id (docs/11)
    if (await db.unitVersion.count({ where: { orgUnitId: u.id } }) + await db.structureLineage.count({ where: { fromUnitId: u.id } })) throw new RuleError('A structure version (a draft or an archived one) refers to this unit, so it cannot be deleted. Take it out of the draft first, or deactivate it.');
    await db.orgUnit.delete({ where: { id: u.id } });
    await audit(user, { action: 'DELETE', entity: 'Organisational unit', entityLabel: u.name, entityId: String(u.id), orgUnitId: u.id, oldValue: u.type });
    return done('Deleted');
  });
}

// ---- users --------------------------------------------------------------------------------------

export async function toggleUserAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const u = await db.user.findUnique({ where: { id: id(fd) } });
    if (!u || u.platformOwner || u.companyId !== user.companyId) throw new InputError('User not found.');
    const active = flag(fd, 'active');
    if (u.id === user.id && !active) throw new InputError('You cannot remove your own administrator access.');
    // deactivating releases the licence seat; activating needs a free one (checked in one transaction)
    await setUserActive(u.id, active, user);
    return done(active ? 'Activated' : 'Deactivated');
  });
}

export async function deleteUserAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const u = await db.user.findUnique({ where: { id: id(fd) } });
    if (!u || u.platformOwner || u.companyId !== user.companyId) throw new InputError('User not found.');
    if (u.id === user.id) throw new InputError('You cannot remove your own administrator access.');
    if (await db.auditLog.count({ where: { userId: u.id } })) throw new RuleError('This user appears in the audit log, so the account cannot be deleted. Deactivate it instead.');
    await db.permissionGrant.deleteMany({ where: { subjectType: 'USER', subjectKey: String(u.id) } });
    await db.user.delete({ where: { id: u.id } });
    await audit(user, { action: 'DELETE', entity: 'User', entityLabel: u.email });
    return done('Deleted');
  });
}

// ---- roles --------------------------------------------------------------------------------------

export async function saveRoleAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const roleId = text(fd, 'id') ? id(fd) : null;
    const permission = text(fd, 'permission');
    if (!(ROLES as string[]).includes(permission)) throw new InputError('Unknown permission level.');
    const after = { nameAz: required(fd, 'nameAz', 'Name (AZ)'), nameEn: required(fd, 'nameEn', 'Name (EN)'), description: optional(fd, 'description'), permission };
    if (roleId) {
      const before = await db.role.findUnique({ where: { id: roleId } });
      if (!before) throw new InputError('Role not found.');
      if (before.system && before.permission !== permission) throw new InputError('The permission level of a system role cannot be changed.');
      await db.role.update({ where: { id: roleId }, data: after });
      await audit(user, diffEntries('Role', before.code, before, after));
    } else {
      const roleCode = code(fd, 'code').toUpperCase();
      await db.role.create({ data: { ...after, code: roleCode } });
      // a new role starts with the default permissions of its level on every module
      for (const m of await db.module.findMany()) await seedRoleDefaults(roleCode, permission, m.code);
      // structure and positions start with the same rights as the role's grading defaults (B1)
      await copyGradingRightsToCore([roleCode]);
      await audit(user, { action: 'CREATE', entity: 'Role', entityLabel: roleCode, newValue: permission });
    }
    return done();
  });
}

export async function toggleRoleAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const r = await db.role.findUnique({ where: { id: id(fd) } });
    if (!r) throw new InputError('Role not found.');
    if (r.system) throw new InputError('System roles cannot be deactivated or deleted.');
    const active = flag(fd, 'active');
    await db.role.update({ where: { id: r.id }, data: { active } });
    await audit(user, diffEntries('Role', r.code, r, { active }));
    return done(active ? 'Activated' : 'Deactivated');
  });
}

export async function deleteRoleAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await admin();
    const r = await db.role.findUnique({ where: { id: id(fd) } });
    if (!r) throw new InputError('Role not found.');
    if (r.system) throw new InputError('System roles cannot be deactivated or deleted.');
    if (await db.user.count({ where: { role: r.code } })) throw new RuleError('Users still have this role. Give them another role first, or deactivate the role.');
    await db.permissionGrant.deleteMany({ where: { subjectType: 'ROLE', subjectKey: r.code } });
    await db.role.delete({ where: { id: r.id } });
    await audit(user, { action: 'DELETE', entity: 'Role', entityLabel: r.code });
    return done('Deleted');
  });
}
