// Codes of a structure draft — step C (docs/11-structure-versions-plan.md, 2026-10-29).
//
// Two things are kept apart:
//   PREVIEW  what "Issue codes" would give now — reserves nothing and may change (a parallel save takes a number);
//   ISSUED   codes taken in a transaction from the SAME counters and ledgers as the live structure: fixed.
// The export for matching employees uses issued codes only.
//
// Structure codes (two digits, per parent and coding level): a unit kept in its live place with its live level
// keeps its live code; any other unit with a coding level gets the next code (issueUnitCode). Below a parent that
// is new in the draft the codes count under the key -(its row id) — no live unit has that key.
// PCODE prefix = KK + the coding level codes of the home unit and every unit above it, in the DRAFT tree. A level
// the path does not have is 00; a unit on the path without a coding level (or without its code yet) is "not
// mapped" and blocks — it is never turned into 00. Only the paths of positions KEPT in the draft must be coded:
// units that are not continued get nothing.
// KK comes from the person-based curation ON THE DRAFT'S EFFECTIVE DATE, through the draft tree: a unit's own
// decision in the draft (a head, or none), else a live direct assignment of a continuing unit valid on that date,
// else its parent's. A new unit without a decision whose path ends without one is undecided: it blocks (today's
// head is never taken silently); a path of continuing units only, without any assignment, is 00 as today.
// Positions get their numbers in the order of their rows (source row order of the import, creation order by
// hand) within each full prefix; never by name. A kept automatic code that still fits the prefix stays; one that
// no longer fits, an old letter code and a new position get a new code. The live Position.pcode never changes
// here, and a draft code is never tied to a live position (positionId stays empty) until an activation.
// A draft code replaced, taken out or discarded is retired with its reason and never issued again.

import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { CoreError } from './lookups';
import { lockStructure } from './structure-rules';
import { limitText, maxSeq, takeNext, usedUpTo } from './position-codes';
import { issueUnitCode, MAX_UNIT_CODE, previewBases } from './structure-codes';
import { lockDraft, retireDraftCode } from './structure-drafts';
export { retireDraftCode, retireDraftCodes } from './structure-drafts';

type Client = PrismaClient | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;

export type KK = { ok: true; code: string; headId: number | null; source: 'DRAFT' | 'ASSIGNMENT' | 'NONE' } | { ok: false; reason: string };

/** The draft's units, positions, scheme and the KK of every unit row on the effective date. Reads only. */
async function loadDraft(client: Client, companyId: number, versionId: number) {
  const v = await client.structureVersion.findFirst({ where: { id: versionId, companyId } });
  if (!v) throw new CoreError('Structure version not found.');
  const [scheme, units, positions] = await Promise.all([
    client.codeScheme.findUnique({ where: { companyId }, include: { segments: true } }),
    client.unitVersion.findMany({ where: { versionId }, orderBy: [{ level: 'asc' }, { id: 'asc' }], include: { segment: true, curationHead: { include: { employee: { select: { fullName: true } } } }, orgUnit: true } }),
    client.positionVersion.findMany({ where: { versionId }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }], include: { ledger: true, position: { select: { pcode: true } } } }),
  ]);
  const byId = new Map(units.map((u) => [u.id, u]));
  // live direct assignments valid on the effective date, with their head
  const on = v.effectiveFrom;
  const direct = on ? new Map((await client.curationAssignment.findMany({ where: { companyId, validFrom: { lte: on }, OR: [{ validTo: null }, { validTo: { gte: on } }] }, include: { head: { include: { employee: { select: { fullName: true } } } } } })).map((a) => [a.orgUnitId, a.head])) : new Map();
  const kk = new Map<number, KK & { head?: string | null }>();
  for (const u of units) {
    if (!on) { kk.set(u.id, { ok: false, reason: 'The draft has no effective date yet: the curation head (KK) of its codes depends on it.' }); continue; }
    let res: (KK & { head?: string | null }) | null = null, sawNew = false;
    for (let r = byId.get(u.id), guard = 0; r && guard < 50; r = r.parentRowId !== null ? byId.get(r.parentRowId) : undefined, guard++) {
      if (r.curationHeadId !== null) {
        res = r.curationHead!.active ? { ok: true, code: r.curationHead!.code, headId: r.curationHead!.id, source: 'DRAFT', head: r.curationHead!.employee.fullName } : { ok: false, reason: `The curation head ${r.curationHead!.code} chosen for "${r.name}" is inactive.` };
        break;
      }
      if (r.noCuration) { res = { ok: true, code: '00', headId: null, source: 'NONE', head: null }; break; }
      const head = r.orgUnitId !== null ? direct.get(r.orgUnitId) : undefined;
      if (head) { res = head.active ? { ok: true, code: head.code, headId: head.id, source: 'ASSIGNMENT', head: head.employee.fullName } : { ok: false, reason: `The curation head ${head.code} of "${r.name}" is inactive.` }; break; }
      if (r.orgUnitId === null) sawNew = true;
    }
    kk.set(u.id, res ?? (sawNew ? { ok: false, reason: `The curation of "${u.name}" is not decided: a new unit on its path has no curation head in the draft (choose a head, or "no curation", for the unit at the top).` } : { ok: true, code: '00', headId: null, source: 'NONE', head: null }));
  }
  return { v, scheme, units, positions, byId, kk };
}

type Draft = Awaited<ReturnType<typeof loadDraft>>;
type UnitRow = Draft['units'][number];

/** Where a continuing unit's live code still holds: the same live parent and the same coding level. */
const liveCodeFits = (d: Draft, u: UnitRow) => {
  if (!u.orgUnit || !u.orgUnit.segmentCode || u.orgUnit.segmentId !== u.segmentId) return false;
  const parent = u.parentRowId !== null ? d.byId.get(u.parentRowId) : null;
  return (parent?.orgUnitId ?? null) === u.orgUnit.parentId;
};
/** The counter key of a unit's children group: a live parent's id, 0 for the top, -(row id) for a new parent. */
const keyOf = (d: Draft, u: UnitRow) => { const p = u.parentRowId !== null ? d.byId.get(u.parentRowId)! : null; return p === null ? 0 : p.orgUnitId ?? -p.id; };

export interface UnitCodeLine { rowId: number; name: string; code: string | null; state: 'ISSUED' | 'KEEP_LIVE' | 'TO_ISSUE' | 'NO_LEVEL'; preview: string | null; reason?: string }
export interface PositionCodeLine {
  rowId: number; title: string; positionId: number | null; current: string | null; previous: string | null; preview: string | null; prefix: string | null;
  state: 'VALID' | 'TO_ISSUE' | 'STALE' | 'BLOCKED'; reason?: string; kk: string | null; head: string | null;
}

/** The prefix of a home unit in the draft (unit codes may come from `unitCode` — the preview's). */
function prefixOf(d: Draft, homeRowId: number | null, unitCode: (u: UnitRow) => string | null): { ok: true; prefix: string; kk: Extract<KK, { ok: true }> & { head?: string | null } } | { ok: false; reason: string } {
  if (!d.scheme) return { ok: false, reason: 'Automatic PCODE is not set up yet: the company has no coding scheme (Structure coding).' };
  if (homeRowId === null) return { ok: false, reason: 'The position has no unit in the draft.' };
  const levels = Math.max(0, ...d.scheme.segments.filter((s) => s.active).map((s) => s.position));
  const parts = Array.from({ length: levels }, () => '00');
  const path: UnitRow[] = [];
  for (let u = d.byId.get(homeRowId), g = 0; u && g < 50; u = u.parentRowId !== null ? d.byId.get(u.parentRowId) : undefined, g++) path.push(u);
  const unmapped = path.filter((u) => !u.segment || !unitCode(u)).reverse();
  if (unmapped.length) return { ok: false, reason: `No PCODE can be issued: these units on the draft path have no coding level${unmapped.some((u) => u.segment) ? ' or no code yet' : ''}: ${unmapped.map((u) => u.name).join(', ')}.` };
  const kk = d.kk.get(homeRowId)!;
  if (!kk.ok) return kk;
  parts[0] = kk.code;
  let last = Infinity;
  for (const u of path) {
    const pos = u.segment!.position;
    if (pos >= last || pos > levels || pos === 1) return { ok: false, reason: `No PCODE can be issued: the coding levels on the draft path are not in order at ${u.name}.` };
    last = pos;
    parts[pos - 1] = unitCode(u)!;
  }
  return { ok: true, prefix: parts.join(''), kk };
}

/** The codes as "Issue codes" would give them NOW (nothing reserved), and what blocks it. Reads only. */
export async function codePreview(companyId: number, versionId: number, client: Client = db) {
  const d = await loadDraft(client, companyId, versionId);
  const width = d.scheme?.sequenceWidth ?? 3;
  // structure codes: kept, issued or the next free one of their group (in row order)
  const bases = await previewBases(client, companyId);
  const nextUnit = new Map<string, number>();
  const unitLines: UnitCodeLine[] = [];
  const previewCode = new Map<number, string>();
  for (const u of d.units) {
    if (!u.segmentId) { unitLines.push({ rowId: u.id, name: u.name, code: null, state: 'NO_LEVEL', preview: null }); continue; }
    if (u.segmentCode) { unitLines.push({ rowId: u.id, name: u.name, code: u.segmentCode, state: 'ISSUED', preview: u.segmentCode }); previewCode.set(u.id, u.segmentCode); continue; }
    if (liveCodeFits(d, u)) { unitLines.push({ rowId: u.id, name: u.name, code: null, state: 'KEEP_LIVE', preview: u.orgUnit!.segmentCode }); previewCode.set(u.id, u.orgUnit!.segmentCode!); continue; }
    const g = `${keyOf(d, u)}|${u.segmentId}`;
    const n = (nextUnit.get(g) ?? bases.get(g) ?? 0) + 1;
    nextUnit.set(g, n);
    if (n > MAX_UNIT_CODE) { unitLines.push({ rowId: u.id, name: u.name, code: null, state: 'TO_ISSUE', preview: null, reason: `All ${MAX_UNIT_CODE} structure codes of this level below the parent are used. A code is never made longer or issued twice.` }); continue; }
    const code = String(n).padStart(2, '0');
    unitLines.push({ rowId: u.id, name: u.name, code: null, state: 'TO_ISSUE', preview: code });
    previewCode.set(u.id, code);
  }
  // positions, in row order within each prefix
  const nextPos = new Map<string, number>();
  const lines: PositionCodeLine[] = [];
  for (const p of d.positions) {
    const now = prefixOf(d, p.unitRowId, (u) => u.segmentCode);
    const pre = prefixOf(d, p.unitRowId, (u) => previewCode.get(u.id) ?? null);
    const base = { rowId: p.id, title: p.title, positionId: p.positionId, current: p.pcode, previous: p.positionId !== null && p.position && p.position.pcode !== p.pcode ? p.position.pcode : null, kk: pre.ok ? pre.kk.code : null, head: pre.ok ? (pre.kk.head ?? null) : null };
    const fits = p.codeState === 'ISSUED' && p.pcode !== null && now.ok && p.pcode.length === now.prefix.length + width && p.pcode.startsWith(now.prefix);
    if (fits) { lines.push({ ...base, prefix: now.ok ? now.prefix : null, preview: p.pcode, state: 'VALID' }); continue; }
    if (!pre.ok) { lines.push({ ...base, prefix: null, preview: null, state: p.codeState === 'ISSUED' && p.ledger?.source === 'DRAFT' ? 'STALE' : 'BLOCKED', reason: pre.reason }); continue; }
    if (!nextPos.has(pre.prefix)) {
      const counter = await client.positionCodeCounter.findUnique({ where: { companyId_prefix: { companyId, prefix: pre.prefix } } });
      nextPos.set(pre.prefix, Math.max(counter?.lastSeq ?? 0, await usedUpTo(client, companyId, pre.prefix, width)));
    }
    const n = nextPos.get(pre.prefix)! + 1;
    nextPos.set(pre.prefix, n);
    const stale = p.codeState === 'ISSUED' && p.ledger?.source === 'DRAFT';
    if (n > maxSeq(width)) { lines.push({ ...base, prefix: pre.prefix, preview: null, state: 'BLOCKED', reason: limitText(pre.prefix + '0'.repeat(width), width) }); continue; }
    lines.push({ ...base, prefix: pre.prefix, preview: pre.prefix + String(n).padStart(width, '0'), state: stale ? 'STALE' : 'TO_ISSUE', reason: stale ? 'The code was issued for another path or curation head; it must be issued again.' : undefined });
  }
  const blocks = [...unitLines.filter((u) => u.reason).map((u) => `${u.name}: ${u.reason}`), ...lines.filter((l) => l.state === 'BLOCKED' || (l.state === 'STALE' && l.preview === null)).map((l) => `${l.title}: ${l.reason}`)];
  if (!d.scheme) blocks.unshift('Automatic PCODE is not set up yet: the company has no coding scheme (Structure coding).');
  return { version: d.v, units: unitLines, positions: lines, blocks: [...new Set(blocks)], toIssue: unitLines.filter((u) => u.state === 'TO_ISSUE' || u.state === 'KEEP_LIVE').length + lines.filter((l) => l.state !== 'VALID').length };
}

/**
 * "Issue codes": in ONE transaction, the structure codes, then the PCODEs, from the shared counters (row locks),
 * all or nothing. Refused while anything blocks (so the order inside a prefix stays that of the rows). Running
 * it again changes nothing that is already valid.
 */
export async function issueDraftCodes(companyId: number, versionId: number, user: AuditUser) {
  return db.$transaction(async (tx) => {
    await lockDraft(tx, companyId, versionId);
    // the coding levels and codes of the live path stay as they are until this transaction ends
    await lockStructure(tx, companyId, 'SHARE');
    const preview = await codePreview(companyId, versionId, tx);
    if (preview.blocks.length) throw new CoreError(`No codes are issued while something blocks: ${preview.blocks.slice(0, 5).join('; ')}${preview.blocks.length > 5 ? ` (+${preview.blocks.length - 5})` : ''}`);
    let units = 0, positions = 0, reissued = 0;
    // structure codes, parents first
    let d = await loadDraft(tx, companyId, versionId);
    for (const u of d.units) {
      if (!u.segmentId || u.segmentCode) continue;
      const code = liveCodeFits(d, u)
        ? u.orgUnit!.segmentCode!
        : await issueUnitCode(tx, { companyId, unit: { id: u.orgUnitId, code: u.orgUnit?.code ?? null, parentId: null }, segmentId: u.segmentId, draftId: null, parentLabel: u.parentRowId !== null ? d.byId.get(u.parentRowId)!.name : 'the top of the structure', key: keyOf(d, u), draft: { versionId, rowId: u.id } }, user);
      if (!liveCodeFits(d, u)) units++;
      await tx.unitVersion.update({ where: { id: u.id }, data: { segmentCode: code } });
      u.segmentCode = code;
    }
    // positions in row order; a valid code stays
    d = await loadDraft(tx, companyId, versionId);
    const width = d.scheme!.sequenceWidth;
    for (const p of d.positions) {
      const r = prefixOf(d, p.unitRowId, (u) => u.segmentCode);
      if (!r.ok) throw new CoreError(`${p.title}: ${r.reason}`);
      if (p.codeState === 'ISSUED' && p.pcode && p.pcode.length === r.prefix.length + width && p.pcode.startsWith(r.prefix)) continue;
      if (p.ledger?.source === 'DRAFT') { await retireDraftCode(tx, p.ledgerId, 'REISSUED'); reissued++; }
      const { code, seq } = await takeNext(tx, companyId, r.prefix, width);
      const home = d.byId.get(p.unitRowId!)!;
      const l = await tx.positionCodeLedger.create({ data: { companyId, code, prefix: r.prefix, seq, positionId: null, orgUnitId: home.orgUnitId, unitCode: home.orgUnit?.code ?? null, source: 'DRAFT', structureVersionId: versionId, positionVersionId: p.id, issuedBy: user.name } });
      await tx.positionVersion.update({ where: { id: p.id }, data: { pcode: code, codeState: 'ISSUED', ledgerId: l.id } });
      positions++;
    }
    await tx.structureVersion.update({ where: { id: versionId }, data: { updatedAt: new Date() } });
    await audit(user, { action: units + positions ? 'DRAFT_CODES_ISSUE' : 'DRAFT_CODES_CHECK', entity: 'Structure draft', entityId: String(versionId), entityLabel: `${units} structure codes, ${positions} PCODEs (${reissued} again)`, moduleCode: 'core', companyId, newValueJson: { units, positions, reissued } }, tx);
    return { units, positions, reissued };
  }, { timeout: 120000 });
}

/** The positions an employee file may target: issued codes that still fit their path, with what the export shows. */
export async function exportRows(companyId: number, versionId: number, client: Client = db) {
  const pre = await codePreview(companyId, versionId, client);
  const rows = await client.positionVersion.findMany({ where: { versionId }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }], include: { unit: true } });
  const units = await client.unitVersion.findMany({ where: { versionId } });
  const byId = new Map(units.map((u) => [u.id, u]));
  const path = (id: number | null) => { const out: string[] = []; for (let u = id !== null ? byId.get(id) : undefined, g = 0; u && g < 50; u = u.parentRowId !== null ? byId.get(u.parentRowId) : undefined, g++) out.unshift(u.name); return out.join(' › '); };
  const line = new Map(pre.positions.map((l) => [l.rowId, l]));
  const all = rows.map((r) => ({ row: r, line: line.get(r.id)!, path: path(r.unitRowId) }));
  const valid = all.filter((x) => x.line.state === 'VALID');
  const stamp = createHash('sha1').update(valid.map((x) => `${x.row.id}:${x.row.pcode}`).join('|')).digest('hex').slice(0, 12);
  return { version: pre.version, valid, notReady: all.filter((x) => x.line.state !== 'VALID'), stamp };
}
