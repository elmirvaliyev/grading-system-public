// Activating a structure draft — step E (docs/11-structure-versions-plan.md, 2026-10-29).
//
// The preview (reads only) says what the activation would do and what blocks it; its stamp is the fingerprint of
// all of it plus the live records it depends on. The activation is ONE transaction that refuses unless the stamp
// is the same when it runs (nothing it read has changed), then:
//   1. freezes the active version (its full content into its rows — also a version activated earlier from a draft)
//      and archives it (effectiveTo = D-1);
//   2. applies the units in two phases: changing units are detached, then placed top-down in the new tree; new units
//      get real ids; units not continued are deactivated (validTo = D-1), never deleted;
//   3. applies the positions: new ones are created with their fixed draft code, continuing ones keep their id; a
//      changed code retires the old one in the code history (RECODE) — a letter code stays in the archived version;
//      positions not continued are deactivated; reporting lines and unit managers follow the draft;
//   4. ties the draft codes to their now-live units and positions; counters of new parents (negative keys) move to
//      the real ids;
//   5. the curation heads chosen in the draft start on D;
//   6. the planned transfers: the old primary assignment ends on D-1, the new one starts on D (a first assignment has
//      no old one); additional assignments are not ended; an employee who stays on a continued position keeps the
//      assignment (only its unit follows the position; the assignment as it was recorded, with its earlier unit,
//      is frozen with the archived version in step 1 — no artificial position change);
//   7. assessments of the active grading period whose inputs moved are marked for review — no recalculation;
//   8. checks the result against the live rules (every kept code fits its live path and curation head on D),
//      makes the draft the active version and writes the audit.
// Business day: the company's own calendar day (its time zone); only an activation that takes effect TODAY is
// possible — there is no scheduler, and a past day would need a retroactive correction that does not exist.
// The exceptions the database makes for an activation (coded unit moves, code bindings, applied transfers) hold
// only while the transaction carries its one-time activation token.

import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { getActivePeriod } from '@/server/periods';
import { CoreError } from './lookups';
import { lockStructure } from './structure-rules';
import { draftRevision, lockDraft, staleItems } from './structure-drafts';
import { codePreview } from './structure-draft-codes';
import { transferSummary } from './structure-transfers';
import { freezeActiveStructure } from './structure-versions';
import { curationAt } from './curation';
import { loadCodingContext, prefixFor } from './position-codes';
import { syncUnitCore } from './units';

type Client = PrismaClient | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '');
const dayBefore = (d: Date) => new Date(d.getTime() - 86_400_000);
const sha = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 20);
/** Test databases only: a failure at a named point of the activation, to prove that all of it is undone. */
const failAt = (point: string) => {
  if (process.env.DATABASE_ENV === 'test' && process.env.NEXORA_ACTIVATION_FAIL_AT === point) throw new CoreError(`Test failure at ${point}`);
};

/** The company's business day (YYYY-MM-DD) — src/core/business-day.ts (the database's day for the transaction). */
import { businessToday } from './business-day';
export { businessToday };

export interface ActivationPreview {
  version: { id: number; name: string; no: number; effectiveFrom: string; revision: string };
  today: string;
  active: { id: number; name: string } | null;
  units: { created: { rowId: number; name: string; parent: string }[]; continued: { rowId: number; orgUnitId: number; name: string; changes: string[] }[]; abolished: { id: number; code: string | null; name: string }[] };
  positions: { created: { rowId: number; title: string; pcode: string | null }[]; continued: { rowId: number; positionId: number; title: string; changes: string[] }[]; abolished: { id: number; pcode: string; title: string }[] };
  pcodeChanges: { positionId: number; title: string; from: string; to: string }[];
  transfers: { id: number; employee: string; from: string; to: string }[];
  staying: { employee: string; position: string; unitChanges: boolean }[];
  additional: { id: number; employee: string; position: string; ends: boolean }[];
  curation: { starts: { unit: string; head: string }[] };
  access: { abolished: { user: string; unit: string }[] };
  grading: { period: { id: number; name: string } | null; review: { assessmentId: number; pcode: string; title: string; reason: string }[] };
  blocks: string[];
  warnings: string[];
  stamp: string;
}

/** What the activation would do now, and what blocks it. Reads only. */
export async function activationPreview(companyId: number, versionId: number, client: Client = db): Promise<ActivationPreview> {
  const v = await client.structureVersion.findFirst({ where: { id: versionId, companyId } });
  if (!v) throw new CoreError('Structure version not found.');
  const blocks: string[] = [], warnings: string[] = [];
  if (v.status !== 'DRAFT') blocks.push('Only a draft structure version is activated.');
  const today = await businessToday(companyId, client);
  const D = v.effectiveFrom;
  if (!D) blocks.push('The draft has no effective date.');
  else if (day(D) > today) blocks.push(`The effective date ${day(D)} has not come yet (today is ${today}). There is no scheduler: the activation is run on that day.`);
  else if (day(D) < today) blocks.push(`The effective date ${day(D)} is in the past (today is ${today}). A retroactive activation is not available; set today's date.`);
  const active = await client.structureVersion.findFirst({ where: { companyId, status: 'ACTIVE' } });
  if (!active) blocks.push('There is no active structure version.');
  else if (D && active.effectiveFrom && day(active.effectiveFrom) >= day(D)) blocks.push(`The active version took effect on ${day(active.effectiveFrom)}; a new version starts on a later day.`);

  const [units, positions, liveUnits, livePositions] = await Promise.all([
    client.unitVersion.findMany({ where: { versionId }, orderBy: [{ level: 'asc' }, { id: 'asc' }] }),
    client.positionVersion.findMany({ where: { versionId }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }] }),
    client.orgUnit.findMany({ where: { companyId, deletedAt: null } }),
    client.position.findMany({ where: { companyId, deletedAt: null } }),
  ]);
  const rowById = new Map(units.map((u) => [u.id, u]));
  const posRowById = new Map(positions.map((p) => [p.id, p]));
  const liveUnit = new Map(liveUnits.map((u) => [u.id, u]));
  const livePos = new Map(livePositions.map((p) => [p.id, p]));
  if ([...units, ...positions].some((r) => r.companyId !== companyId)) blocks.push('The draft holds a record of another company.');
  if (units.some((u) => u.level > 3)) blocks.push('The structure has at most three levels today.');

  // units
  const keptUnitIds = new Set(units.map((u) => u.orgUnitId).filter((x): x is number => x !== null));
  const unitsOut: ActivationPreview['units'] = { created: [], continued: [], abolished: [] };
  for (const u of units) {
    const parent = u.parentRowId !== null ? rowById.get(u.parentRowId)! : null;
    if (u.orgUnitId === null) { unitsOut.created.push({ rowId: u.id, name: u.name, parent: parent?.name ?? '—' }); continue; }
    const l = liveUnit.get(u.orgUnitId);
    if (!l) { blocks.push(`The unit "${u.name}" continues a unit that no longer exists.`); continue; }
    const changes: string[] = [];
    if (l.name !== u.name) changes.push('name');
    if ((parent?.orgUnitId ?? null) !== l.parentId) changes.push('parent');
    if (l.unitTypeId !== u.unitTypeId || l.type !== u.type) changes.push('type');
    if (l.segmentId !== u.segmentId || l.segmentCode !== u.segmentCode) changes.push('code');
    if (l.level !== u.level) changes.push('level');
    if (l.active !== u.active) changes.push(u.active ? 'reactivated' : 'deactivated');
    unitsOut.continued.push({ rowId: u.id, orgUnitId: l.id, name: u.name, changes });
  }
  for (const l of liveUnits) if (l.active && !keptUnitIds.has(l.id)) unitsOut.abolished.push({ id: l.id, code: l.code, name: l.name });

  // positions and codes
  const keptPosIds = new Set(positions.map((p) => p.positionId).filter((x): x is number => x !== null));
  const posOut: ActivationPreview['positions'] = { created: [], continued: [], abolished: [] };
  const pcodeChanges: ActivationPreview['pcodeChanges'] = [];
  const chainOf = (rowId: number | null) => (rowId === null ? null : rowById.get(rowId)?.orgUnitId ?? `new:${rowId}`);
  for (const p of positions) {
    if (p.positionId === null) { posOut.created.push({ rowId: p.id, title: p.title, pcode: p.pcode }); continue; }
    const l = livePos.get(p.positionId);
    if (!l) { blocks.push(`The position "${p.title}" continues a position that no longer exists.`); continue; }
    const changes: string[] = [];
    if (l.pcode !== p.pcode) { changes.push('code'); pcodeChanges.push({ positionId: l.id, title: p.title, from: l.pcode, to: p.pcode ?? '' }); }
    if (l.title !== p.title) changes.push('title');
    if (String(chainOf(p.unitRowId)) !== String(l.orgUnitId) || String(chainOf(p.unit1RowId)) !== String(l.unit1Id) || String(chainOf(p.unit2RowId)) !== String(l.unit2Id) || String(chainOf(p.unit3RowId)) !== String(l.unit3Id)) changes.push('unit');
    if (l.headcount !== p.headcount) changes.push('headcount');
    if (l.jobFamilyId !== p.jobFamilyId || l.jobCategoryId !== p.jobCategoryId || l.jobFamily !== p.jobFamily || l.positionCategory !== p.positionCategory) changes.push('job family / category');
    const rt = p.reportsToRowId !== null ? posRowById.get(p.reportsToRowId)?.positionId ?? 'new' : null;
    if (String(rt) !== String(l.reportsToId)) changes.push('reports to');
    if (l.active !== p.active) changes.push(p.active ? 'reactivated' : 'deactivated');
    posOut.continued.push({ rowId: p.id, positionId: l.id, title: p.title, changes });
  }
  for (const l of livePositions) if (l.active && !keptPosIds.has(l.id)) posOut.abolished.push({ id: l.id, pcode: l.pcode, title: l.title });
  // a reporting line without a circle
  for (const p of positions) {
    for (let cur = p.reportsToRowId, n = 0; cur !== null && n < 10000; cur = posRowById.get(cur)?.reportsToRowId ?? null, n++) if (cur === p.id) { blocks.push(`The reporting line of "${p.title}" makes a circle.`); break; }
  }

  // codes: every kept position has a fixed valid code; every coding level has its code
  if (v.status === 'DRAFT') {
    const codes = await codePreview(companyId, versionId, client);
    const notFixed = codes.positions.filter((l) => l.state !== 'VALID');
    if (notFixed.length) blocks.push(`${notFixed.length} position(s) have no fixed valid code (Codes tab): ${notFixed.slice(0, 5).map((l) => l.title).join(', ')}`);
    const unitsOpen = codes.units.filter((u) => u.state === 'TO_ISSUE' || u.state === 'KEEP_LIVE');
    if (unitsOpen.length) blocks.push(`${unitsOpen.length} unit(s) have no fixed structure code yet (Codes tab).`);
    for (const b of codes.blocks) blocks.push(b);
    // the live structure changed since the draft
    const stale = await staleItems(companyId, versionId, client);
    if (stale.length) blocks.push(`The active structure changed after the draft was made (${stale.length} record(s)): decide on them on the Changes tab.`);
    // the last export of the codes is out of date
    const last = await client.auditLog.findFirst({ where: { action: 'DRAFT_EXPORT', entity: 'Structure draft', entityId: String(versionId), companyId }, orderBy: { id: 'desc' } });
    if (last) {
      const { exportRows } = await import('./structure-draft-codes');
      const stamp = (await exportRows(companyId, versionId, client)).stamp;
      if ((last.newValueJson as { stamp?: string } | null)?.stamp !== stamp) blocks.push('The last position export is out of date: codes changed since. Export again (and check the transfer file) before the activation.');
    }
  }

  // employees: transfers, those who stay, additional assignments
  const sum = v.status === 'DRAFT' ? await transferSummary(companyId, versionId, client) : null;
  const transfers: ActivationPreview['transfers'] = [], staying: ActivationPreview['staying'] = [], additional: ActivationPreview['additional'] = [];
  if (sum) {
    for (const b of sum.blocks) blocks.push(b);
    for (const p of sum.planned) transfers.push({ id: p.t.id, employee: `${p.employee.employeeNo} ${p.employee.fullName}`, from: p.t.fromAssignmentId ? String(p.t.fromAssignmentId) : '', to: p.t.targetPcode });
    const moved = new Set(posOut.continued.filter((c) => c.changes.includes('unit')).map((c) => c.positionId));
    for (const x of sum.staying) staying.push({ employee: `${x.e.employeeNo} ${x.e.fullName}`, position: `${x.a.position.pcode} ${x.a.position.title}`, unitChanges: moved.has(x.a.positionId) });
    const assignments = await client.employeeAssignment.findMany({ where: { companyId, status: 'ACTIVE', isPrimary: false }, include: { employee: true, position: true } });
    for (const a of assignments) additional.push({ id: a.id, employee: `${a.employee.employeeNo} ${a.employee.fullName}`, position: `${a.position.pcode} ${a.position.title}`, ends: !keptPosIds.has(a.positionId) });
    for (const p of sum.over) warnings.push(`${p.planned} employee(s) planned on ${p.pcode} ${p.title}, headcount ${p.headcount}.`);
  }

  // curation: assignments of units that end; heads chosen in the draft; "no curation" that the live rules cannot keep
  const abolishedIds = unitsOut.abolished.map((u) => u.id);
  if (D) {
    const open = await client.curationAssignment.findMany({ where: { companyId, orgUnitId: { in: abolishedIds }, OR: [{ validTo: null }, { validTo: { gte: D } }] }, include: { orgUnit: true } });
    for (const a of open) blocks.push(`The curation assignment of "${a.orgUnit.name}" (a unit not continued) is still open on ${day(D)}: end it on the Curation page first.`);
  }
  const direct = D ? new Map((await client.curationAssignment.findMany({ where: { companyId, validFrom: { lte: D }, OR: [{ validTo: null }, { validTo: { gte: D } }] } })).map((a) => [a.orgUnitId, a])) : new Map();
  const heads = new Map((await client.curationHead.findMany({ where: { companyId }, include: { employee: { select: { fullName: true } } } })).map((h) => [h.id, h]));
  const starts: ActivationPreview['curation']['starts'] = [];
  for (const u of units) {
    const own = u.orgUnitId !== null ? direct.get(u.orgUnitId) : undefined;
    if (u.curationHeadId !== null) {
      if (own && own.headId !== u.curationHeadId) blocks.push(`"${u.name}" has another curation head on ${day(D)}: end that assignment on the Curation page, or keep it in the draft.`);
      else if (!own) {
        if (u.orgUnitId !== null && D && await client.curationAssignment.count({ where: { orgUnitId: u.orgUnitId, validFrom: { gt: D } } })) blocks.push(`"${u.name}" has a curation assignment starting after ${day(D)}; remove it first.`);
        starts.push({ unit: u.name, head: `${heads.get(u.curationHeadId)?.code ?? ''} ${heads.get(u.curationHeadId)?.employee.fullName ?? ''}`.trim() });
      }
    }
    if (u.noCuration) {
      if (own) blocks.push(`"${u.name}" is marked "no curation" in the draft but has a curation head on ${day(D)}: end that assignment first.`);
      // the live rules have no "no curation" of their own: a head above would be inherited
      for (let r = u.parentRowId !== null ? rowById.get(u.parentRowId) : undefined, g = 0; r && g < 50; r = r.parentRowId !== null ? rowById.get(r.parentRowId) : undefined, g++) {
        if (r.curationHeadId !== null || (r.orgUnitId !== null && direct.has(r.orgUnitId))) { blocks.push(`"${u.name}" is marked "no curation" but would inherit the head of "${r.name}" in the active structure; choose its head, or move it.`); break; }
        if (r.noCuration) break;
      }
    }
  }

  // access grants on units that end are not moved by themselves
  const grants = await client.userStructureAccess.findMany({ where: { orgUnitId: { in: abolishedIds } }, include: { user: { select: { name: true, email: true } }, orgUnit: true } });
  const access = { abolished: grants.map((g) => ({ user: g.user.name || g.user.email, unit: g.orgUnit.name })) };
  for (const g of access.abolished) blocks.push(`${g.user} has access to "${g.unit}", a unit not continued: change the user's access first (it is never moved by itself).`);

  // the active grading period: assessments whose inputs move — marked for review, never recalculated here
  const period = await getActivePeriod(client, companyId);
  const review: ActivationPreview['grading']['review'] = [];
  if (period) {
    const touched = new Map<number, string>();
    for (const p of posOut.abolished) touched.set(p.id, 'position not continued');
    for (const c of posOut.continued) {
      const r = c.changes.filter((x) => ['unit', 'title', 'job family / category'].includes(x));
      if (r.length) touched.set(c.positionId, r.join(', '));
    }
    const assessments = await client.assessment.findMany({ where: { periodId: period.id, positionId: { in: [...touched.keys()] } }, include: { position: { select: { pcode: true, title: true } } } });
    for (const a of assessments) review.push({ assessmentId: a.id, pcode: a.position.pcode, title: a.position.title, reason: touched.get(a.positionId)! });
  }

  const preview: Omit<ActivationPreview, 'stamp'> = {
    version: { id: v.id, name: v.name, no: v.no, effectiveFrom: day(D), revision: draftRevision(v) }, today,
    active: active ? { id: active.id, name: active.name } : null,
    units: unitsOut, positions: posOut, pcodeChanges, transfers, staying, additional, curation: { starts }, access,
    grading: { period: period ? { id: period.id, name: period.name } : null, review }, blocks: [...new Set(blocks)], warnings,
  };
  // the stamp: the preview and the live records it depends on (anything that changes makes an older approval invalid)
  const [digest] = await client.$queryRaw<{ d: string }[]>`SELECT md5(concat_ws('|',
      (SELECT string_agg(concat_ws(',', "id", "parentId", "name", "segmentCode", "active", "updatedAt"), ';' ORDER BY "id") FROM "OrganisationalUnit" WHERE "companyId" = ${companyId}),
      (SELECT string_agg(concat_ws(',', "id", "pcode", "orgUnitId", "active", "updatedAt"), ';' ORDER BY "id") FROM "Position" WHERE "companyId" = ${companyId}),
      (SELECT string_agg(concat_ws(',', "id", "status", "endDate", "updatedAt"), ';' ORDER BY "id") FROM "EmployeeAssignment" WHERE "companyId" = ${companyId}),
      (SELECT string_agg(concat_ws(',', "id", "validTo"), ';' ORDER BY "id") FROM "CurationAssignment" WHERE "companyId" = ${companyId}),
      (SELECT string_agg(concat_ws(',', "id", "orgUnitId"), ';' ORDER BY "id") FROM "UserStructureAccess"),
      (SELECT string_agg(concat_ws(',', "id", "status", "updatedAt"), ';' ORDER BY "id") FROM "PositionTransfer" WHERE "versionId" = ${versionId}),
      (SELECT string_agg(concat_ws(',', "id", "retiredAt", "positionId"), ';' ORDER BY "id") FROM "PositionCodeLedger" WHERE "companyId" = ${companyId})
    )) AS d`;
  return { ...preview, stamp: sha([preview, digest.d]) };
}

/**
 * The activation, one transaction. `stamp` is the stamp of the preview the administrator approved; `gradingAck`
 * the separate approval of the assessments it marks for review (needed when there are any).
 */
export async function activateDraft(companyId: number, versionId: number, input: { stamp: string; gradingAck: boolean }, user: AuditUser) {
  return db.$transaction(async (tx) => {
    // one structure change at a time: drafts, the active version, the tree, positions, assignments, curation
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(${companyId}::int, 4711)::text`;
    const draft = await lockDraft(tx, companyId, versionId);
    await tx.$queryRaw`SELECT "id" FROM "StructureVersion" WHERE "companyId" = ${companyId} AND "status" = 'ACTIVE' FOR UPDATE`;
    await lockStructure(tx, companyId, 'UPDATE');
    await tx.$queryRaw`SELECT "id" FROM "Position" WHERE "companyId" = ${companyId} ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "EmployeeAssignment" WHERE "companyId" = ${companyId} ORDER BY "id" FOR UPDATE`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${`curation:${companyId}`}))::text`;

    const pre = await activationPreview(companyId, versionId, tx);
    if (pre.stamp !== input.stamp) throw new CoreError('Something changed after the preview. Check the preview again and approve it then.');
    if (pre.blocks.length) throw new CoreError(`The activation is blocked: ${pre.blocks.slice(0, 5).join('; ')}`);
    if (pre.grading.review.length && !input.gradingAck) throw new CoreError('Approve separately that the listed assessments of the active grading period will need a review.');
    const D = draft.effectiveFrom!;
    const before = dayBefore(D);

    // the one-time token: the database exceptions of an activation hold for this transaction only
    const token = randomUUID();
    await tx.structureVersion.update({ where: { id: versionId }, data: { activationToken: token } });
    await tx.$queryRaw`SELECT set_config('nexora.structure_activation', ${`${versionId}:${token}`}, true)`;

    // 1. the active version: its full content frozen, then archived
    const old = (await tx.structureVersion.findFirst({ where: { companyId, status: 'ACTIVE' } }))!;
    await freezeActiveStructure(tx, companyId, user, { lastDay: before });
    await tx.structureVersion.update({ where: { id: old.id }, data: { status: 'ARCHIVED', archivedAt: new Date(), archivedBy: user.name, effectiveTo: before } });

    // 2. units — phase 1: a unit that changes place, level or code is detached; phase 2: placed top-down
    const rows = await tx.unitVersion.findMany({ where: { versionId }, orderBy: [{ level: 'asc' }, { id: 'asc' }] });
    const rowById = new Map(rows.map((r) => [r.id, r]));
    const live = new Map((await tx.orgUnit.findMany({ where: { companyId, deletedAt: null } })).map((u) => [u.id, u]));
    const unitIdOf = new Map<number, number>(); // row → live unit
    for (const r of rows) if (r.orgUnitId !== null) unitIdOf.set(r.id, r.orgUnitId);
    for (const r of rows) {
      if (r.orgUnitId === null) continue;
      const l = live.get(r.orgUnitId)!;
      const parent = r.parentRowId !== null ? rowById.get(r.parentRowId)!.orgUnitId : null;
      if (l.parentId !== parent || l.segmentId !== r.segmentId || l.segmentCode !== r.segmentCode || l.level !== r.level) {
        await tx.orgUnit.update({ where: { id: l.id }, data: { parentId: null, segmentId: null, segmentCode: null } });
        // its sub-units that end with this version keep their place but give up their coding level (it would
        // contradict the unit's new level); their codes stay in the code history and in the archived version
        const ending = new Set(pre.units.abolished.map((u) => u.id));
        for (const c of await tx.orgUnit.findMany({ where: { parentId: l.id, segmentId: { not: null } } })) {
          if (ending.has(c.id)) await tx.orgUnit.update({ where: { id: c.id }, data: { segmentId: null, segmentCode: null } });
        }
      }
    }
    const createdUnits: number[] = [];
    for (const r of rows) {
      const parentId = r.parentRowId !== null ? unitIdOf.get(r.parentRowId)! : null;
      const data = { name: r.name, nameAz: r.nameAz ?? r.name, nameEn: r.nameEn, type: r.type, unitTypeId: r.unitTypeId, level: r.level, parentId, segmentId: r.segmentId, segmentCode: r.segmentCode, active: r.active };
      if (r.orgUnitId === null) {
        const u = await tx.orgUnit.create({ data: { ...data, companyId, validFrom: D } });
        await syncUnitCore(tx, u.id);
        const code = (await tx.orgUnit.findUniqueOrThrow({ where: { id: u.id } })).code;
        await tx.unitVersion.update({ where: { id: r.id }, data: { orgUnitId: u.id, code } });
        unitIdOf.set(r.id, u.id);
        createdUnits.push(u.id);
      } else {
        // only what changes (an unchanged coding level is not written: its database checks look at the old sub-units)
        const now = await tx.orgUnit.findUniqueOrThrow({ where: { id: r.orgUnitId } });
        const diff = Object.fromEntries(Object.entries({ ...data, validTo: null }).filter(([k, val]) => (now as Record<string, unknown>)[k] !== val));
        if (Object.keys(diff).length) await tx.orgUnit.update({ where: { id: r.orgUnitId }, data: diff });
      }
    }
    for (const u of pre.units.abolished) await tx.orgUnit.update({ where: { id: u.id }, data: { active: false, validTo: before } });
    failAt('units');

    // 3. positions
    const prow = await tx.positionVersion.findMany({ where: { versionId }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }] });
    const posIdOf = new Map<number, number>();
    let nextRowNo = ((await tx.position.aggregate({ where: { companyId }, _max: { rowNo: true } }))._max.rowNo ?? 0) + 1;
    const unitOf = (rowId: number | null) => (rowId === null ? null : unitIdOf.get(rowId)!);
    for (const p of prow) {
      const data = {
        pcode: p.pcode!, title: p.title, titleEn: p.titleEn, titleDetail: p.titleDetail, categoryL1: p.categoryL1, categoryL2: p.categoryL2,
        positionCategory: p.positionCategory, jobFamilyGroup: p.jobFamilyGroup, jobFamily: p.jobFamily, jobFamilyId: p.jobFamilyId, jobCategoryId: p.jobCategoryId,
        headcount: p.headcount, approvedHeadcount: p.approvedHeadcount, currentBudget: p.currentBudget, marketMin: p.marketMin, marketMax: p.marketMax,
        orgUnitId: unitOf(p.unitRowId), unit1Id: unitOf(p.unit1RowId), unit2Id: unitOf(p.unit2RowId), unit3Id: unitOf(p.unit3RowId), externalRef: p.externalRef, active: p.active, reportsToId: null,
      };
      if (p.positionId === null) {
        const created = await tx.position.create({ data: { ...data, companyId, validFrom: D, rowNo: nextRowNo++ } });
        await tx.positionVersion.update({ where: { id: p.id }, data: { positionId: created.id } });
        posIdOf.set(p.id, created.id);
      } else {
        const l = (await tx.position.findUniqueOrThrow({ where: { id: p.positionId } }));
        // a changed code: the old automatic code goes to the history (a letter code stays in the archived version)
        if (l.pcode !== p.pcode) await tx.positionCodeLedger.updateMany({ where: { companyId, positionId: l.id, code: l.pcode, retiredAt: null }, data: { retiredAt: new Date(), retireReason: 'RECODE' } });
        await tx.position.update({ where: { id: l.id }, data: { ...data, validTo: null } });
        posIdOf.set(p.id, l.id);
      }
    }
    for (const p of pre.positions.abolished) await tx.position.update({ where: { id: p.id }, data: { active: false, validTo: before } });
    failAt('positions');
    // reporting lines and unit managers, once every position exists
    for (const p of prow) if (p.reportsToRowId !== null) await tx.position.update({ where: { id: posIdOf.get(p.id)! }, data: { reportsToId: posIdOf.get(p.reportsToRowId)! } });
    for (const r of rows) await tx.orgUnit.update({ where: { id: unitIdOf.get(r.id)! }, data: { managerPositionId: r.managerRowId !== null ? posIdOf.get(r.managerRowId) ?? null : null } });

    // 4. the draft codes belong to their live units and positions now; counters of new parents move to the real ids
    for (const p of prow) {
      const id = posIdOf.get(p.id)!;
      const home = unitOf(p.unitRowId);
      await tx.positionCodeLedger.updateMany({ where: { companyId, structureVersionId: versionId, positionVersionId: p.id, source: 'DRAFT', retiredAt: null, positionId: null }, data: { positionId: id, ...(home !== null ? { orgUnitId: home } : {}) } });
    }
    for (const r of rows.filter((x) => x.orgUnitId === null)) {
      const id = unitIdOf.get(r.id)!;
      const code = (await tx.orgUnit.findUniqueOrThrow({ where: { id } })).code;
      await tx.unitCodeLedger.updateMany({ where: { companyId, structureVersionId: versionId, unitVersionId: r.id, orgUnitId: null }, data: { orgUnitId: id, unitCode: code } });
      for (const c of await tx.unitCodeCounter.findMany({ where: { companyId, parentKey: -r.id } })) {
        await tx.$executeRaw`INSERT INTO "UnitCodeCounter" ("companyId", "parentKey", "segmentId", "lastCode", "updatedAt") VALUES (${companyId}, ${id}, ${c.segmentId}, ${c.lastCode}, now())
          ON CONFLICT ("companyId", "parentKey", "segmentId") DO UPDATE SET "lastCode" = GREATEST("UnitCodeCounter"."lastCode", EXCLUDED."lastCode"), "updatedAt" = now()`;
      }
    }

    // 5. curation heads chosen in the draft start on the effective day
    const direct = new Map((await tx.curationAssignment.findMany({ where: { companyId, validFrom: { lte: D }, OR: [{ validTo: null }, { validTo: { gte: D } }] } })).map((a) => [a.orgUnitId, a]));
    let curations = 0;
    for (const r of rows) {
      if (r.curationHeadId === null) continue;
      const id = unitIdOf.get(r.id)!;
      if (direct.get(id)?.headId === r.curationHeadId) continue;
      await tx.curationAssignment.create({ data: { companyId, orgUnitId: id, headId: r.curationHeadId, validFrom: D, reason: `Structure version ${draft.no}: ${draft.name}`, createdBy: user.name } });
      curations++;
    }

    // 6. transfers: old primary ends on D-1, the new one starts on D; additional assignments are not ended
    const transfers = await tx.positionTransfer.findMany({ where: { versionId, status: 'PLANNED' } });
    for (const t of transfers) {
      const positionId = posIdOf.get(t.targetRowId!)!;
      const pos = await tx.position.findUniqueOrThrow({ where: { id: positionId } });
      const from = t.fromAssignmentId !== null ? await tx.employeeAssignment.findUniqueOrThrow({ where: { id: t.fromAssignmentId } }) : null;
      if (from) {
        if (day(before) < day(from.startDate)) throw new CoreError(`The current assignment of employee ${t.employeeId} starts on ${day(from.startDate)}; it cannot end on ${day(before)}.`);
        await tx.employeeAssignment.update({ where: { id: from.id }, data: { endDate: before, status: 'ENDED' } });
      }
      const a = await tx.employeeAssignment.create({ data: { companyId, employeeId: t.employeeId, positionId, orgUnitId: pos.orgUnitId!, employmentTypeId: from?.employmentTypeId ?? null, startDate: D, isPrimary: true, status: 'ACTIVE', createdBy: user.name, transferId: t.id } });
      await tx.positionTransfer.update({ where: { id: t.id }, data: { status: 'APPLIED', appliedAt: new Date(), appliedAssignmentId: a.id, updatedBy: user.name } });
      await audit(user, { action: 'STRUCTURE_TRANSFER_APPLY', entity: 'Assignment', entityId: String(a.id), entityLabel: `${t.employeeId} → ${pos.pcode}`, employeeId: t.employeeId, orgUnitId: pos.orgUnitId, moduleCode: 'core', companyId, newValueJson: { transfer: t.id, ended: from?.id ?? null, endDate: from ? day(before) : null, startDate: day(D) } }, tx);
    }
    failAt('transfers');
    // an employee who stays: the assignment follows its position's unit (frozen above as it was: AssignmentVersion)
    let followed = 0;
    for (const a of await tx.employeeAssignment.findMany({ where: { companyId, status: 'ACTIVE' }, include: { position: { select: { orgUnitId: true } } } })) {
      if (a.position.orgUnitId !== null && a.position.orgUnitId !== a.orgUnitId && a.transferId === null) {
        await tx.employeeAssignment.update({ where: { id: a.id }, data: { orgUnitId: a.position.orgUnitId } });
        followed++;
      }
    }

    // 7. the active grading period: marked for review, not recalculated
    for (const r of pre.grading.review) await tx.assessment.update({ where: { id: r.assessmentId }, data: { reviewReason: `Structure version ${draft.no} (${day(D)}): ${r.reason}`, reviewMarkedAt: new Date() } });

    // records not continued, said explicitly in the lineage of the new version
    for (const u of pre.units.abolished) if (!(await tx.structureLineage.count({ where: { versionId, kind: 'ABOLISH', fromUnitId: u.id } }))) await tx.structureLineage.create({ data: { companyId, versionId, entity: 'UNIT', kind: 'ABOLISH', groupKey: `unit-${u.id}`, fromUnitId: u.id, basis: 'ADMIN', approvedBy: user.name, approvedAt: new Date(), createdBy: user.name } });
    for (const p of pre.positions.abolished) if (!(await tx.structureLineage.count({ where: { versionId, kind: 'ABOLISH', fromPositionId: p.id } }))) await tx.structureLineage.create({ data: { companyId, versionId, entity: 'POSITION', kind: 'ABOLISH', groupKey: `position-${p.id}`, fromPositionId: p.id, basis: 'ADMIN', approvedBy: user.name, approvedAt: new Date(), createdBy: user.name } });

    // 8. the result against the live rules: every kept automatic code fits its live path and its curation head on D
    const ctx = await loadCodingContext(tx, companyId);
    ctx.kk = new Map([...(await curationAt(tx, companyId, D)).entries()].map(([id, e]) => [id, e.code]));
    for (const p of prow) {
      const pos = await tx.position.findUniqueOrThrow({ where: { id: posIdOf.get(p.id)! } });
      const r = prefixFor(ctx, pos.orgUnitId, { ignoreEnabled: true });
      if (!r.ok || !pos.pcode.startsWith(r.prefix)) throw new CoreError(`The code ${pos.pcode} of "${pos.title}" does not fit its place in the active structure after the activation; nothing was changed.`);
    }

    failAt('final');
    await tx.structureVersion.update({ where: { id: versionId }, data: { status: 'ACTIVE', activationToken: null, activatedAt: new Date(), activatedBy: user.name } });
    const counts = {
      unitsCreated: createdUnits.length, unitsContinued: pre.units.continued.length, unitsEnded: pre.units.abolished.length,
      positionsCreated: pre.positions.created.length, positionsContinued: pre.positions.continued.length, positionsEnded: pre.positions.abolished.length,
      codesChanged: pre.pcodeChanges.length, transfers: transfers.length, assignmentsFollowed: followed, curations, review: pre.grading.review.length,
    };
    await audit(user, { action: 'STRUCTURE_ACTIVATE', entity: 'Structure version', entityId: String(versionId), entityLabel: `${draft.name} (${day(D)})`, moduleCode: 'core', companyId,
      oldValue: `${old.name} archived`, newValueJson: { ...counts, archived: old.id, stamp: pre.stamp, pcodeChanges: pre.pcodeChanges.slice(0, 500) } }, tx);
    return counts;
  }, { timeout: 300000, maxWait: 30000 });
}
