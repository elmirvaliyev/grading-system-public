// Automatic PCODE (roadmap B4.5; docs/09 §2.6, §6.0): KK DD SS BB AA + VVV, e.g. 0102020000002.
//
// The prefix: KK = the code of the curation head of the position's home unit today (src/core/curation.ts,
// direct or inherited; 00 = none), then DD SS BB AA from the coding levels of the home unit and every unit
// above it (OrgUnit.segmentId/segmentCode — NOT the unit's business code OU0001…). A level the path does not have
// is 00; a unit on the path WITHOUT a coding level is "not mapped" and stops the issue — it is never
// turned into 00. VVV is the next number of that full prefix.
//
// A number is issued only here, inside the transaction that saves the position:
//   - the counter row (company + prefix) is raised with UPDATE … RETURNING, which holds a row lock until
//     the transaction ends: parallel saves wait, a rolled-back save gives its number back;
//   - a new counter starts after the highest number already used in that prefix (existing positions and
//     the ledger), so codes entered before continue;
//   - the ledger keeps every issued code for good (database guard), with the unit it was issued for;
//   - when the numbers of a prefix are used up, the save is refused — a code is never made longer or reused.
// A preview (peek) reads only and reserves nothing.

import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { lockStructure } from './structure-rules';
import { formatPcode } from './coding';
import { CoreError } from './lookups';
import { curationAt, issuedBelow } from './curation';
import { businessDate } from './business-day';

type Client = PrismaClient | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;

export interface CodingUnit { id: number; parentId: number | null; code: string | null; name: string; segmentPosition: number | null; segmentCode: string | null }
export interface CodingContext {
  companyId: number;
  scheme: { id: number; enabled: boolean; sequenceWidth: number; levels: number } | null;
  units: Map<number, CodingUnit>;
  /** KK per unit: the code of its curation head today */
  kk: Map<number, string>;
}

export type PrefixProblem =
  | { kind: 'NO_SCHEME' }
  | { kind: 'NOT_ENABLED' }
  | { kind: 'UNIT_NOT_FOUND' }
  | { kind: 'NOT_MAPPED'; units: CodingUnit[] }
  | { kind: 'LEVEL_ORDER'; unit: CodingUnit };
export type PrefixResult = { ok: true; prefix: string } | { ok: false; problem: PrefixProblem };

export async function loadCodingContext(tx: Client, companyId: number): Promise<CodingContext> {
  const scheme = await tx.codeScheme.findUnique({ where: { companyId }, include: { segments: { where: { active: true } } } });
  const units = await tx.orgUnit.findMany({ where: { companyId, deletedAt: null }, select: { id: true, parentId: true, code: true, name: true, segmentCode: true, segment: { select: { position: true } } } });
  const kk = new Map([...(await curationAt(tx, companyId)).entries()].map(([id, e]) => [id, e.code]));
  return {
    companyId, kk,
    scheme: scheme ? { id: scheme.id, enabled: scheme.enabled, sequenceWidth: scheme.sequenceWidth, levels: Math.max(0, ...scheme.segments.map((s) => s.position)) } : null,
    units: new Map(units.map((u) => [u.id, { id: u.id, parentId: u.parentId, code: u.code, name: u.name, segmentPosition: u.segment?.position ?? null, segmentCode: u.segmentCode }])),
  };
}

/**
 * The full prefix of a home unit (null: a position without a unit — every level 00). Every unit on the
 * path must have a coding level; the ones that have none are all listed, top-down.
 */
export function prefixFor(ctx: CodingContext, orgUnitId: number | null, opts: { ignoreEnabled?: boolean } = {}): PrefixResult {
  if (!ctx.scheme) return { ok: false, problem: { kind: 'NO_SCHEME' } };
  if (!ctx.scheme.enabled && !opts.ignoreEnabled) return { ok: false, problem: { kind: 'NOT_ENABLED' } };
  const parts = Array.from({ length: ctx.scheme.levels }, () => '00');
  if (orgUnitId === null) return { ok: true, prefix: parts.join('') };
  const path: CodingUnit[] = [];
  for (let u = ctx.units.get(orgUnitId), guard = 0; u && guard < 50; u = u.parentId !== null ? ctx.units.get(u.parentId) : undefined, guard++) path.push(u);
  if (!path.length) return { ok: false, problem: { kind: 'UNIT_NOT_FOUND' } };
  const unmapped = path.filter((u) => u.segmentPosition === null || !u.segmentCode).reverse();
  if (unmapped.length) return { ok: false, problem: { kind: 'NOT_MAPPED', units: unmapped } };
  parts[0] = ctx.kk.get(orgUnitId) ?? '00';
  let last = Infinity;
  for (const u of path) {
    if (u.segmentPosition! >= last || u.segmentPosition! > ctx.scheme.levels) return { ok: false, problem: { kind: 'LEVEL_ORDER', unit: u } };
    last = u.segmentPosition!;
    parts[u.segmentPosition! - 1] = u.segmentCode!;
  }
  return { ok: true, prefix: parts.join('') };
}

const unitLabel = (u: CodingUnit) => `${u.code ?? `#${u.id}`} ${u.name}`;

/** The reason in words (English; translated by the message templates). */
export function problemText(p: PrefixProblem): string {
  switch (p.kind) {
    case 'NO_SCHEME': return 'Automatic PCODE is not set up yet: the company has no coding scheme (Structure coding).';
    case 'NOT_ENABLED': return 'Automatic PCODE is not switched on yet: the structure map must be applied and the automatic PCODE switched on (Structure coding).';
    case 'UNIT_NOT_FOUND': return 'The organisational unit was not found in this company.';
    case 'NOT_MAPPED': return `No PCODE can be issued: these units on the structure path have no coding level yet: ${p.units.map(unitLabel).join(', ')}.`;
    case 'LEVEL_ORDER': return `No PCODE can be issued: the coding levels on the structure path are not in order at ${unitLabel(p.unit)}.`;
  }
}

export const maxSeq = (width: number) => 10 ** width - 1;

/** The highest number already used in a prefix: existing codes of that form and the ledger. */
export async function usedUpTo(tx: Client, companyId: number, prefix: string, width: number): Promise<number> {
  const pattern = `^${prefix}[0-9]{${width}}$`;
  const [fromPositions] = await tx.$queryRaw<{ n: number }[]>`SELECT COALESCE(MAX(substr("pcode", ${prefix.length + 1}::int)::int), 0)::int AS n FROM "Position" WHERE "companyId" = ${companyId} AND "pcode" ~ ${pattern}`;
  const fromLedger = await tx.positionCodeLedger.aggregate({ where: { companyId, prefix }, _max: { seq: true } });
  return Math.max(fromPositions?.n ?? 0, fromLedger._max.seq ?? 0);
}

/** The code the next position of this prefix would get NOW. Reserves nothing; a parallel save may take it. */
export async function peekNext(tx: Client, ctx: CodingContext, prefix: string): Promise<{ ok: true; code: string } | { ok: false; reason: string }> {
  const width = ctx.scheme!.sequenceWidth;
  const counter = await tx.positionCodeCounter.findUnique({ where: { companyId_prefix: { companyId: ctx.companyId, prefix } } });
  const last = Math.max(counter?.lastSeq ?? 0, await usedUpTo(tx, ctx.companyId, prefix, width));
  if (last >= maxSeq(width)) return { ok: false, reason: limitText(prefix + '0'.repeat(width), width) };
  return { ok: true, code: prefix + String(last + 1).padStart(width, '0') };
}

export const limitText = (sample: string, width: number) => `The position numbers of the prefix ${formatPcode(sample).split(' | ').slice(0, -1).join(' | ')} are used up (${maxSeq(width)}). A code is never made longer or issued twice; place the position in another unit or ask the administrator.`;

/** The next number of a prefix, under the counter's row lock (in the caller's transaction). Shared by the live
 * structure and the structure drafts (docs/11 step C): one counter per prefix, so they never get the same code. */
export async function takeNext(tx: Tx, companyId: number, prefix: string, width: number) {
  const start = await usedUpTo(tx, companyId, prefix, width);
  await tx.$executeRaw`INSERT INTO "PositionCodeCounter" ("companyId", "prefix", "lastSeq", "updatedAt") VALUES (${companyId}, ${prefix}, ${Math.min(start, maxSeq(width))}, now()) ON CONFLICT ("companyId", "prefix") DO NOTHING`;
  const [row] = await tx.$queryRaw<{ lastSeq: number }[]>`UPDATE "PositionCodeCounter" SET "lastSeq" = "lastSeq" + 1, "updatedAt" = now() WHERE "companyId" = ${companyId} AND "prefix" = ${prefix} AND "lastSeq" < ${maxSeq(width)} RETURNING "lastSeq"`;
  if (!row) throw new CoreError(limitText(prefix + '0'.repeat(width), width));
  const code = prefix + String(row.lastSeq).padStart(width, '0');
  // a code typed in by hand earlier never collides with an issued one (the database refuses it as well)
  if (await tx.position.findFirst({ where: { companyId, pcode: code }, select: { id: true } })) throw new CoreError(`The code ${code} is already used by another position.`);
  return { code, seq: row.lastSeq };
}

export interface IssueInput { companyId: number; orgUnitId: number | null; source: 'FORM' | 'IMPORT'; importRunId?: number | null }

/**
 * Issues the next PCODE for a new position and saves the position with it (create), in the caller's
 * transaction. Throws CoreError with the reason when no code can be issued; nothing is written then.
 */
export async function issuePcode(tx: Tx, input: IssueInput, user: AuditUser, create: (pcode: string) => Promise<{ id: number }>, ctx?: CodingContext) {
  // the coding levels on the path must stay as they are until this transaction ends
  await lockStructure(tx, input.companyId, 'SHARE');
  const c = ctx ?? await loadCodingContext(tx, input.companyId);
  const r = prefixFor(c, input.orgUnitId);
  if (!r.ok) throw new CoreError(problemText(r.problem));
  const { code, seq } = await takeNext(tx, input.companyId, r.prefix, c.scheme!.sequenceWidth);
  const position = await create(code);
  const unit = input.orgUnitId !== null ? c.units.get(input.orgUnitId) : undefined;
  await tx.positionCodeLedger.create({ data: { companyId: input.companyId, code, prefix: r.prefix, seq, positionId: position.id, orgUnitId: input.orgUnitId, unitCode: unit?.code ?? null, source: input.source, importRunId: input.importRunId ?? null, issuedBy: user.name } });
  return { code, prefix: r.prefix, seq, positionId: position.id };
}

/** Codes of the automatic form: 13 digits with the approved scheme. A code typed by hand may not look like one. */
export const looksAutomatic = (pcode: string) => /^[0-9]{13}$/.test(pcode);

/** Whether a position's code was issued automatically (then it is not edited by hand). */
export async function isIssued(tx: Client, positionId: number) {
  return (await tx.positionCodeLedger.count({ where: { positionId, retiredAt: null } })) > 0;
}

/** What the screens show about automatic PCODE for a company: state, readiness and what is missing. */
export async function pcodeStatus(companyId: number) {
  const ctx = await loadCodingContext(db, companyId);
  const total = ctx.units.size;
  const mapped = [...ctx.units.values()].filter((u) => u.segmentPosition !== null && u.segmentCode).length;
  const missing: string[] = [];
  if (!ctx.scheme) missing.push('There is no coding scheme yet: prepare it on the Structure coding page.');
  if (mapped < total) missing.push(`${total - mapped} of ${total} units have no coding level yet: approve and apply the ready branches of the draft below. A position gets its code only on a coded path.`);
  if (ctx.scheme && !ctx.scheme.enabled) missing.push('Automatic PCODE is not switched on.');
  return { ctx, total, mapped, enabled: !!ctx.scheme?.enabled, ready: !!ctx.scheme?.enabled && mapped > 0, missing };
}

/** Preview per possible home unit, for the position form (reads only; nothing is reserved). */
export async function previewByUnit(companyId: number, unitIds: number[]) {
  const ctx = await loadCodingContext(db, companyId);
  const out: Record<number, { ok: true; prefix: string; code: string } | { ok: false; reason: string }> = {};
  const peeked = new Map<string, Awaited<ReturnType<typeof peekNext>>>();
  for (const id of unitIds) {
    const r = prefixFor(ctx, id);
    if (!r.ok) { out[id] = { ok: false, reason: problemText(r.problem) }; continue; }
    if (!peeked.has(r.prefix)) peeked.set(r.prefix, await peekNext(db, ctx, r.prefix));
    const p = peeked.get(r.prefix)!;
    out[id] = p.ok ? { ok: true, prefix: r.prefix, code: p.code } : { ok: false, reason: p.reason };
  }
  return { out, general: !ctx.scheme ? problemText({ kind: 'NO_SCHEME' }) : !ctx.scheme.enabled ? problemText({ kind: 'NOT_ENABLED' }) : null };
}

/**
 * Switches automatic PCODE on for the company (administrator). Needs the scheme and at least one unit
 * with a coding level; positions in units that are not mapped are still refused, with the reason.
 */
export async function enableAutoPcode(companyId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    const scheme = await tx.codeScheme.findUnique({ where: { companyId } });
    if (!scheme) throw new CoreError('Prepare the coding scheme first.');
    if (scheme.enabled) return;
    if (!(await tx.orgUnit.count({ where: { companyId, deletedAt: null, segmentCode: { not: null } } }))) throw new CoreError('No unit has a coding level yet: apply an approved structure map first.');
    await tx.codeScheme.update({ where: { id: scheme.id }, data: { enabled: true } });
    await audit(user, { action: 'UPDATE', entity: 'Coding scheme', entityLabel: `company ${companyId}`, entityId: String(scheme.id), field: 'enabled', oldValue: 'false', newValue: 'true', moduleCode: 'core', companyId }, tx);
  });
}

// ───────────────────────────── re-coding after a change of the curation head (roadmap E)

export interface PendingRecode {
  positionId: number; pcode: string; title: string; unitCode: string | null; unitName: string;
  oldKk: string; newKk: string; newPrefix: string; previewCode: string | null; problem: string | null;
  /** since when the new head holds (the assignment's start), or since when there is none */
  since: string | null;
}

/**
 * Positions whose automatic PCODE no longer carries the KK of the curation head of their unit TODAY, with the
 * code each would get (a preview — nothing is reserved), and the changes dated in the future that will make
 * further positions due on their date. Reads only.
 */
export async function pcodeAlignment(companyId: number, client: Client = db) {
  const ctx = await loadCodingContext(client, companyId);
  const effective = await curationAt(client, companyId);
  const issued = await client.positionCodeLedger.findMany({ where: { companyId, retiredAt: null, position: { deletedAt: null } }, include: { position: { select: { id: true, pcode: true, title: true, titleDetail: true, orgUnitId: true } } }, orderBy: { positionId: 'asc' } });
  const width = ctx.scheme?.sequenceWidth ?? 3;
  const next = new Map<string, number>();
  const pending: PendingRecode[] = [];
  for (const l of issued) {
    const pos = l.position!;
    const r = prefixFor(ctx, pos.orgUnitId, { ignoreEnabled: true });
    const unit = pos.orgUnitId !== null ? ctx.units.get(pos.orgUnitId) : undefined;
    const base = { positionId: pos.id, pcode: pos.pcode, title: pos.titleDetail || pos.title, unitCode: unit?.code ?? null, unitName: unit?.name ?? '', oldKk: l.prefix.slice(0, 2) };
    if (!r.ok) { pending.push({ ...base, newKk: '?', newPrefix: '', previewCode: null, problem: problemText(r.problem), since: null }); continue; }
    if (r.prefix === l.prefix) continue;
    if (!next.has(r.prefix)) next.set(r.prefix, Math.max((await client.positionCodeCounter.findUnique({ where: { companyId_prefix: { companyId, prefix: r.prefix } } }))?.lastSeq ?? 0, await usedUpTo(client, companyId, r.prefix, width)));
    const n = next.get(r.prefix)! + 1;
    next.set(r.prefix, n);
    const e = pos.orgUnitId !== null ? effective.get(pos.orgUnitId) : undefined;
    const a = e ? await client.curationAssignment.findUnique({ where: { id: e.assignmentId }, select: { validFrom: true } }) : null;
    pending.push({ ...base, newKk: r.prefix.slice(0, 2), newPrefix: r.prefix, previewCode: n > maxSeq(width) ? null : r.prefix + String(n).padStart(width, '0'), problem: n > maxSeq(width) ? limitText(r.prefix + '0'.repeat(width), width) : null, since: a ? a.validFrom.toISOString().slice(0, 10) : null });
  }
  // changes dated in the future: they touch today's codes only on their date
  const future = await client.curationAssignment.findMany({ where: { companyId, validFrom: { gt: await businessDate(client, companyId) } }, include: { head: { select: { code: true } }, orgUnit: { select: { code: true, name: true } } }, orderBy: { validFrom: 'asc' } });
  const planned = [];
  for (const f of future) {
    const n = await issuedBelow(client, companyId, f.orgUnitId);
    if (n) planned.push({ assignmentId: f.id, unit: `${f.orgUnit.code ?? ''} ${f.orgUnit.name}`.trim(), kk: f.head.code, from: f.validFrom.toISOString().slice(0, 10), positions: n });
  }
  return { pending, planned };
}

/**
 * Approves the re-coding of the given pending positions (all pending when none are given): each gets the
 * next code of its new prefix (counter, row lock), its old code is retired in the ledger and stays in the
 * history, its id and every link (assessments, assignments) stay. One transaction: a refusal undoes all.
 */
export async function recodePositions(companyId: number, reason: string, user: AuditUser, positionIds?: number[]) {
  const why = reason.trim();
  if (!why) throw new CoreError('Give the reason of the change.');
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`curation:${companyId}`}))`;
    await lockStructure(tx, companyId, 'SHARE');
    const { pending } = await pcodeAlignment(companyId, tx);
    const chosen = pending.filter((x) => !positionIds || positionIds.includes(x.positionId));
    if (positionIds && chosen.length !== positionIds.length) throw new CoreError('The list of positions to re-code changed meanwhile. Reload the page and check the preview again.');
    const blocked = chosen.find((x) => !x.newPrefix);
    if (blocked) throw new CoreError(blocked.problem ?? 'No PCODE can be issued.');
    const ctx = await loadCodingContext(tx, companyId);
    const done: { positionId: number; from: string; to: string }[] = [];
    for (const x of chosen) {
      const pos = await tx.position.findUniqueOrThrow({ where: { id: x.positionId } });
      const { code, seq } = await takeNext(tx, companyId, x.newPrefix, ctx.scheme!.sequenceWidth);
      await tx.positionCodeLedger.updateMany({ where: { positionId: pos.id, retiredAt: null }, data: { retiredAt: new Date() } });
      await tx.position.update({ where: { id: pos.id }, data: { pcode: code } });
      const unit = pos.orgUnitId !== null ? ctx.units.get(pos.orgUnitId) : undefined;
      await tx.positionCodeLedger.create({ data: { companyId, code, prefix: x.newPrefix, seq, positionId: pos.id, orgUnitId: pos.orgUnitId, unitCode: unit?.code ?? null, source: 'RECODE', issuedBy: user.name } });
      await audit(user, { action: 'UPDATE', entity: 'Position', entityLabel: code, entityId: String(pos.id), field: 'pcode', oldValue: pos.pcode, newValue: `${code} (KK ${x.oldKk} → ${x.newKk}); reason: ${why}`, moduleCode: 'core', companyId }, tx);
      done.push({ positionId: pos.id, from: pos.pcode, to: code });
    }
    if (done.length) await audit(user, { action: 'UPDATE', entity: 'Position codes', entityLabel: `re-coding: ${done.length} position(s)`, field: 'pcode', newValue: `${done.map((d) => `${d.from} → ${d.to}`).join('; ')}; reason: ${why}`, moduleCode: 'core', companyId }, tx);
    return done;
  }, { timeout: 120000, maxWait: 20000 });
}
