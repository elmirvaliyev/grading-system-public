// Competency assessment, stage G2.1 (docs/12): versioned assessment models and competency periods, apart from grading.
// A model version holds the rules (weighting on/off, rater kinds, all answers required, comment required); a version a
// period has used is locked by the database. A period has a name, start, end and a reference date (default: the last
// day) — the day the employee's assignment, position and profile are taken on. Its management status (DRAFT → ACTIVE →
// CLOSED → ARCHIVED; closing and archiving: competency-close.ts) is apart from the work status of each assessment. Once active, the model
// version, the dates and the reference date are fixed (database trigger), so open assessments never change silently.

import { db, type Tx } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { CoreError } from './lookups';

type Client = Tx | typeof db;

/** Rater kinds a model may name. Only the manager assessment runs in G2; the others are listed, not offered. */
export const RATER_KINDS = ['MANAGER', 'SELF', 'HR', 'ASSIGNED'] as const;
export type RaterKind = (typeof RATER_KINDS)[number];
export const RATERS_AVAILABLE: RaterKind[] = ['MANAGER'];
export const ratersOf = (v: { raters: string }): RaterKind[] => { try { return (JSON.parse(v.raters) as RaterKind[]).filter((r) => RATER_KINDS.includes(r)); } catch { return []; } };

const CODE = /^[A-Z][A-Z0-9_.-]{1,39}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const dayOf = (d: Date) => d.toISOString().slice(0, 10);
function asDay(s: string, label: string) {
  if (!DAY.test(s) || Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())) throw new CoreError(`${label}: enter the date as YYYY-MM-DD.`);
  return new Date(`${s}T00:00:00Z`);
}

// ── models ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface ModelInput { code: string; nameAz: string; nameEn: string; descriptionAz: string | null; descriptionEn: string | null }

/** A new model with version 1 as a draft: manager assessment, no weighting, every competency answered, comment optional. */
export async function createModel(companyId: number, input: ModelInput, user: AuditUser) {
  const code = input.code.trim().toUpperCase();
  if (!CODE.test(code)) throw new CoreError('Code: capital letters, digits, "_", "." or "-", starting with a letter (2–40 characters).');
  if (!input.nameAz.trim() || !input.nameEn.trim()) throw new CoreError('The name is required in Azerbaijani and English.');
  return db.$transaction(async (tx) => {
    if (await tx.competencyModel.findUnique({ where: { companyId_code: { companyId, code } } })) throw new CoreError('A model with this code already exists.');
    const m = await tx.competencyModel.create({ data: { companyId, code, nameAz: input.nameAz.trim(), nameEn: input.nameEn.trim(), descriptionAz: input.descriptionAz, descriptionEn: input.descriptionEn, createdBy: user.name,
      versions: { create: { companyId, no: 1, createdBy: user.name } } } });
    await audit(user, { action: 'CREATE', entity: 'Competency model', entityLabel: code, entityId: String(m.id), newValue: `${m.nameAz} · version 1 (draft)`, moduleCode: 'competency' }, tx);
    return m;
  });
}

export async function updateModel(companyId: number, id: number, input: Omit<ModelInput, 'code'> & { active: boolean }, user: AuditUser) {
  const m = await db.competencyModel.findFirst({ where: { id, companyId } });
  if (!m) throw new CoreError('The model was not found.');
  if (!input.nameAz.trim() || !input.nameEn.trim()) throw new CoreError('The name is required in Azerbaijani and English.');
  const data = { nameAz: input.nameAz.trim(), nameEn: input.nameEn.trim(), descriptionAz: input.descriptionAz, descriptionEn: input.descriptionEn, active: input.active };
  const changes = (Object.keys(data) as (keyof typeof data)[]).filter((k) => (m[k] ?? null) !== (data[k] ?? null));
  if (!changes.length) return;
  await db.$transaction(async (tx) => {
    await tx.competencyModel.update({ where: { id }, data });
    await audit(user, changes.map((k) => ({ action: 'UPDATE', entity: 'Competency model', entityLabel: m.code, entityId: String(id), field: k, oldValue: m[k], newValue: data[k], moduleCode: 'competency' })), tx);
  });
}

export const versionEditable = (v: { status: string; lockedAt: Date | null }) => v.status !== 'ARCHIVED' && v.lockedAt === null;

/**
 * The rules of a version not used by a period yet. G2: the manager assessment only, and every competency answered
 * before submitting (both fixed); weighting and a required comment can be switched.
 */
export async function saveModelRules(companyId: number, versionId: number, input: { weighted: boolean; commentRequired: boolean }, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const v = await tx.competencyModelVersion.findFirst({ where: { id: versionId, companyId }, include: { model: true } });
    if (!v) throw new CoreError('The model version was not found.');
    if (!versionEditable(v)) throw new CoreError('A period uses this model version: its rules do not change. Create a new version.');
    const changes: [string, unknown, unknown][] = [];
    if (v.weighted !== input.weighted) changes.push(['weighted', v.weighted, input.weighted]);
    if (v.commentRequired !== input.commentRequired) changes.push(['commentRequired', v.commentRequired, input.commentRequired]);
    if (!changes.length) return;
    await tx.competencyModelVersion.update({ where: { id: v.id }, data: { weighted: input.weighted, commentRequired: input.commentRequired } });
    await audit(user, changes.map(([field, o, n]) => ({ action: 'UPDATE', entity: 'Competency model version', entityLabel: `${v.model.code} v${v.no}`, entityId: String(v.id), field, oldValue: o, newValue: n, moduleCode: 'competency' })), tx);
  });
}

export async function newModelVersion(companyId: number, modelId: number, user: AuditUser) {
  return db.$transaction(async (tx) => {
    const m = await tx.competencyModel.findFirst({ where: { id: modelId, companyId }, include: { versions: { orderBy: { no: 'desc' } } } });
    if (!m) throw new CoreError('The model was not found.');
    if (m.versions.some((v) => v.status === 'DRAFT')) throw new CoreError('The model already has a draft version: edit that one.');
    const base = m.versions.find((v) => v.status === 'ACTIVE') ?? m.versions[0];
    const no = (m.versions[0]?.no ?? 0) + 1;
    const v = await tx.competencyModelVersion.create({ data: { companyId, modelId, no, createdBy: user.name, weighted: base?.weighted ?? false, raters: base?.raters ?? '["MANAGER"]', requireAllAnswers: true, commentRequired: base?.commentRequired ?? false } });
    await audit(user, { action: 'CREATE', entity: 'Competency model version', entityLabel: `${m.code} v${no}`, entityId: String(v.id), newValue: base ? `draft, copied from version ${base.no}` : 'draft', moduleCode: 'competency' }, tx);
    return v;
  });
}

export async function activateModelVersion(companyId: number, versionId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const v = await tx.competencyModelVersion.findFirst({ where: { id: versionId, companyId }, include: { model: true } });
    if (!v) throw new CoreError('The model version was not found.');
    if (v.status !== 'DRAFT') throw new CoreError('Only a draft model version is activated.');
    const raters = ratersOf(v);
    if (!raters.length || raters.some((r) => !RATERS_AVAILABLE.includes(r))) throw new CoreError('Only the manager assessment is available yet: the model must name the manager as its rater.');
    const current = await tx.competencyModelVersion.findFirst({ where: { modelId: v.modelId, status: 'ACTIVE' } });
    const now = new Date();
    if (current) await tx.competencyModelVersion.update({ where: { id: current.id }, data: { status: 'ARCHIVED', archivedAt: now } });
    await tx.competencyModelVersion.update({ where: { id: v.id }, data: { status: 'ACTIVE', activatedAt: now, activatedBy: user.name } });
    await audit(user, { action: 'ACTIVATE', entity: 'Competency model version', entityLabel: `${v.model.code} v${v.no}`, entityId: String(v.id), oldValue: current ? `v${current.no}` : null,
      newValue: `v${v.no} · ${v.weighted ? 'weighted' : 'equal weights'} · raters ${raters.join(', ')}`, description: current ? `Version ${current.no} archived; periods keep the version they were activated with` : null, moduleCode: 'competency' }, tx);
  });
}

// ── periods ────────────────────────────────────────────────────────────────────────────────────────────────

export interface PeriodInput { name: string; startDate: string; endDate: string; referenceDate: string | null; modelVersionId: number }

async function checkPeriod(tx: Client, companyId: number, input: PeriodInput) {
  const name = input.name.trim();
  if (!name) throw new CoreError('The name of the period is required.');
  const start = asDay(input.startDate, 'Start'), end = asDay(input.endDate, 'End');
  // the reference date is the last day unless HR sets another one inside the period
  const reference = input.referenceDate ? asDay(input.referenceDate, 'Reference date') : end;
  if (start > end) throw new CoreError('The period ends before it starts.');
  if (reference < start || reference > end) throw new CoreError('The reference date lies inside the period.');
  const v = await tx.competencyModelVersion.findFirst({ where: { id: input.modelVersionId, companyId }, include: { model: true } });
  if (!v || v.status !== 'ACTIVE' || !v.model.active) throw new CoreError('Choose an active model version.');
  return { name, startDate: start, endDate: end, referenceDate: reference, modelVersionId: v.id };
}

export async function createPeriod(companyId: number, input: PeriodInput, user: AuditUser) {
  return db.$transaction(async (tx) => {
    const data = await checkPeriod(tx, companyId, input);
    const p = await tx.competencyPeriod.create({ data: { companyId, ...data, createdBy: user.name } });
    await audit(user, { action: 'CREATE', entity: 'Competency period', entityLabel: p.name, entityId: String(p.id), newValueJson: { ...data, startDate: dayOf(data.startDate), endDate: dayOf(data.endDate), referenceDate: dayOf(data.referenceDate) }, moduleCode: 'competency' }, tx);
    return p;
  });
}

/** A draft period changes freely; an active one keeps its model version, dates and reference date (only its name changes). */
export async function updatePeriod(companyId: number, id: number, input: PeriodInput, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const p = await tx.competencyPeriod.findFirst({ where: { id, companyId } });
    if (!p) throw new CoreError('The period was not found.');
    if (p.status === 'CLOSED' || p.status === 'ARCHIVED') throw new CoreError('A closed or archived period does not change.');
    if (p.status !== 'DRAFT') {
      const name = input.name.trim();
      if (!name) throw new CoreError('The name of the period is required.');
      const fixed = input.startDate !== dayOf(p.startDate) || input.endDate !== dayOf(p.endDate) || (input.referenceDate ?? input.endDate) !== dayOf(p.referenceDate) || input.modelVersionId !== p.modelVersionId;
      if (fixed) throw new CoreError('An active period keeps its model version, dates and reference date: its assessments rest on them.');
      if (name === p.name) return;
      await tx.competencyPeriod.update({ where: { id }, data: { name } });
      await audit(user, { action: 'UPDATE', entity: 'Competency period', entityLabel: p.name, entityId: String(id), field: 'name', oldValue: p.name, newValue: name, moduleCode: 'competency' }, tx);
      return;
    }
    const data = await checkPeriod(tx, companyId, input);
    await tx.competencyPeriod.update({ where: { id }, data });
    const was = { name: p.name, startDate: dayOf(p.startDate), endDate: dayOf(p.endDate), referenceDate: dayOf(p.referenceDate), modelVersionId: p.modelVersionId };
    const now = { name: data.name, startDate: dayOf(data.startDate), endDate: dayOf(data.endDate), referenceDate: dayOf(data.referenceDate), modelVersionId: data.modelVersionId };
    await audit(user, (Object.keys(now) as (keyof typeof now)[]).filter((k) => was[k] !== now[k]).map((k) => ({ action: 'UPDATE', entity: 'Competency period', entityLabel: p.name, entityId: String(id), field: k, oldValue: was[k], newValue: now[k], moduleCode: 'competency' })), tx);
  });
}

export async function activatePeriod(companyId: number, id: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const p = await tx.competencyPeriod.findFirst({ where: { id, companyId }, include: { modelVersion: { include: { model: true } } } });
    if (!p) throw new CoreError('The period was not found.');
    if (p.status !== 'DRAFT') throw new CoreError('Only a draft period is activated.');
    if (p.modelVersion.status !== 'ACTIVE') throw new CoreError('Choose an active model version.');
    await tx.competencyPeriod.update({ where: { id }, data: { status: 'ACTIVE', activatedAt: new Date(), activatedBy: user.name } });
    await audit(user, { action: 'ACTIVATE', entity: 'Competency period', entityLabel: p.name, entityId: String(id), oldValue: 'DRAFT', newValue: 'ACTIVE',
      description: `Model ${p.modelVersion.model.code} v${p.modelVersion.no} and reference date ${dayOf(p.referenceDate)} are fixed from now on`, moduleCode: 'competency' }, tx);
  });
}

/** A draft period that was never activated can be deleted (it holds no assessment). */
export async function deleteDraftPeriod(companyId: number, id: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const p = await tx.competencyPeriod.findFirst({ where: { id, companyId } });
    if (!p || p.status !== 'DRAFT') throw new CoreError('Only a draft period is deleted.');
    await tx.competencyPeriod.delete({ where: { id } });
    await audit(user, { action: 'DELETE', entity: 'Competency period', entityLabel: p.name, entityId: String(id), oldValue: 'DRAFT', moduleCode: 'competency' }, tx);
  });
}
