// Loads and stores model versions. The engine never touches the database; this module turns
// rows into the plain ModelDefinition the engine consumes.

import { db, dec, num, type Tx } from './db';
import { audit, type AuditUser } from './audit';
import { compileModel } from '@/engine/engine';
import { copyDisplayLabels } from './display-labels';
import type { FactorDef, ModelDefinition, SourceType } from '@/engine/types';

type Client = Tx | typeof db;

export class RuleError extends Error {}

export async function loadModel(id: number, tx: Client = db): Promise<ModelDefinition> {
  const v = await tx.modelVersion.findUnique({
    where: { id },
    include: {
      factors: { include: { options: { orderBy: { sortOrder: 'asc' } } }, orderBy: { sortOrder: 'asc' } },
      parameters: { orderBy: { id: 'asc' } },
      formulas: { orderBy: { sortOrder: 'asc' } },
      gradeBoundaries: { orderBy: { grade: 'asc' } },
      salaryRanges: { orderBy: { grade: 'asc' } },
    },
  });
  if (!v) throw new RuleError(`Model version ${id} not found.`);
  return {
    id: v.id,
    name: v.name,
    gradeMethod: v.gradeMethod as ModelDefinition['gradeMethod'],
    salaryMethod: v.salaryMethod as ModelDefinition['salaryMethod'],
    factors: v.factors.map((f): FactorDef => ({
      code: f.code, name: f.name, parentCode: f.parentCode, kind: f.kind as FactorDef['kind'], weight: num(f.weight),
      calcOrder: f.calcOrder, sortOrder: f.sortOrder, active: f.active, sourceType: f.sourceType as SourceType | null,
      attributeKey: f.attributeKey, formula: f.formula, description: f.description,
      options: f.options.map((o) => ({ label: o.label, coefficient: num(o.coefficient), group: o.groupCode, description: o.description, sortOrder: o.sortOrder, active: o.active })),
    })),
    parameters: v.parameters.map((p) => ({ code: p.code, name: p.name, value: p.value, type: p.type as 'number', usedBy: p.usedBy, description: p.description, active: p.active })),
    formulas: v.formulas.map((f) => ({ code: f.code, name: f.name, expression: f.expression, sortOrder: f.sortOrder, description: f.description })),
    gradeBoundaries: v.gradeBoundaries.map((b) => ({ grade: b.grade, minScore: num(b.minScore) })),
    salaryRanges: v.salaryRanges.map((s) => ({ grade: s.grade, min: num(s.min), mid: num(s.mid), max: num(s.max) })),
  };
}

export async function createVersionFromDefinition(
  def: ModelDefinition,
  meta: { name: string; status?: string; effectiveFrom?: Date | null; clonedFromId?: number | null; createdBy?: string | null; notes?: string | null },
  tx: Client = db,
): Promise<number> {
  const last = await tx.modelVersion.aggregate({ _max: { versionNo: true } });
  const v = await tx.modelVersion.create({
    data: {
      name: meta.name, versionNo: (last._max.versionNo ?? 0) + 1, status: meta.status ?? 'DRAFT',
      effectiveFrom: meta.effectiveFrom ?? null, activatedAt: meta.status === 'ACTIVE' ? new Date() : null,
      gradeMethod: def.gradeMethod, salaryMethod: def.salaryMethod, clonedFromId: meta.clonedFromId ?? null,
      createdBy: meta.createdBy ?? null, notes: meta.notes ?? null,
    },
  });
  for (const f of def.factors) {
    await tx.factor.create({
      data: {
        modelVersionId: v.id, code: f.code, name: f.name, parentCode: f.parentCode, kind: f.kind, weight: dec(f.weight),
        calcOrder: f.calcOrder, sortOrder: f.sortOrder, active: f.active, sourceType: f.sourceType ?? null,
        attributeKey: f.attributeKey ?? null, formula: f.formula ?? null, description: f.description ?? null,
        options: { create: f.options.map((o) => ({ label: o.label, coefficient: dec(o.coefficient), groupCode: o.group ?? null, description: o.description ?? null, sortOrder: o.sortOrder, active: o.active })) },
      },
    });
  }
  await tx.parameter.createMany({ data: def.parameters.map((p) => ({ modelVersionId: v.id, code: p.code, name: p.name, value: p.value, type: p.type, usedBy: p.usedBy ?? null, description: p.description ?? null, active: p.active })) });
  await tx.formula.createMany({ data: def.formulas.map((f) => ({ modelVersionId: v.id, code: f.code, name: f.name, expression: f.expression, description: f.description ?? null, sortOrder: f.sortOrder })) });
  if (def.gradeBoundaries.length) await tx.gradeBoundary.createMany({ data: def.gradeBoundaries.map((b) => ({ modelVersionId: v.id, grade: b.grade, minScore: dec(b.minScore) })) });
  if (def.salaryRanges.length) await tx.salaryRange.createMany({ data: def.salaryRanges.map((s) => ({ modelVersionId: v.id, grade: s.grade, min: dec(s.min), mid: dec(s.mid), max: dec(s.max) })) });
  return v.id;
}

export const getActiveVersion = (tx: Client = db) => tx.modelVersion.findFirst({ where: { status: 'ACTIVE' }, orderBy: { id: 'desc' } });

/** Version shown on result pages: the requested one, else the active one, else the most recent non-draft. */
export async function resolveVersion(requested?: string | number | null) {
  const id = Number(requested);
  if (requested && Number.isInteger(id)) {
    const v = await db.modelVersion.findUnique({ where: { id } });
    if (v) return v;
  }
  return (await getActiveVersion()) ?? (await db.modelVersion.findFirst({ where: { status: 'ARCHIVED' }, orderBy: { id: 'desc' } }));
}

/** Rules of an active or archived version are frozen; only drafts may be edited. */
export async function assertDraft(versionId: number, tx: Client = db) {
  const v = await tx.modelVersion.findUnique({ where: { id: versionId } });
  if (!v) throw new RuleError('Model version not found.');
  if (v.status !== 'DRAFT') throw new RuleError(`"${v.name}" is ${v.status.toLowerCase()} and read-only. Create a draft copy to change its rules.`);
  return v;
}

export async function cloneVersion(sourceId: number, name: string, user: AuditUser): Promise<number> {
  return db.$transaction(async (tx) => {
    const def = await loadModel(sourceId, tx);
    const id = await createVersionFromDefinition(def, { name, status: 'DRAFT', clonedFromId: sourceId, createdBy: user.name }, tx);
    await copyDisplayLabels(sourceId, id, tx);
    await audit(user, { action: 'CLONE', entity: 'Model version', entityLabel: name, oldValue: def.name, newValue: name, modelVersionId: id }, tx);
    return id;
  }, { timeout: 60000 });
}

/** Problems that would make a version unusable; activation is refused while any exist. */
export function modelProblems(def: ModelDefinition): string[] {
  try {
    return compileModel(def).errors;
  } catch (e) {
    return [(e as Error).message];
  }
}
