// The administrator's DRAFT of the structure coding map (roadmap B4.4, docs/09 §2.4–§2.6, §6.0).
// Decisions are kept in their own tables (StructureMapDraft…): making a draft NEVER writes to OrgUnit,
// Curation, positions or any grading input. A ready BRANCH of it is approved and applied by applyBranch(): only then do units get
// their coding level and two-digit code (src/core/structure-codes.ts). Every change is audited.
//
// Staleness: a draft remembers the fingerprint of the structure it was made on (baseHash). When the
// structure, the scheme or the curations change afterwards, the draft is stale: it must be reviewed and
// re-based before it could ever be applied.

import { createHash } from 'node:crypto';
import { db, type Tx } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { CoreError } from './lookups';
import { APPROVED_LEVELS, formatPcode, prefixCollisions, prefixOf, type CodedUnit } from './coding';
import { ambiguousStructures, proposeLevels, type Proposal } from './coding-proposals';
import { consistencyReport } from './consistency';
import { lockStructure } from './structure-rules';
import { issueUnitCode, previewBases } from './structure-codes';
import { curationAt } from './curation';

type Client = Tx | typeof db;
const ENTITY = 'Structure map draft';

/** Fingerprint of everything a draft depends on: the tree, the coding fields, the scheme, the curations. */
export async function structureHash(tx: Client, companyId: number): Promise<string> {
  const [units, segments, curations] = await Promise.all([
    tx.orgUnit.findMany({ where: { companyId }, orderBy: { id: 'asc' }, select: { id: true, parentId: true, level: true, type: true, active: true, deletedAt: true, segmentId: true, segmentCode: true } }),
    tx.codeSegment.findMany({ where: { scheme: { companyId } }, orderBy: { id: 'asc' }, select: { id: true, position: true, code: true, active: true } }),
    tx.curation.findMany({ where: { companyId }, orderBy: { id: 'asc' }, select: { orgUnitId: true, headPositionId: true } }),
  ]);
  return createHash('sha256').update(JSON.stringify([units, segments, curations])).digest('hex').slice(0, 24);
}

async function lockDraft(tx: Tx, companyId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`structure-draft:${companyId}`}))`;
}

export const openDraft = (companyId: number, tx: Client = db) => tx.structureMapDraft.findFirst({ where: { companyId, status: 'OPEN' }, orderBy: { id: 'desc' } });

async function requireOpenDraft(tx: Tx, companyId: number, draftId: number) {
  const d = await tx.structureMapDraft.findFirst({ where: { id: draftId, companyId } });
  if (!d || d.status !== 'OPEN') throw new CoreError('The draft is not open any more.');
  return d;
}

// ───────────────────────────── the coding scheme (configuration; it maps nothing by itself)

/** Creates the company's scheme from the approved levels (KK DD SS BB AA), not enabled. */
export async function prepareScheme(companyId: number, user: AuditUser) {
  return db.$transaction(async (tx) => {
    await lockDraft(tx, companyId);
    if (await tx.codeScheme.findUnique({ where: { companyId } })) throw new CoreError('The coding scheme already exists.');
    const scheme = await tx.codeScheme.create({ data: { companyId, segments: { create: APPROVED_LEVELS.map((l) => ({ ...l })) } }, include: { segments: true } });
    await audit(user, { action: 'CREATE', entity: 'Coding scheme', entityLabel: `company ${companyId}`, entityId: String(scheme.id), newValue: scheme.segments.map((s) => `${s.position} ${s.code} ${s.nameAz}`).join(', '), moduleCode: 'core', companyId }, tx);
    return scheme;
  });
}

/** Display names of a level. Position and code are fixed: drafts and codes refer to them. */
export async function renameSegment(companyId: number, segmentId: number, input: { nameAz: string; nameEn: string }, user: AuditUser) {
  const nameAz = input.nameAz.trim(), nameEn = input.nameEn.trim();
  if (!nameAz || !nameEn) throw new CoreError('Both names are required.');
  const before = await db.codeSegment.findFirst({ where: { id: segmentId, scheme: { companyId } } });
  if (!before) throw new CoreError('Record not found.');
  await db.codeSegment.update({ where: { id: segmentId }, data: { nameAz, nameEn } });
  await audit(user, (['nameAz', 'nameEn'] as const).filter((k) => before[k] !== { nameAz, nameEn }[k])
    .map((k) => ({ action: 'UPDATE', entity: 'Coding level', entityLabel: before.code, entityId: String(segmentId), field: k, oldValue: before[k], newValue: { nameAz, nameEn }[k], moduleCode: 'core', companyId })));
}

// ───────────────────────────── the draft

export async function startDraft(companyId: number, user: AuditUser) {
  return db.$transaction(async (tx) => {
    await lockDraft(tx, companyId);
    const open = await openDraft(companyId, tx);
    if (open) return open;
    if (!(await tx.codeScheme.findUnique({ where: { companyId } }))) throw new CoreError('Prepare the coding scheme first.');
    const d = await tx.structureMapDraft.create({ data: { companyId, baseHash: await structureHash(tx, companyId), createdBy: user.name } });
    await audit(user, { action: 'CREATE', entity: ENTITY, entityLabel: `draft ${d.id}`, entityId: String(d.id), moduleCode: 'core', companyId }, tx);
    return d;
  });
}

export async function discardDraft(companyId: number, draftId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    await lockDraft(tx, companyId);
    await requireOpenDraft(tx, companyId, draftId);
    await tx.structureMapDraft.update({ where: { id: draftId }, data: { status: 'DISCARDED', updatedBy: user.name } });
    await audit(user, { action: 'UPDATE', entity: ENTITY, entityLabel: `draft ${draftId}`, entityId: String(draftId), field: 'status', oldValue: 'OPEN', newValue: 'DISCARDED', moduleCode: 'core', companyId }, tx);
  });
}

/** After reviewing a stale draft against the current structure: it is based on the structure as it is now. */
export async function rebaseDraft(companyId: number, draftId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    await lockDraft(tx, companyId);
    const d = await requireOpenDraft(tx, companyId, draftId);
    const now = await structureHash(tx, companyId);
    if (now === d.baseHash) return;
    await tx.structureMapDraft.update({ where: { id: draftId }, data: { baseHash: now, updatedBy: user.name } });
    await audit(user, { action: 'UPDATE', entity: ENTITY, entityLabel: `draft ${draftId}`, entityId: String(draftId), field: 'baseHash', oldValue: d.baseHash, newValue: now, moduleCode: 'core', companyId }, tx);
  });
}

export type DecisionInput = { decision: 'UNDECIDED' } | { decision: 'EXCLUDED' } | { decision: 'LEVEL'; segmentId: number; curationId: number | null };

/** The decision for one unit: a coding level (optionally below a planned curation), not coded, or none yet. */
export async function setUnitDecision(companyId: number, draftId: number, orgUnitId: number, input: DecisionInput, user: AuditUser) {
  await db.$transaction(async (tx) => {
    await lockDraft(tx, companyId);
    await requireOpenDraft(tx, companyId, draftId);
    const unit = await tx.orgUnit.findFirst({ where: { id: orgUnitId, companyId, deletedAt: null } });
    if (!unit) throw new CoreError('Unit not found.');
    if (unit.segmentCode !== null) throw new CoreError('This unit is coded in the active structure already; changing its coding level or code is not available yet.');
    if (input.decision === 'LEVEL' && input.curationId !== null) throw new CoreError('Curations are persons with dated assignments now (Curation page), not a place in the draft.');
    const before = await tx.structureMapDraftUnit.findUnique({ where: { draftId_orgUnitId: { draftId, orgUnitId } }, include: { segment: true } });
    const show = (r: { decision: string; segment?: { code: string } | null; curationId?: number | null } | null) => (r ? `${r.decision}${r.segment ? ` ${r.segment.code}` : ''}${r.curationId ? ` below planned curation ${r.curationId}` : ''}` : 'UNDECIDED');
    let after: string;
    if (input.decision === 'UNDECIDED') {
      if (!before) return;
      await tx.structureMapDraftUnit.delete({ where: { id: before.id } });
      after = 'UNDECIDED';
    } else if (input.decision === 'EXCLUDED') {
      const data = { decision: 'EXCLUDED', segmentId: null, curationId: null, updatedBy: user.name };
      await tx.structureMapDraftUnit.upsert({ where: { draftId_orgUnitId: { draftId, orgUnitId } }, create: { draftId, orgUnitId, ...data }, update: data });
      after = 'EXCLUDED';
    } else {
      const segment = await tx.codeSegment.findFirst({ where: { id: input.segmentId, scheme: { companyId }, active: true } });
      if (!segment) throw new CoreError('Choose a coding level of the company’s scheme.');
      if (segment.position === 1) throw new CoreError('KK is the code of a curation head (a person), not a coding level of a unit: give the unit to a head on the Curation page.');
      if (input.curationId !== null) {
        if (!(await tx.structureMapDraftCuration.findFirst({ where: { id: input.curationId, draftId } }))) throw new CoreError('The planned curation was not found in this draft.');
        // only a top unit can be placed below a curation here; anything else would be a move of the tree
        if (unit.parentId !== null) throw new CoreError('Only a top unit can be placed below a curation in a draft; moving a unit inside the tree is a separate operation.');
        if (segment.position === 1) throw new CoreError('A curation cannot be placed below another curation.');
      }
      const data = { decision: 'LEVEL', segmentId: segment.id, curationId: input.curationId, updatedBy: user.name };
      await tx.structureMapDraftUnit.upsert({ where: { draftId_orgUnitId: { draftId, orgUnitId } }, create: { draftId, orgUnitId, ...data }, update: data });
      after = show({ decision: 'LEVEL', segment, curationId: input.curationId });
    }
    await tx.structureMapDraft.update({ where: { id: draftId }, data: { updatedBy: user.name } });
    await audit(user, { action: 'UPDATE', entity: ENTITY, entityLabel: `draft ${draftId} · ${unit.code ?? unit.id}`, entityId: String(draftId), orgUnitId, field: 'decision', oldValue: show(before), newValue: after, moduleCode: 'core', companyId }, tx);
  });
}

/**
 * Planned curations of a draft (the earlier model: a curation as a top unit, its head a position) are
 * replaced by curation heads — persons with dated assignments (src/core/curation.ts). No new ones are made;
 * the database refuses them as well. Existing rows (there were none) stay readable and can be removed.
 */
export async function saveDraftCuration(_companyId: number, _draftId: number, _id: number | null, _input: { nameAz: string; nameEn: string | null; headPositionId: number | null }, _user: AuditUser): Promise<never> {
  throw new CoreError('Curations are persons with dated assignments now (Curation page), not a place in the draft.');
}

export async function deleteDraftCuration(companyId: number, draftId: number, id: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    await lockDraft(tx, companyId);
    await requireOpenDraft(tx, companyId, draftId);
    const c = await tx.structureMapDraftCuration.findFirst({ where: { id, draftId }, include: { _count: { select: { units: true } } } });
    if (!c) throw new CoreError('Record not found.');
    if (c._count.units) throw new CoreError('Units are planned below this curation; change their decision first.');
    await tx.structureMapDraftCuration.delete({ where: { id } });
    await tx.structureMapDraft.update({ where: { id: draftId }, data: { updatedBy: user.name } });
    await audit(user, { action: 'DELETE', entity: 'Planned curation', entityLabel: c.nameAz, entityId: String(id), moduleCode: 'core', companyId }, tx);
  });
}

// ───────────────────────────── evaluation (read-only)

export type IssueCode = 'PENDING' | 'UNDECIDED' | 'ORDER' | 'ABOVE_NOT_MAPPED' | 'FIRST_LEVEL_NOT_TOP' | 'OVERFLOW' | 'DUPLICATE_PREFIX' | 'DEEPER_THAN_THREE' | 'NO_CURATOR';
export const ISSUE_TEXT: Record<IssueCode, string> = {
  PENDING: 'Pending decision: the structure chain of its positions differs from the tree',
  UNDECIDED: 'No decision yet',
  ORDER: 'The coding level is not below the level of the unit above it',
  ABOVE_NOT_MAPPED: 'A unit above it is not mapped (no decision or not coded): its code would not be unique',
  FIRST_LEVEL_NOT_TOP: 'The first coding level (curation) is only possible for a top unit',
  OVERFLOW: 'More than 99 units on one level below one parent',
  DUPLICATE_PREFIX: 'Another unit would get the same prefix',
  DEEPER_THAN_THREE: 'Placing it below a curation makes the structure deeper than three levels, which the active structure does not support yet',
  NO_CURATOR: 'The planned curation has no curator position yet',
};

/** Why a branch cannot be applied: the unit concerned (if any) and a fixed reason text. */
export interface BranchBlocker { unit: string | null; reason: string }
export const BRANCH_REASON = {
  NO_DRAFT: 'There is no open draft.',
  STALE: 'The draft is stale: the structure, the scheme or the curations changed after it was made. Review it and base it on the current structure first.',
  TOP_UNDECIDED: 'no coding level is chosen for the top unit of this branch',
  TOP_EXCLUDED: 'the top unit of this branch is marked as not coded, so nothing below it can get a code',
  CURATION_CLOSED: 'KK is the code of a curation head (a person), not a coding level of a unit: give the unit to a head on the Curation page',
} as const;

export interface DraftRow {
  unit: { id: number; code: string | null; name: string; type: string; level: number; parentId: number | null; depth: number; homePositions: number; chainPositions: number };
  proposal: Proposal;
  /** APPLIED: the unit has its coding level and code in the active structure (no longer a draft decision). */
  decision: { kind: 'UNDECIDED' | 'EXCLUDED' | 'LEVEL' | 'APPLIED'; segment: { id: number; code: string; position: number } | null; curationId: number | null };
  /** APPLIED: the code in the active structure; LEVEL: a preview that reserves nothing */
  previewCode: string | null;
  previewPrefix: string | null;
  issues: IssueCode[];
}
export interface Branch { root: DraftRow['unit']; ready: boolean; unitIds: number[]; leftOut: number[]; blockers: BranchBlocker[] }

/** What stays closed in this step, whatever the draft says. */
export const CLOSED_IN_THIS_STEP = [
  'Changing the curation head of units whose positions have automatic PCODEs is not available yet: it changes their KK and needs the re-coding step with a preview and an approval.',
  'A structure deeper than three levels is not available yet (database limit, forms, import, home unit, access scope, B0, grading attributes).',
  'A position without a unit is not available yet: the form requires Structure 1 and the grading reads it.',
  'Moving a coded unit, or a position with an automatic PCODE, is not available yet (it needs a new code with a history).',
  'The 290 existing position codes are converted in a later step.',
];

const unitLabel = (u: { id: number; code: string | null; name: string }) => `${u.code ?? `#${u.id}`} ${u.name}`;

export async function evaluateDraft(companyId: number, client: Client = db) {
  const draft = await openDraft(companyId, client);
  const scheme = await client.codeScheme.findUnique({ where: { companyId }, include: { segments: { orderBy: { position: 'asc' } } } });
  const units = await client.orgUnit.findMany({ where: { companyId, deletedAt: null }, orderBy: [{ level: 'asc' }, { name: 'asc' }, { id: 'asc' }], include: { segment: { select: { id: true, code: true, position: true } }, _count: { select: { homePositions: true, positions1: true, positions2: true, positions3: true } } } });
  const structure = (await consistencyReport(companyId, null)).filter((i) => i.relation === 'structure');
  const pending = new Set<number>();
  for (const i of structure) {
    const p = await client.position.findUnique({ where: { id: i.id }, select: { unit1Id: true, unit2Id: true, unit3Id: true, orgUnitId: true } });
    [p?.unit1Id, p?.unit2Id, p?.unit3Id, p?.orgUnitId].forEach((x) => x && pending.add(x));
  }
  const proposals = proposeLevels(units, pending);
  const decisions = draft ? await client.structureMapDraftUnit.findMany({ where: { draftId: draft.id }, include: { segment: true } }) : [];
  const curations = draft ? await client.structureMapDraftCuration.findMany({ where: { draftId: draft.id }, orderBy: { id: 'asc' }, include: { headPosition: { select: { id: true, pcode: true, title: true, titleDetail: true } } } }) : [];
  const bases = await previewBases(client, companyId);
  const kkOf = new Map([...(await curationAt(client, companyId)).entries()].map(([id, e]) => [id, e.code]));
  const byDecision = new Map(decisions.map((d) => [d.orgUnitId, d]));
  const byId = new Map(units.map((u) => [u.id, u]));
  const applied = (id: number | null) => { const u = id !== null ? byId.get(id) : undefined; return !!u && u.segmentId !== null && u.segmentCode !== null; };
  const firstSegment = scheme?.segments[0];
  const firstPos = firstSegment?.position ?? 1;
  const depth = (id: number) => { let d = 0; for (let u = byId.get(id); u && d < 50; u = u.parentId !== null ? byId.get(u.parentId) : undefined) d++; return d; };

  // the planned tree: the active coding where a unit has it, the draft decisions elsewhere, and the planned
  // curations as extra top nodes (negative ids)
  const coded: (CodedUnit & { segmentId: number | null })[] = [];
  const parentOf = (u: (typeof units)[number]) => { const d = byDecision.get(u.id); return u.parentId ?? (d?.curationId ? -d.curationId : null); };
  for (const c of curations) coded.push({ id: -c.id, parentId: null, segmentPosition: firstPos, segmentCode: null, segmentId: firstSegment?.id ?? null });
  for (const u of units) {
    if (applied(u.id)) { coded.push({ id: u.id, parentId: u.parentId, segmentPosition: u.segment!.position, segmentCode: u.segmentCode, segmentId: u.segmentId }); continue; }
    const d = byDecision.get(u.id);
    coded.push({ id: u.id, parentId: parentOf(u), segmentPosition: d?.decision === 'LEVEL' ? d.segment!.position : null, segmentCode: null, segmentId: d?.decision === 'LEVEL' ? d.segmentId : null });
  }
  // preview codes: per planned parent and level, after the codes already used there, by id — never by
  // screen order or name; nothing is reserved (the codes are issued when a branch is applied)
  const groups = new Map<string, typeof coded>();
  for (const c of coded) if (c.segmentPosition !== null && c.segmentCode === null) { const k = `${c.parentId ?? 0}|${c.segmentId}`; groups.set(k, [...(groups.get(k) ?? []), c]); }
  const overflow = new Set<number>();
  for (const [k, list] of groups) {
    const base = k.startsWith('-') ? 0 : bases.get(k) ?? 0;
    list.sort((a, b) => (a.id < 0 && b.id < 0 ? b.id - a.id : a.id < 0 ? -1 : b.id < 0 ? 1 : a.id - b.id)).forEach((c, i) => { const n = base + i + 1; if (n > 99) overflow.add(c.id); else c.segmentCode = String(n).padStart(2, '0'); });
  }
  const codedMap = new Map(coded.map((c) => [c.id, c]));
  const collisions = prefixCollisions(coded);
  const duplicate = new Set(collisions.duplicates.flatMap((d) => d.unitIds));

  const rows: DraftRow[] = units.map((u) => {
    const unit = { id: u.id, code: u.code, name: u.name, type: u.type, level: u.level, parentId: u.parentId, depth: depth(u.id), homePositions: u._count.homePositions, chainPositions: u._count.positions1 + u._count.positions2 + u._count.positions3 };
    const c = codedMap.get(u.id)!;
    const fmt = (prefix: string) => formatPcode((kkOf.get(u.id) ?? '00') + prefix.slice(2) + '000').slice(0, -6);
    if (applied(u.id)) {
      const r = prefixOf(u.id, codedMap);
      return { unit, proposal: proposals.get(u.id)!, decision: { kind: 'APPLIED', segment: u.segment, curationId: null }, previewCode: u.segmentCode, previewPrefix: r.ok ? fmt(r.prefix) : null, issues: [] };
    }
    const d = byDecision.get(u.id);
    const issues: IssueCode[] = [];
    if (pending.has(u.id)) issues.push('PENDING');
    if (!d) issues.push('UNDECIDED');
    let prefix: string | null = null;
    if (d?.decision === 'LEVEL') {
      const parent = parentOf(u);
      let above = parent !== null ? codedMap.get(parent) : undefined;
      while (above && above.segmentPosition === null) above = above.parentId !== null ? codedMap.get(above.parentId) : undefined;
      if (above && above.segmentPosition !== null && above.segmentPosition >= d.segment!.position) issues.push('ORDER');
      if (d.segment!.position === firstPos && u.parentId !== null) issues.push('FIRST_LEVEL_NOT_TOP');
      const r = prefixOf(u.id, codedMap);
      if (r.ok) prefix = r.prefix; else if (r.problem === 'ANCESTOR_NOT_MAPPED') issues.push('ABOVE_NOT_MAPPED'); else if (r.problem === 'LEVEL_ORDER' && !issues.includes('ORDER')) issues.push('ORDER');
      if (overflow.has(u.id)) issues.push('OVERFLOW');
      if (duplicate.has(u.id)) issues.push('DUPLICATE_PREFIX');
      if (d.curationId !== null) issues.push('DEEPER_THAN_THREE');
    }
    return {
      unit, proposal: proposals.get(u.id)!,
      decision: { kind: (d?.decision as 'LEVEL' | 'EXCLUDED' | undefined) ?? 'UNDECIDED', segment: d?.segment ? { id: d.segment.id, code: d.segment.code, position: d.segment.position } : null, curationId: d?.curationId ?? null },
      previewCode: c.segmentCode, previewPrefix: prefix ? fmt(prefix) : null, issues,
    };
  });
  const currentHash = await structureHash(client, companyId);
  const stale = !!draft && draft.baseHash !== currentHash;
  const notApplied = rows.filter((r) => r.decision.kind !== 'APPLIED');
  const count = (code: IssueCode) => notApplied.filter((r) => r.issues.includes(code)).length;
  const blockers = (['PENDING', 'UNDECIDED', 'ORDER', 'ABOVE_NOT_MAPPED', 'FIRST_LEVEL_NOT_TOP', 'OVERFLOW', 'DUPLICATE_PREFIX', 'DEEPER_THAN_THREE'] as IssueCode[]).map((code) => ({ code, count: count(code) })).filter((x) => x.count > 0);
  if (curations.some((c) => !c.headPositionId)) blockers.push({ code: 'NO_CURATOR', count: curations.filter((c) => !c.headPositionId).length });

  // branches that can be applied on their own: a unit that is not coded yet, directly below a coded unit
  // (or on top), with the connected units below it that have a coding level in the draft. Units of the
  // branch without a decision, or not coded, stay as they are — and so does everything below them.
  const rowOf = new Map(rows.map((r) => [r.unit.id, r]));
  const kids = new Map<number, number[]>();
  for (const u of units) if (u.parentId !== null) kids.set(u.parentId, [...(kids.get(u.parentId) ?? []), u.id]);
  const subtree = (id: number): number[] => [id, ...(kids.get(id) ?? []).flatMap(subtree)];
  const branches: Branch[] = rows.filter((r) => r.decision.kind !== 'APPLIED' && (r.unit.parentId === null || applied(r.unit.parentId))).map((top) => {
    const unitIds: number[] = [], leftOut: number[] = [], why: BranchBlocker[] = [];
    if (top.decision.kind === 'LEVEL') {
      for (const queue = [top.unit.id]; queue.length;) {
        const id = queue.shift()!;
        unitIds.push(id);
        for (const k of kids.get(id) ?? []) { if (rowOf.get(k)!.decision.kind === 'LEVEL') queue.push(k); else leftOut.push(...subtree(k)); }
      }
    } else leftOut.push(...subtree(top.unit.id));
    if (!draft) why.push({ unit: null, reason: BRANCH_REASON.NO_DRAFT });
    else if (stale) why.push({ unit: null, reason: BRANCH_REASON.STALE });
    if (top.decision.kind === 'UNDECIDED') why.push({ unit: unitLabel(top.unit), reason: BRANCH_REASON.TOP_UNDECIDED });
    if (top.decision.kind === 'EXCLUDED') why.push({ unit: unitLabel(top.unit), reason: BRANCH_REASON.TOP_EXCLUDED });
    for (const id of unitIds) {
      const r = rowOf.get(id)!;
      for (const i of r.issues) if (i !== 'UNDECIDED') why.push({ unit: unitLabel(r.unit), reason: ISSUE_TEXT[i] });
      if (r.decision.segment?.position === firstPos && !r.issues.includes('DEEPER_THAN_THREE')) why.push({ unit: unitLabel(r.unit), reason: BRANCH_REASON.CURATION_CLOSED });
    }
    return { root: top.unit, ready: unitIds.length > 0 && why.length === 0, unitIds, leftOut, blockers: why };
  });
  return {
    draft, stale, scheme, rows, curations, blockers, branches, closed: CLOSED_IN_THIS_STEP,
    ambiguous: ambiguousStructures(units).map((a) => ({ kind: a.kind, units: a.unitIds.map((id) => rows.find((r) => r.unit.id === id)!.unit) })),
    unmappedAbove: collisions.unmappedAbove.filter((id) => id > 0),
  };
}

// ───────────────────────────── applying a branch (approval)

/**
 * Approves and applies one ready branch of the open draft: every unit of it gets its coding level and its
 * next two-digit code (UnitCodeCounter, ledger), in ONE transaction with the structure locked — a refusal
 * or an error leaves no level, code or counter behind. Refused when the draft is stale or was changed
 * after the page was opened (`seenVersion`). The full prefixes of all coded units are checked again on
 * the server before the end. Audited per unit and as one apply.
 */
export async function applyBranch(companyId: number, draftId: number, rootId: number, seenVersion: string | null, user: AuditUser) {
  return db.$transaction(async (tx) => {
    await lockDraft(tx, companyId);
    // positions are saved with the structure locked FOR SHARE: they wait for the apply, and it for them
    await lockStructure(tx, companyId, 'UPDATE');
    const d = await requireOpenDraft(tx, companyId, draftId);
    if (seenVersion && d.updatedAt.toISOString() !== seenVersion) throw new CoreError('The draft was changed after this page was opened. Reload the page and check the branch again.');
    if ((await structureHash(tx, companyId)) !== d.baseHash) throw new CoreError(BRANCH_REASON.STALE);
    const ev = await evaluateDraft(companyId, tx);
    const branch = ev.branches.find((b) => b.root.id === rootId);
    if (!branch) throw new CoreError('This unit is not the top of a branch that can be applied: it is coded already, or the unit above it is not coded yet.');
    if (!branch.ready) throw new CoreError(`This branch cannot be applied: ${branch.blockers.map((b) => (b.unit ? `${b.unit}: ${b.reason}` : b.reason)).join('; ')}`);
    const units = new Map((await tx.orgUnit.findMany({ where: { id: { in: branch.unitIds } } })).map((u) => [u.id, u]));
    const decisions = new Map((await tx.structureMapDraftUnit.findMany({ where: { draftId, orgUnitId: { in: branch.unitIds } }, include: { segment: true } })).map((x) => [x.orgUnitId, x]));
    const label = (id: number | null) => { const u = id !== null ? units.get(id) ?? ev.rows.find((r) => r.unit.id === id)?.unit : undefined; return u ? unitLabel(u) : 'the top'; };
    const done: { unitId: number; label: string; segment: string; code: string }[] = [];
    // top-down (the parent's code first), in id order within a parent and level — as the preview
    const order = [...branch.unitIds].sort((a, b) => units.get(a)!.level - units.get(b)!.level || a - b);
    for (const id of order) {
      const u = units.get(id)!, dec = decisions.get(id)!;
      const code = await issueUnitCode(tx, { companyId, unit: u, segmentId: dec.segmentId!, draftId, parentLabel: label(u.parentId) }, user);
      await tx.orgUnit.update({ where: { id }, data: { segmentId: dec.segmentId, segmentCode: code } });
      done.push({ unitId: id, label: unitLabel(u), segment: dec.segment!.code, code });
      await audit(user, { action: 'UPDATE', entity: 'Organisational unit', entityLabel: u.code ?? u.name, entityId: String(id), orgUnitId: id, field: 'segmentCode', oldValue: null, newValue: `${dec.segment!.code} ${code}`, moduleCode: 'core', companyId }, tx);
    }
    // the server's own check of the full prefixes: unique, and no coded unit below one that is not coded
    const all = await tx.orgUnit.findMany({ where: { companyId, deletedAt: null }, select: { id: true, parentId: true, segmentCode: true, segment: { select: { position: true } } } });
    const check = prefixCollisions(all.map((u) => ({ id: u.id, parentId: u.parentId, segmentPosition: u.segment?.position ?? null, segmentCode: u.segmentCode })));
    if (check.duplicates.length || check.unmappedAbove.length) throw new CoreError(`The full prefix would not be unique: ${[...check.duplicates.flatMap((x) => x.unitIds), ...check.unmappedAbove].map(label).join(', ')}. Nothing was applied.`);
    // the decisions are now the active structure; the draft goes on from the structure as it is now
    await tx.structureMapDraftUnit.deleteMany({ where: { draftId, orgUnitId: { in: branch.unitIds } } });
    await tx.structureMapDraft.update({ where: { id: draftId }, data: { baseHash: await structureHash(tx, companyId), updatedBy: user.name } });
    await audit(user, { action: 'UPDATE', entity: ENTITY, entityLabel: `draft ${draftId} · ${label(rootId)}`, entityId: String(draftId), orgUnitId: rootId, field: 'applied branch', oldValue: null, newValue: done.map((x) => `${x.label}: ${x.segment} ${x.code}`).join('; '), moduleCode: 'core', companyId }, tx);
    return done;
  }, { timeout: 60000, maxWait: 20000 });
}
