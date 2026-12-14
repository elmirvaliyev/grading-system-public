// Competencies, stage G1 (docs/12-position-competencies-plan.md): the scale library, the competency library and the
// versioned competency profile of a position. A domain of its own — it refers to the shared Position by its stable id
// and writes nothing of the shared HR data. The database guards the same rules (migration 20261030100000): a used
// scale version is locked, only a DRAFT profile changes, the versions in force of a position never overlap, and every
// row belongs to one company.
//
// One link mechanism: adding a competency to positions from the competency screen and adding a competency to a
// position's profile both go through planLinks → applyLinks. The plan says, per position, which draft the line goes
// to — the existing draft, a new draft copied from the active version, or a new first profile — and applyLinks only
// does what the plan the user saw said (its stamp), so neither screen turns a profile into another version silently.

import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { db, type Tx } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { positionWhere, inScope, type Scope } from '@/server/scope';
import { CoreError, SYSTEM_LOOKUPS } from './lookups';

type Client = Tx | typeof db;

export const SYSTEM_SCALE_CODE = 'STANDARD_1_5';
/** The starting content of the system scale; the explanations are meant to be edited by the company. */
export const STANDARD_LEVELS: { score: string; nameAz: string; nameEn: string; descriptionAz: string; descriptionEn: string }[] = [
  { score: '1', nameAz: 'Başlanğıc', nameEn: 'Basic', descriptionAz: 'Səriştə ilə bağlı əsas anlayışı var; tapşırıqları yaxın rəhbərlik və dəstəklə yerinə yetirir.', descriptionEn: 'Has a basic understanding of the competency; performs tasks with close guidance and support.' },
  { score: '2', nameAz: 'İnkişafda', nameEn: 'Developing', descriptionAz: 'Səriştəni sadə və tanış vəziyyətlərdə tətbiq edir; mürəkkəb hallarda dəstəyə ehtiyac duyur.', descriptionEn: 'Applies the competency in simple, familiar situations; needs support in complex cases.' },
  { score: '3', nameAz: 'Tələbə uyğun', nameEn: 'Proficient', descriptionAz: 'Səriştəni gündəlik işdə müstəqil və ardıcıl tətbiq edir; vəzifənin tələbini tam qarşılayır.', descriptionEn: 'Applies the competency independently and consistently in daily work; fully meets the requirement of the role.' },
  { score: '4', nameAz: 'Qabaqcıl', nameEn: 'Advanced', descriptionAz: 'Səriştəni mürəkkəb və yeni vəziyyətlərdə tətbiq edir; başqalarına nümunə olur və onları istiqamətləndirir.', descriptionEn: 'Applies the competency in complex and new situations; is an example for others and guides them.' },
  { score: '5', nameAz: 'Ekspert', nameEn: 'Expert', descriptionAz: 'Səriştə üzrə təşkilatda istinad nöqtəsidir; yanaşmaları inkişaf etdirir və başqalarını öyrədir.', descriptionEn: 'Is the reference for the competency in the organisation; develops approaches and teaches others.' },
];

const SCORE = /^-?\d+(\.\d+)?$/;
const WEIGHT = /^\d+(\.\d+)?$/;
const CODE = /^[A-Z][A-Z0-9_.-]{1,39}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const asDay = (s: string) => new Date(`${s}T00:00:00Z`);
const minusDay = (d: Date) => new Date(d.getTime() - 86_400_000);
const byScore = <T extends { score: string }>(a: T, b: T) => Number(a.score) - Number(b.score);

/** "1.50" → "1.5", "02" → "2": one text per number, so the unique (version, score) means one level per number. */
export function normaliseScore(input: string): string {
  const s = input.trim().replace(',', '.');
  if (!SCORE.test(s)) throw new CoreError(`The score "${input}" is not a number.`);
  const [int, frac = ''] = s.replace(/^-/, '').split('.');
  const f = frac.replace(/0+$/, '');
  const i = String(BigInt(int));
  return `${s.startsWith('-') && (i !== '0' || f) ? '-' : ''}${i}${f ? `.${f}` : ''}`;
}
/** Empty = no weight; otherwise a positive number. */
export function normaliseWeight(input: string | null | undefined): string | null {
  const s = (input ?? '').trim().replace(',', '.');
  if (!s) return null;
  if (!WEIGHT.test(s) || Number(s) <= 0) throw new CoreError('A weight is a positive number.');
  return normaliseScore(s);
}

// ── scales ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The system scale 1–5 of a company, once: version 1, ACTIVE, with the standard levels. Returns whether it was added. */
export async function ensureSystemScale(companyId: number, client: Client = db): Promise<boolean> {
  if (await client.competencyScale.findUnique({ where: { companyId_code: { companyId, code: SYSTEM_SCALE_CODE } } })) return false;
  await client.competencyScale.create({ data: {
    companyId, code: SYSTEM_SCALE_CODE, nameAz: 'Standart şkala 1–5', nameEn: 'Standard scale 1–5', isSystem: true, createdBy: 'System (setup)',
    descriptionAz: 'Sistem başlanğıc şkalası. Səviyyə izahları redaktə edilə bilər, şkala istifadə olunana qədər.', descriptionEn: 'The starting scale of the system. Its level explanations can be edited until the scale is in use.',
    versions: { create: { companyId, no: 1, status: 'ACTIVE', createdBy: 'System (setup)', activatedAt: new Date(), activatedBy: 'System (setup)', levels: { create: STANDARD_LEVELS.map((l) => ({ companyId, ...l })) } } },
  } });
  return true;
}

export interface ScaleInput { code: string; nameAz: string; nameEn: string; descriptionAz: string | null; descriptionEn: string | null; standardLevels: boolean }

/** A new scale: version 1 as a DRAFT, optionally starting with the standard levels to edit. */
export async function createScale(companyId: number, input: ScaleInput, user: AuditUser) {
  const code = input.code.trim().toUpperCase();
  if (!CODE.test(code)) throw new CoreError('Code: capital letters, digits, "_", "." or "-", starting with a letter (2–40 characters).');
  if (!input.nameAz.trim() || !input.nameEn.trim()) throw new CoreError('The name is required in Azerbaijani and English.');
  return db.$transaction(async (tx) => {
    if (await tx.competencyScale.findUnique({ where: { companyId_code: { companyId, code } } })) throw new CoreError('A scale with this code already exists.');
    const s = await tx.competencyScale.create({ data: {
      companyId, code, nameAz: input.nameAz.trim(), nameEn: input.nameEn.trim(), descriptionAz: input.descriptionAz, descriptionEn: input.descriptionEn, createdBy: user.name,
      versions: { create: { companyId, no: 1, createdBy: user.name, ...(input.standardLevels ? { levels: { create: STANDARD_LEVELS.map((l) => ({ companyId, ...l })) } } : {}) } },
    } });
    await audit(user, { action: 'CREATE', entity: 'Competency scale', entityLabel: code, entityId: String(s.id), newValue: `${s.nameAz} · version 1 (draft)`, moduleCode: 'competency' }, tx);
    return s;
  });
}

export async function updateScale(companyId: number, id: number, input: { nameAz: string; nameEn: string; descriptionAz: string | null; descriptionEn: string | null; active: boolean }, user: AuditUser) {
  const s = await db.competencyScale.findFirst({ where: { id, companyId } });
  if (!s) throw new CoreError('The scale was not found.');
  if (!input.nameAz.trim() || !input.nameEn.trim()) throw new CoreError('The name is required in Azerbaijani and English.');
  if (s.isSystem && !input.active) throw new CoreError('The system scale stays active.');
  const data = { nameAz: input.nameAz.trim(), nameEn: input.nameEn.trim(), descriptionAz: input.descriptionAz, descriptionEn: input.descriptionEn, active: input.active };
  const changes = (Object.keys(data) as (keyof typeof data)[]).filter((k) => (s[k] ?? null) !== (data[k] ?? null));
  if (!changes.length) return s;
  return db.$transaction(async (tx) => {
    const r = await tx.competencyScale.update({ where: { id }, data });
    await audit(user, changes.map((k) => ({ action: 'UPDATE', entity: 'Competency scale', entityLabel: s.code, entityId: String(id), field: k, oldValue: s[k], newValue: data[k], moduleCode: 'competency' })), tx);
    return r;
  });
}

/** Whether the levels of a version may be edited in place: not archived and no profile refers to it. */
export const levelsEditable = (v: { status: string; lockedAt: Date | null }) => v.status !== 'ARCHIVED' && v.lockedAt === null;

async function editableVersion(tx: Client, companyId: number, versionId: number) {
  const v = await tx.competencyScaleVersion.findFirst({ where: { id: versionId, companyId }, include: { scale: true } });
  if (!v) throw new CoreError('The scale version was not found.');
  if (!levelsEditable(v)) throw new CoreError('This scale version is in use: its levels do not change. Create a new version of the scale.');
  return v;
}

export interface LevelInput { id?: number | null; score: string; nameAz: string; nameEn: string; descriptionAz: string | null; descriptionEn: string | null }

export async function saveLevel(companyId: number, versionId: number, input: LevelInput, user: AuditUser) {
  const score = normaliseScore(input.score);
  if (!input.nameAz.trim() || !input.nameEn.trim()) throw new CoreError('The level name is required in Azerbaijani and English.');
  return db.$transaction(async (tx) => {
    const v = await editableVersion(tx, companyId, versionId);
    const clash = await tx.competencyScaleLevel.findFirst({ where: { scaleVersionId: versionId, score, ...(input.id ? { NOT: { id: input.id } } : {}) } });
    if (clash) throw new CoreError(`The scale already has a level with the score ${score}.`);
    const data = { score, nameAz: input.nameAz.trim(), nameEn: input.nameEn.trim(), descriptionAz: input.descriptionAz, descriptionEn: input.descriptionEn };
    const label = `${v.scale.code} v${v.no}`;
    if (input.id) {
      const old = await tx.competencyScaleLevel.findFirst({ where: { id: input.id, scaleVersionId: versionId } });
      if (!old) throw new CoreError('The level was not found.');
      const changes = (Object.keys(data) as (keyof typeof data)[]).filter((k) => (old[k] ?? null) !== (data[k] ?? null));
      await tx.competencyScaleLevel.update({ where: { id: old.id }, data });
      await audit(user, changes.map((k) => ({ action: 'UPDATE', entity: 'Competency scale level', entityLabel: `${label} · ${old.score}`, entityId: String(old.id), field: k, oldValue: old[k], newValue: data[k], moduleCode: 'competency' })), tx);
      return old.id;
    }
    const l = await tx.competencyScaleLevel.create({ data: { companyId, scaleVersionId: versionId, ...data } });
    await audit(user, { action: 'CREATE', entity: 'Competency scale level', entityLabel: `${label} · ${score}`, entityId: String(l.id), newValue: data.nameAz, moduleCode: 'competency' }, tx);
    return l.id;
  });
}

export async function deleteLevel(companyId: number, levelId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const l = await tx.competencyScaleLevel.findFirst({ where: { id: levelId, companyId } });
    if (!l) throw new CoreError('The level was not found.');
    const v = await editableVersion(tx, companyId, l.scaleVersionId);
    await tx.competencyScaleLevel.delete({ where: { id: l.id } });
    await audit(user, { action: 'DELETE', entity: 'Competency scale level', entityLabel: `${v.scale.code} v${v.no} · ${l.score}`, entityId: String(l.id), oldValue: l.nameAz, moduleCode: 'competency' }, tx);
  });
}

/** A new version of a scale (to change a locked one): a DRAFT copy of the current version's levels. */
export async function newScaleVersion(companyId: number, scaleId: number, user: AuditUser) {
  return db.$transaction(async (tx) => {
    const s = await tx.competencyScale.findFirst({ where: { id: scaleId, companyId }, include: { versions: { include: { levels: true }, orderBy: { no: 'desc' } } } });
    if (!s) throw new CoreError('The scale was not found.');
    if (s.versions.some((v) => v.status === 'DRAFT')) throw new CoreError('The scale already has a draft version: edit that one.');
    const base = s.versions.find((v) => v.status === 'ACTIVE') ?? s.versions[0];
    const no = (s.versions[0]?.no ?? 0) + 1;
    const v = await tx.competencyScaleVersion.create({ data: { companyId, scaleId, no, createdBy: user.name, levels: { create: (base?.levels ?? []).map(({ score, nameAz, nameEn, descriptionAz, descriptionEn }) => ({ companyId, score, nameAz, nameEn, descriptionAz, descriptionEn })) } } });
    await audit(user, { action: 'CREATE', entity: 'Competency scale version', entityLabel: `${s.code} v${no}`, entityId: String(v.id), newValue: base ? `draft, copied from version ${base.no}` : 'draft', moduleCode: 'competency' }, tx);
    return v;
  });
}

export async function activateScaleVersion(companyId: number, versionId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const v = await tx.competencyScaleVersion.findFirst({ where: { id: versionId, companyId }, include: { scale: true, levels: true } });
    if (!v) throw new CoreError('The scale version was not found.');
    if (v.status !== 'DRAFT') throw new CoreError('Only a draft scale version is activated.');
    if (v.levels.length < 2) throw new CoreError('A scale needs at least two levels.');
    const current = await tx.competencyScaleVersion.findFirst({ where: { scaleId: v.scaleId, status: 'ACTIVE' } });
    const now = new Date();
    if (current) await tx.competencyScaleVersion.update({ where: { id: current.id }, data: { status: 'ARCHIVED', archivedAt: now } });
    await tx.competencyScaleVersion.update({ where: { id: v.id }, data: { status: 'ACTIVE', activatedAt: now, activatedBy: user.name } });
    await audit(user, { action: 'ACTIVATE', entity: 'Competency scale version', entityLabel: `${v.scale.code} v${v.no}`, entityId: String(v.id), oldValue: current ? `v${current.no}` : null, newValue: `v${v.no} (${v.levels.length} levels)`,
      description: current ? `Version ${current.no} archived; existing profile lines keep the version they were chosen in` : null, moduleCode: 'competency' }, tx);
  });
}

/** A draft scale version nothing refers to can be dropped (with its levels). */
export async function discardScaleVersion(companyId: number, versionId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const v = await tx.competencyScaleVersion.findFirst({ where: { id: versionId, companyId }, include: { scale: true } });
    if (!v || v.status !== 'DRAFT') throw new CoreError('Only a draft scale version can be discarded.');
    if (v.no === 1) throw new CoreError('The first version of a scale is not discarded; deactivate the scale instead.');
    await tx.competencyScaleLevel.deleteMany({ where: { scaleVersionId: v.id } });
    await tx.competencyScaleVersion.delete({ where: { id: v.id } });
    await audit(user, { action: 'DELETE', entity: 'Competency scale version', entityLabel: `${v.scale.code} v${v.no}`, entityId: String(v.id), oldValue: 'draft', moduleCode: 'competency' }, tx);
  });
}

/** The version of a scale that new profile lines use (with its levels in score order), or null. */
export async function currentScaleVersion(client: Client, scaleId: number) {
  const v = await client.competencyScaleVersion.findFirst({ where: { scaleId, status: 'ACTIVE' }, include: { levels: true } });
  return v ? { ...v, levels: [...v.levels].sort(byScore) } : null;
}

// ── competencies ───────────────────────────────────────────────────────────────────────────────────────────

export const COMPETENCY_CODE_PREFIX = 'SR';
const CODE_DIGITS = 6;
export const competencyCode = (n: number) => `${COMPETENCY_CODE_PREFIX}${String(n).padStart(CODE_DIGITS, '0')}`;

/**
 * The next automatic code of a company (SR000001, SR000002, …), inside the transaction that saves the competency. The
 * counter row is locked by its UPDATE until the transaction ends, so parallel saves never get one number (no MAX+1
 * read); the counter only counts up (database guard), so a code of a deactivated or deleted competency is never given
 * again. On first use it starts after the highest SR code already there; a number whose code exists (an older code) is
 * skipped and stays used.
 */
async function issueCompetencyCode(tx: Tx, companyId: number): Promise<string> {
  const [{ top }] = await tx.$queryRaw<{ top: number }[]>`SELECT COALESCE(MAX(substring("code" from 3)::int), 0)::int AS top FROM "Competency" WHERE "companyId" = ${companyId} AND "code" ~ '^SR[0-9]{6}$'`;
  await tx.$executeRaw`INSERT INTO "CompetencyCodeCounter" ("companyId", "lastNo", "updatedAt") VALUES (${companyId}, ${top}, now()) ON CONFLICT ("companyId") DO NOTHING`;
  for (let guard = 0; guard < 1000; guard++) {
    const [row] = await tx.$queryRaw<{ lastNo: number }[]>`UPDATE "CompetencyCodeCounter" SET "lastNo" = "lastNo" + 1, "updatedAt" = now() WHERE "companyId" = ${companyId} AND "lastNo" < 999999 RETURNING "lastNo"`;
    if (!row) throw new CoreError('All automatic competency codes of the company are used.');
    const code = competencyCode(row.lastNo);
    if (!(await tx.competency.findUnique({ where: { companyId_code: { companyId, code } } }))) return code;
  }
  throw new CoreError('All automatic competency codes of the company are used.');
}

export interface CompetencyInput { nameAz: string; nameEn: string; descriptionAz: string | null; descriptionEn: string | null; categoryId: number | null; scaleId: number; active: boolean }

export async function saveCompetency(companyId: number, id: number | null, input: CompetencyInput, user: AuditUser) {
  if (!input.nameAz.trim() || !input.nameEn.trim()) throw new CoreError('The name is required in Azerbaijani and English.');
  return db.$transaction(async (tx) => {
    const old = id ? await tx.competency.findFirst({ where: { id, companyId } }) : null;
    if (id && !old) throw new CoreError('The competency was not found.');
    const scale = await tx.competencyScale.findFirst({ where: { id: input.scaleId, companyId } });
    if (!scale) throw new CoreError('Choose a scale of the company.');
    if (!old || old.scaleId !== scale.id) {
      if (!scale.active) throw new CoreError('This scale is inactive and is not offered.');
      if (!(await tx.competencyScaleVersion.count({ where: { scaleId: scale.id, status: 'ACTIVE' } }))) throw new CoreError('This scale has no active version yet: activate its levels first.');
    }
    if (old && old.scaleId !== scale.id && (await tx.positionCompetencyItem.count({ where: { competencyId: old.id } }))) {
      throw new CoreError('The scale of a competency used in a profile is fixed. Create a new competency for another scale.');
    }
    if (input.categoryId !== null) {
      const cat = await tx.lookupValue.findFirst({ where: { id: input.categoryId, type: { code: SYSTEM_LOOKUPS.COMPETENCY_CATEGORY } } });
      if (!cat || (!cat.active && cat.id !== old?.categoryId)) throw new CoreError('Choose an active competency category.');
    }
    const data = { nameAz: input.nameAz.trim(), nameEn: input.nameEn.trim(), descriptionAz: input.descriptionAz, descriptionEn: input.descriptionEn, categoryId: input.categoryId, scaleId: scale.id, active: input.active };
    if (!old) {
      const code = await issueCompetencyCode(tx, companyId);
      const c = await tx.competency.create({ data: { companyId, code, createdBy: user.name, ...data } });
      await audit(user, { action: 'CREATE', entity: 'Competency', entityLabel: code, entityId: String(c.id), newValue: `${c.nameAz} · ${scale.code}`, newValueJson: { code, ...data }, description: 'Code issued automatically', moduleCode: 'competency' }, tx);
      return c;
    }
    const changes = (Object.keys(data) as (keyof typeof data)[]).filter((k) => (old[k] ?? null) !== (data[k] ?? null));
    const c = await tx.competency.update({ where: { id: old.id }, data });
    await audit(user, changes.map((k) => ({ action: 'UPDATE', entity: 'Competency', entityLabel: old.code, entityId: String(old.id), field: k, oldValue: old[k], newValue: data[k], moduleCode: 'competency' })), tx);
    return c;
  });
}

// ── profiles ───────────────────────────────────────────────────────────────────────────────────────────────

export type ProfileStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED' | 'DISCARDED';
const itemInclude = { competency: { include: { category: true } }, requiredLevel: true, scaleVersion: { include: { scale: true } } } as const;

/** Every version of a position's profile, newest first, with its lines in their order. */
export async function profileVersions(client: Client, companyId: number, positionId: number) {
  return client.positionCompetencyProfile.findMany({
    where: { companyId, positionId }, orderBy: { no: 'desc' },
    include: { items: { include: itemInclude, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } },
  });
}

/** The profile version in force for a position on a day (ACTIVE or a replaced one whose dates cover the day), or null. */
export async function profileOn(client: Client, companyId: number, positionId: number, day: Date) {
  return client.positionCompetencyProfile.findFirst({
    where: { companyId, positionId, status: { in: ['ACTIVE', 'ARCHIVED'] }, effectiveFrom: { lte: day }, OR: [{ effectiveTo: null }, { effectiveTo: { gte: day } }] },
    include: { items: { include: itemInclude, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } },
  });
}

async function lockedPosition(tx: Tx, companyId: number, positionId: number) {
  // one profile change of a position at a time (two drafts started at once would collide on the number)
  await tx.$queryRaw`SELECT "id" FROM "Position" WHERE "id" = ${positionId} AND "companyId" = ${companyId} FOR UPDATE`;
  return tx.position.findFirst({ where: { id: positionId, companyId, deletedAt: null } });
}

/** A new draft of a position's profile: a copy of the active version (lines, levels, weights, order), or empty. */
async function startDraft(tx: Tx, companyId: number, positionId: number, user: AuditUser) {
  const versions = await tx.positionCompetencyProfile.findMany({ where: { positionId }, orderBy: { no: 'desc' }, include: { items: true } });
  if (versions.some((v) => v.status === 'DRAFT')) throw new CoreError('The position already has a draft profile: edit that one.');
  const active = versions.find((v) => v.status === 'ACTIVE') ?? null;
  const no = (versions[0]?.no ?? 0) + 1;
  const draft = await tx.positionCompetencyProfile.create({ data: { companyId, positionId, no, basedOnId: active?.id ?? null, createdBy: user.name } });
  if (active?.items.length) {
    await tx.positionCompetencyItem.createMany({ data: active.items.map((i) => ({ companyId, profileId: draft.id, competencyId: i.competencyId, scaleVersionId: i.scaleVersionId, requiredLevelId: i.requiredLevelId, weight: i.weight, sortOrder: i.sortOrder })) });
  }
  return { draft, active };
}

export async function createProfileDraft(companyId: number, scope: Scope, positionId: number, user: AuditUser) {
  return db.$transaction(async (tx) => {
    const p = await lockedPosition(tx, companyId, positionId);
    if (!p || !inScope(scope, p)) throw new CoreError('The position was not found.');
    if (!p.active) throw new CoreError('The position is inactive: its profile history stays, but no new version is started.');
    const { draft, active } = await startDraft(tx, companyId, positionId, user);
    await audit(user, { action: 'CREATE', entity: 'Competency profile', entityLabel: `${p.pcode} · v${draft.no}`, entityId: String(draft.id), newValue: active ? `draft, copied from version ${active.no}` : 'draft, first profile', moduleCode: 'competency' }, tx);
    return draft;
  });
}

/** What adding a competency to a position will do. */
export type LinkState = 'ADD_TO_DRAFT' | 'NEW_DRAFT_FROM_ACTIVE' | 'NEW_PROFILE' | 'ALREADY_IN_DRAFT' | 'ALREADY_IN_NEW_DRAFT' | 'POSITION_INACTIVE' | 'NOT_FOUND';
export interface LinkRow { positionId: number; pcode: string; title: string; path: string; state: LinkState; draftNo: number | null; activeNo: number | null; activeLevel: string | null }
export interface LinkPlan { competencyId: number; levelId: number; weight: string | null; rows: LinkRow[]; stamp: string; ok: number }
export const LINK_APPLIES: LinkState[] = ['ADD_TO_DRAFT', 'NEW_DRAFT_FROM_ACTIVE', 'NEW_PROFILE'];

export const positionPath = (p: { unit1?: { name: string } | null; unit2?: { name: string } | null; unit3?: { name: string } | null }) =>
  [p.unit1?.name, p.unit2?.name, p.unit3?.name].filter(Boolean).join(' › ');

/**
 * A position as the link screens offer it: title, full structure path ('' = directly under the company — the screen
 * says so, no unit name is made up), PCODE, and where the competency stands in its profiles. One query with its
 * units and profiles included (Prisma batches the relations), never one query per position.
 */
export interface PositionChoice { id: number; pcode: string; title: string; path: string; active: boolean; draftNo: number | null; activeNo: number | null; inDraft: boolean; inActive: boolean }
const unitName = { select: { name: true } } as const;
export async function positionChoices(client: Client, where: Prisma.PositionWhereInput, competencyId: number, page: { skip?: number; take?: number } = {}): Promise<PositionChoice[]> {
  const rows = await client.position.findMany({ where, orderBy: [{ pcode: 'asc' }, { id: 'asc' }], ...page, include: {
    unit1: unitName, unit2: unitName, unit3: unitName,
    competencyProfiles: { where: { status: { in: ['DRAFT', 'ACTIVE'] } }, select: { status: true, no: true, items: { where: { competencyId }, select: { id: true } } } },
  } });
  return rows.map((p) => {
    const draft = p.competencyProfiles.find((x) => x.status === 'DRAFT'), active = p.competencyProfiles.find((x) => x.status === 'ACTIVE');
    return { id: p.id, pcode: p.pcode, title: p.titleDetail || p.title, path: positionPath(p), active: p.active && !p.deletedAt, draftNo: draft?.no ?? null, activeNo: active?.no ?? null, inDraft: !!draft?.items.length, inActive: !!active?.items.length };
  });
}

/** Positions offered for a new link: active, not deleted, of the company and within the scope — the live structure only (drafts and archives of the structure live in their own tables). */
export const linkablePositions = (companyId: number, scope: Scope, extra: Prisma.PositionWhereInput = {}): Prisma.PositionWhereInput =>
  ({ AND: [{ companyId, active: true, deletedAt: null }, positionWhere(scope), extra] });

/** The positions whose active or draft profile holds the competency (within the scope), deactivated ones included. */
export const linkedPositions = (companyId: number, scope: Scope, competencyId: number): Prisma.PositionWhereInput =>
  ({ AND: [{ companyId }, positionWhere(scope), { competencyProfiles: { some: { status: { in: ['DRAFT', 'ACTIVE'] }, items: { some: { competencyId } } } } }] });

/** The competency, its current scale version and the chosen level of it (a level of another scale is refused). */
async function linkTarget(client: Client, companyId: number, competencyId: number, levelId: number) {
  const c = await client.competency.findFirst({ where: { id: competencyId, companyId } });
  if (!c) throw new CoreError('The competency was not found.');
  if (!c.active) throw new CoreError('The competency is inactive and is not linked to new positions.');
  const v = await currentScaleVersion(client, c.scaleId);
  if (!v) throw new CoreError('The scale of the competency has no active version.');
  const level = v.levels.find((l) => l.id === levelId);
  if (!level) throw new CoreError('The required level must be a level of the competency’s scale.');
  return { c, v, level };
}

/** The plan of adding one competency (one required level, an optional weight) to positions. Reads only. */
export async function planLinks(client: Client, companyId: number, scope: Scope, competencyId: number, positionIds: number[], levelId: number, weightText: string | null): Promise<LinkPlan> {
  const weight = normaliseWeight(weightText);
  const ids = [...new Set(positionIds)].slice(0, 500);
  if (!ids.length) throw new CoreError('Choose at least one position.');
  await linkTarget(client, companyId, competencyId, levelId);
  const positions = await client.position.findMany({
    where: { AND: [{ id: { in: ids }, companyId, deletedAt: null }, positionWhere(scope)] },
    include: { unit1: true, unit2: true, unit3: true, competencyProfiles: { where: { status: { in: ['DRAFT', 'ACTIVE'] } }, include: { items: { where: { competencyId }, include: { requiredLevel: true } } } } },
  });
  const byId = new Map(positions.map((p) => [p.id, p]));
  const rows: LinkRow[] = ids.map((id) => {
    const p = byId.get(id);
    if (!p) return { positionId: id, pcode: '', title: '', path: '', state: 'NOT_FOUND', draftNo: null, activeNo: null, activeLevel: null };
    const draft = p.competencyProfiles.find((x) => x.status === 'DRAFT');
    const active = p.competencyProfiles.find((x) => x.status === 'ACTIVE');
    const base = { positionId: p.id, pcode: p.pcode, title: p.titleDetail || p.title, path: positionPath(p), draftNo: draft?.no ?? null, activeNo: active?.no ?? null, activeLevel: active?.items[0]?.requiredLevel.score ?? null };
    const nextNo = Math.max(0, ...p.competencyProfiles.map((x) => x.no)) + 1;
    if (!p.active) return { ...base, state: 'POSITION_INACTIVE' };
    if (draft) return { ...base, state: draft.items.length ? 'ALREADY_IN_DRAFT' : 'ADD_TO_DRAFT' };
    // a new draft is a copy of the active version, so a competency already in it would come twice
    if (active) return { ...base, draftNo: nextNo, state: active.items.length ? 'ALREADY_IN_NEW_DRAFT' : 'NEW_DRAFT_FROM_ACTIVE' };
    return { ...base, draftNo: nextNo, state: 'NEW_PROFILE' };
  });
  const stamp = createHash('sha256').update(JSON.stringify([competencyId, levelId, weight, rows.map((r) => [r.positionId, r.state, r.draftNo, r.activeNo])])).digest('hex').slice(0, 16);
  return { competencyId, levelId, weight, rows, stamp, ok: rows.filter((r) => LINK_APPLIES.includes(r.state)).length };
}

/**
 * Applies a plan the user saw: only when the plan made now is the same (stamp), so a draft started or activated in
 * the meantime is shown again instead of being acted on. `onlyDraft`: the profile screen adds to its existing draft
 * and never starts one by itself. Lines go to the end of the draft. Returns the number of lines added.
 */
export async function applyLinks(companyId: number, scope: Scope, competencyId: number, positionIds: number[], levelId: number, weightText: string | null, stamp: string, user: AuditUser, opts: { onlyDraft?: boolean } = {}) {
  return db.$transaction(async (tx) => {
    for (const id of [...new Set(positionIds)].sort((a, b) => a - b)) await tx.$queryRaw`SELECT "id" FROM "Position" WHERE "id" = ${id} AND "companyId" = ${companyId} FOR UPDATE`;
    const plan = await planLinks(tx, companyId, scope, competencyId, positionIds, levelId, weightText);
    if (plan.stamp !== stamp) throw new CoreError('The profiles changed since the check. Check the positions again before adding.');
    if (opts.onlyDraft && plan.rows.some((r) => r.state !== 'ADD_TO_DRAFT')) throw new CoreError('The position has no draft profile with room for this competency: start a draft version first.');
    const { c, v, level } = await linkTarget(tx, companyId, competencyId, levelId);
    let added = 0;
    for (const r of plan.rows) {
      if (!LINK_APPLIES.includes(r.state)) continue;
      let draft = await tx.positionCompetencyProfile.findFirst({ where: { positionId: r.positionId, status: 'DRAFT' } });
      if (!draft) {
        const made = await startDraft(tx, companyId, r.positionId, user);
        draft = made.draft;
        await audit(user, { action: 'CREATE', entity: 'Competency profile', entityLabel: `${r.pcode} · v${draft.no}`, entityId: String(draft.id), newValue: made.active ? `draft, copied from version ${made.active.no}` : 'draft, first profile', description: `Started to add competency ${c.code}`, moduleCode: 'competency' }, tx);
      }
      const last = await tx.positionCompetencyItem.aggregate({ where: { profileId: draft.id }, _max: { sortOrder: true } });
      const item = await tx.positionCompetencyItem.create({ data: { companyId, profileId: draft.id, competencyId: c.id, scaleVersionId: v.id, requiredLevelId: level.id, weight: plan.weight, sortOrder: (last._max.sortOrder ?? 0) + 1 } });
      await audit(user, { action: 'CREATE', entity: 'Competency profile line', entityLabel: `${r.pcode} · v${draft.no} · ${c.code}`, entityId: String(item.id), newValue: `level ${level.score}${plan.weight ? ` · weight ${plan.weight}` : ''}`, moduleCode: 'competency' }, tx);
      added++;
    }
    return added;
  });
}

async function draftOf(tx: Tx, companyId: number, scope: Scope, profileId: number) {
  const d = await tx.positionCompetencyProfile.findFirst({ where: { id: profileId, companyId }, include: { position: true } });
  if (!d || !inScope(scope, d.position)) throw new CoreError('The profile was not found.');
  if (d.status !== 'DRAFT') throw new CoreError('Only a draft profile changes: start a new draft version to edit the active one.');
  return d;
}

/** Changes the required level and the weight of a line of a draft. The level comes from the competency's current scale version. */
export async function updateItem(companyId: number, scope: Scope, itemId: number, levelId: number, weightText: string | null, user: AuditUser) {
  const weight = normaliseWeight(weightText);
  await db.$transaction(async (tx) => {
    const it = await tx.positionCompetencyItem.findFirst({ where: { id: itemId, companyId }, include: { competency: true, requiredLevel: true } });
    if (!it) throw new CoreError('The profile line was not found.');
    const d = await draftOf(tx, companyId, scope, it.profileId);
    const v = await currentScaleVersion(tx, it.competency.scaleId);
    // the line's own (older) scale version stays possible as long as its level is kept unchanged
    const level = v?.levels.find((l) => l.id === levelId) ?? (levelId === it.requiredLevelId ? it.requiredLevel : null);
    if (!level) throw new CoreError('The required level must be a level of the competency’s scale.');
    const scaleVersionId = level.scaleVersionId;
    await tx.positionCompetencyItem.update({ where: { id: it.id }, data: { requiredLevelId: level.id, scaleVersionId, weight } });
    const changes: [string, unknown, unknown][] = [];
    if (it.requiredLevelId !== level.id) changes.push(['requiredLevel', it.requiredLevel.score, level.score]);
    if (it.weight !== weight) changes.push(['weight', it.weight, weight]);
    await audit(user, changes.map(([field, o, n]) => ({ action: 'UPDATE', entity: 'Competency profile line', entityLabel: `${d.position.pcode} · v${d.no} · ${it.competency.code}`, entityId: String(it.id), field, oldValue: o, newValue: n, moduleCode: 'competency' })), tx);
  });
}

export async function removeItem(companyId: number, scope: Scope, itemId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const it = await tx.positionCompetencyItem.findFirst({ where: { id: itemId, companyId }, include: { competency: true, requiredLevel: true } });
    if (!it) throw new CoreError('The profile line was not found.');
    const d = await draftOf(tx, companyId, scope, it.profileId);
    await tx.positionCompetencyItem.delete({ where: { id: it.id } });
    await audit(user, { action: 'DELETE', entity: 'Competency profile line', entityLabel: `${d.position.pcode} · v${d.no} · ${it.competency.code}`, entityId: String(it.id), oldValue: `level ${it.requiredLevel.score}`, moduleCode: 'competency' }, tx);
  });
}

export async function moveItem(companyId: number, scope: Scope, itemId: number, dir: 'up' | 'down', user: AuditUser) {
  await db.$transaction(async (tx) => {
    const it = await tx.positionCompetencyItem.findFirst({ where: { id: itemId, companyId }, include: { competency: true } });
    if (!it) throw new CoreError('The profile line was not found.');
    const d = await draftOf(tx, companyId, scope, it.profileId);
    const lines = await tx.positionCompetencyItem.findMany({ where: { profileId: d.id }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
    const i = lines.findIndex((l) => l.id === it.id), j = dir === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= lines.length) return;
    [lines[i], lines[j]] = [lines[j], lines[i]];
    for (const [k, l] of lines.entries()) if (l.sortOrder !== k + 1) await tx.positionCompetencyItem.update({ where: { id: l.id }, data: { sortOrder: k + 1 } });
    await audit(user, { action: 'UPDATE', entity: 'Competency profile line', entityLabel: `${d.position.pcode} · v${d.no} · ${it.competency.code}`, entityId: String(it.id), field: 'sortOrder', oldValue: i + 1, newValue: j + 1, moduleCode: 'competency' }, tx);
  });
}

export async function setDraftDate(companyId: number, scope: Scope, profileId: number, day: string | null, user: AuditUser) {
  if (day && !DAY.test(day)) throw new CoreError('Enter the date as YYYY-MM-DD.');
  await db.$transaction(async (tx) => {
    const d = await draftOf(tx, companyId, scope, profileId);
    const next = day ? asDay(day) : null;
    if ((d.effectiveFrom?.getTime() ?? null) === (next?.getTime() ?? null)) return;
    await tx.positionCompetencyProfile.update({ where: { id: d.id }, data: { effectiveFrom: next } });
    await audit(user, { action: 'UPDATE', entity: 'Competency profile', entityLabel: `${d.position.pcode} · v${d.no}`, entityId: String(d.id), field: 'effectiveFrom', oldValue: d.effectiveFrom ? dayOf(d.effectiveFrom) : null, newValue: day, moduleCode: 'competency' }, tx);
  });
}

export async function discardDraft(companyId: number, scope: Scope, profileId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const d = await draftOf(tx, companyId, scope, profileId);
    await tx.positionCompetencyProfile.update({ where: { id: d.id }, data: { status: 'DISCARDED', discardedAt: new Date(), discardedBy: user.name } });
    await audit(user, { action: 'UPDATE', entity: 'Competency profile', entityLabel: `${d.position.pcode} · v${d.no}`, entityId: String(d.id), field: 'status', oldValue: 'DRAFT', newValue: 'DISCARDED', moduleCode: 'competency' }, tx);
  });
}

type ItemRow = Prisma.PositionCompetencyItemGetPayload<{ include: typeof itemInclude }>;
export interface DiffRow { competencyId: number; code: string; kind: 'ADDED' | 'REMOVED' | 'LEVEL' | 'WEIGHT' | 'LEVEL_WEIGHT' | 'SAME'; before: { level: string; weight: string | null } | null; after: { level: string; weight: string | null } | null }

/** The draft against the version it replaces: added, removed and changed lines. */
export function profileDiff(draft: ItemRow[], active: ItemRow[] | null): DiffRow[] {
  const was = new Map((active ?? []).map((i) => [i.competencyId, i]));
  const now = new Map(draft.map((i) => [i.competencyId, i]));
  const out: DiffRow[] = [];
  for (const i of draft) {
    const o = was.get(i.competencyId);
    const after = { level: i.requiredLevel.score, weight: i.weight };
    if (!o) { out.push({ competencyId: i.competencyId, code: i.competency.code, kind: 'ADDED', before: null, after }); continue; }
    const lv = o.requiredLevelId !== i.requiredLevelId, wt = o.weight !== i.weight;
    out.push({ competencyId: i.competencyId, code: i.competency.code, kind: lv && wt ? 'LEVEL_WEIGHT' : lv ? 'LEVEL' : wt ? 'WEIGHT' : 'SAME', before: { level: o.requiredLevel.score, weight: o.weight }, after });
  }
  for (const o of active ?? []) if (!now.has(o.competencyId)) out.push({ competencyId: o.competencyId, code: o.competency.code, kind: 'REMOVED', before: { level: o.requiredLevel.score, weight: o.weight }, after: null });
  return out;
}

export interface Issue { level: 'error' | 'warning'; text: string; vars?: Record<string, string | number> }

/** Why a draft cannot be activated (errors) and what is worth knowing first (warnings). */
export function activationIssues(position: { active: boolean }, draft: { effectiveFrom: Date | null; items: ItemRow[] }, active: { effectiveFrom: Date | null } | null): Issue[] {
  const out: Issue[] = [];
  if (!position.active) out.push({ level: 'error', text: 'The position is inactive: a new profile version is not activated.' });
  if (!draft.items.length) out.push({ level: 'error', text: 'The draft has no competency.' });
  if (!draft.effectiveFrom) out.push({ level: 'error', text: 'Set the date the version is in force from.' });
  else if (active?.effectiveFrom && draft.effectiveFrom <= active.effectiveFrom) out.push({ level: 'error', text: 'The new version must start after the active version started ({date}).', vars: { date: dayOf(active.effectiveFrom) } });
  for (const i of draft.items) if (!i.competency.active) out.push({ level: 'error', text: 'Competency {code} is inactive: remove it from the draft.', vars: { code: i.competency.code } });
  const weighted = draft.items.filter((i) => i.weight !== null).length;
  if (weighted && weighted < draft.items.length) out.push({ level: 'error', text: 'Give every competency a weight, or none of them.' });
  const scales = new Set(draft.items.map((i) => i.scaleVersion.scaleId));
  if (scales.size > 1) out.push({ level: 'warning', text: 'The profile uses more than one scale. Until a rule for combining scales is approved, a final score is computed only over one scale.' });
  for (const i of draft.items) if (i.scaleVersion.status === 'ARCHIVED') out.push({ level: 'warning', text: 'Competency {code} keeps a level of an older scale version ({version}); choose its level again to use the current one.', vars: { code: i.competency.code, version: `v${i.scaleVersion.no}` } });
  return out;
}

/**
 * Activates a draft: the version in force so far ends the day before (ARCHIVED, kept with its dates) and the draft is
 * in force from its date. Refused with the reasons of activationIssues.
 */
export async function activateProfile(companyId: number, scope: Scope, profileId: number, user: AuditUser) {
  return db.$transaction(async (tx) => {
    const head = await tx.positionCompetencyProfile.findFirst({ where: { id: profileId, companyId } });
    if (!head) throw new CoreError('The profile was not found.');
    await lockedPosition(tx, companyId, head.positionId);
    const d = await draftOf(tx, companyId, scope, profileId);
    const items = await tx.positionCompetencyItem.findMany({ where: { profileId: d.id }, include: itemInclude, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
    const active = await tx.positionCompetencyProfile.findFirst({ where: { positionId: d.positionId, status: 'ACTIVE' }, include: { items: { include: itemInclude } } });
    const errors = activationIssues(d.position, { effectiveFrom: d.effectiveFrom, items }, active).filter((i) => i.level === 'error');
    if (errors.length) throw new CoreError(errors[0].text.replace(/\{(\w+)\}/g, (_, k) => String(errors[0].vars?.[k] ?? '')));
    const now = new Date();
    if (active) await tx.positionCompetencyProfile.update({ where: { id: active.id }, data: { status: 'ARCHIVED', effectiveTo: minusDay(d.effectiveFrom!), archivedAt: now } });
    await tx.positionCompetencyProfile.update({ where: { id: d.id }, data: { status: 'ACTIVE', activatedAt: now, activatedBy: user.name } });
    const diff = profileDiff(items, active?.items ?? null).filter((r) => r.kind !== 'SAME');
    await audit(user, { action: 'ACTIVATE', entity: 'Competency profile', entityLabel: `${d.position.pcode} · v${d.no}`, entityId: String(d.id),
      oldValue: active ? `v${active.no} (in force until ${dayOf(minusDay(d.effectiveFrom!))})` : null, newValue: `v${d.no} in force from ${dayOf(d.effectiveFrom!)} · ${items.length} competencies`,
      newValueJson: { from: dayOf(d.effectiveFrom!), changes: diff }, moduleCode: 'competency' }, tx);
    return d;
  });
}

// ── preparing G2: the position and profile of an employee on a reference day ──────────────────────────────────

export type TargetResult =
  | { ok: true; assignmentId: number; isPrimary: boolean; positionId: number; profileId: number; profileNo: number }
  | { ok: false; reason: 'NO_ASSIGNMENT' | 'MULTIPLE_PRIMARY' | 'ASSIGNMENT_NOT_IN_FORCE' | 'NO_PROFILE'; positionId?: number };

/**
 * What a competency assessment of an employee on a reference day would rest on — found by the server, never taken
 * from the request: the primary assignment in force that day (or the additional one chosen explicitly), its position
 * and the profile version in force that day. No first-of-many choice: two primary assignments that day are refused.
 */
export async function resolveAssessmentTarget(client: Client, companyId: number, employeeId: number, day: Date, assignmentId?: number | null): Promise<TargetResult> {
  const inForce = { companyId, employeeId, startDate: { lte: day }, OR: [{ endDate: null }, { endDate: { gte: day } }] };
  let a;
  if (assignmentId) {
    a = await client.employeeAssignment.findFirst({ where: { id: assignmentId, ...inForce } });
    if (!a) return { ok: false, reason: 'ASSIGNMENT_NOT_IN_FORCE' };
  } else {
    const primary = await client.employeeAssignment.findMany({ where: { ...inForce, isPrimary: true }, take: 2 });
    if (!primary.length) return { ok: false, reason: 'NO_ASSIGNMENT' };
    if (primary.length > 1) return { ok: false, reason: 'MULTIPLE_PRIMARY' };
    a = primary[0];
  }
  const profile = await profileOn(client, companyId, a.positionId, day);
  if (!profile) return { ok: false, reason: 'NO_PROFILE', positionId: a.positionId };
  return { ok: true, assignmentId: a.id, isPrimary: a.isPrimary, positionId: a.positionId, profileId: profile.id, profileNo: profile.no };
}
