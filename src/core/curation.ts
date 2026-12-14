// Curation heads (roadmap B4.4, decisions of 2026-10-27; docs/09 §2.5).
//
// A curation head is a PERSON — an employee of the company, e.g. a deputy director general — with an own,
// fixed two-digit KK code (01–99, unique in the company, never given to anyone else, also after the head is
// deactivated). Names and personal data stay on Employee; the person's position is shown, it does not own
// the curation. Units (a department, an independent division or section) are given to a head for a date
// range, apart from the official tree: parentId never changes.
//
// Inheritance (decision of 2026-10-27): a unit's sub-units inherit its head unless they have an assignment
// of their own for that date, which then holds for them and everything below them. 00 = no head.
//
// KK is part of the PCODE. A change of the head never re-codes anything by itself: positions whose code
// no longer carries the KK of today's head are listed as pending re-coding (src/core/position-codes.ts,
// pcodeAlignment) and get their new code only after a preview and an approval. A change dated in the future
// does not touch today's codes; it becomes due on its date (there is no scheduler: it is shown, then approved).

import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { CoreError } from './lookups';
import { addDays, businessDate } from './business-day';

type Client = PrismaClient | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;
const ENTITY = 'Curation head';
const MAX_KK = 99;

/** A date as YYYY-MM-DD (UTC) — assignments are whole days. */
export const day = (d: Date) => d.toISOString().slice(0, 10);
/** YYYY-MM-DD (a date field) or DD.MM.YYYY; null when it is not a real day. */
export const parseDay = (input: string): Date | null => {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(input.trim());
  const s = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : input.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || day(d) !== s ? null : d;
};

async function lockCuration(tx: Tx, companyId: number) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`curation:${companyId}`}))`;
}

// ───────────────────────────── who is the head of a unit on a date

export interface Effective { headId: number; code: string; assignmentId: number; fromUnitId: number; direct: boolean }

/** For every unit of the company: the head on `on` (direct, or inherited from the nearest unit above). */
export async function curationAt(client: Client, companyId: number, on?: Date): Promise<Map<number, Effective>> {
  on ??= await businessDate(client, companyId);
  const [units, assignments] = await Promise.all([
    client.orgUnit.findMany({ where: { companyId }, select: { id: true, parentId: true } }),
    client.curationAssignment.findMany({ where: { companyId, validFrom: { lte: on }, OR: [{ validTo: null }, { validTo: { gte: on } }] }, include: { head: { select: { id: true, code: true } } } }),
  ]);
  const parent = new Map(units.map((u) => [u.id, u.parentId]));
  const own = new Map(assignments.map((a) => [a.orgUnitId, a]));
  const out = new Map<number, Effective>();
  for (const u of units) {
    for (let id: number | null = u.id, guard = 0; id !== null && guard < 50; id = parent.get(id) ?? null, guard++) {
      const a = own.get(id);
      if (a) { out.set(u.id, { headId: a.head.id, code: a.head.code, assignmentId: a.id, fromUnitId: id, direct: id === u.id }); break; }
    }
  }
  return out;
}

/** The unit and every unit below it in the official tree. */
async function subtreeOf(client: Client, companyId: number, unitId: number) {
  const units = await client.orgUnit.findMany({ where: { companyId }, select: { id: true, parentId: true } });
  const kids = new Map<number, number[]>();
  for (const u of units) if (u.parentId !== null) kids.set(u.parentId, [...(kids.get(u.parentId) ?? []), u.id]);
  const out: number[] = [];
  for (const stack = [unitId]; stack.length;) { const id = stack.pop()!; out.push(id); stack.push(...(kids.get(id) ?? [])); }
  return out;
}

/** How many positions in the unit or below it have an automatic PCODE (they may need re-coding). */
export async function issuedBelow(client: Client, companyId: number, unitId: number) {
  const ids = await subtreeOf(client, companyId, unitId);
  return client.positionCodeLedger.count({ where: { companyId, retiredAt: null, position: { orgUnitId: { in: ids }, deletedAt: null } } });
}

// ───────────────────────────── heads

export async function createHead(companyId: number, employeeId: number, note: string | null, user: AuditUser) {
  return db.$transaction(async (tx) => {
    await lockCuration(tx, companyId);
    const e = await tx.employee.findFirst({ where: { id: employeeId, companyId, deletedAt: null } });
    if (!e) throw new CoreError('The employee was not found in this company.');
    if (!e.active) throw new CoreError('The employee is not active.');
    if (await tx.curationHead.findFirst({ where: { companyId, employeeId, active: true } })) throw new CoreError('This person is a curation head already.');
    const used = await tx.curationHead.findMany({ where: { companyId }, select: { code: true } });
    const start = Math.max(0, ...used.map((h) => Number(h.code)));
    await tx.$executeRaw`INSERT INTO "CurationCodeCounter" ("companyId", "lastCode", "updatedAt") VALUES (${companyId}, ${start}, now()) ON CONFLICT ("companyId") DO NOTHING`;
    const [row] = await tx.$queryRaw<{ lastCode: number }[]>`UPDATE "CurationCodeCounter" SET "lastCode" = GREATEST("lastCode", ${start}) + 1, "updatedAt" = now() WHERE "companyId" = ${companyId} AND GREATEST("lastCode", ${start}) < ${MAX_KK} RETURNING "lastCode"`;
    if (!row) throw new CoreError(`All ${MAX_KK} KK codes of the company are used. A code is never made longer or given to another person.`);
    const code = String(row.lastCode).padStart(2, '0');
    const h = await tx.curationHead.create({ data: { companyId, employeeId, code, note: note?.trim() || null, createdBy: user.name } });
    await audit(user, { action: 'CREATE', entity: ENTITY, entityLabel: `KK ${code} · ${e.fullName}`, entityId: String(h.id), field: 'code', newValue: code, moduleCode: 'core', companyId }, tx);
    return h;
  });
}

export async function setHeadActive(companyId: number, headId: number, active: boolean, user: AuditUser) {
  await db.$transaction(async (tx) => {
    await lockCuration(tx, companyId);
    const h = await tx.curationHead.findFirst({ where: { id: headId, companyId }, include: { employee: true } });
    if (!h) throw new CoreError('Record not found.');
    if (h.active === active) return;
    if (!active) {
      const open = await tx.curationAssignment.count({ where: { headId, OR: [{ validTo: null }, { validTo: { gte: await businessDate(tx, companyId) } }] } });
      if (open) throw new CoreError(`The curation head has ${open} current or future assignment(s). End them first; the KK code stays with this person.`);
    } else if (await tx.curationHead.findFirst({ where: { companyId, employeeId: h.employeeId, active: true } })) throw new CoreError('This person is a curation head already.');
    await tx.curationHead.update({ where: { id: headId }, data: active ? { active, deactivatedAt: null, deactivatedBy: null } : { active, deactivatedAt: new Date(), deactivatedBy: user.name } });
    await audit(user, { action: 'UPDATE', entity: ENTITY, entityLabel: `KK ${h.code} · ${h.employee.fullName}`, entityId: String(h.id), field: 'active', oldValue: String(!active), newValue: String(active), moduleCode: 'core', companyId }, tx);
  });
}

// ───────────────────────────── assignments

export interface AssignInput { orgUnitId: number; headId: number; validFrom: Date; validTo: Date | null; reason: string }

export async function assignUnit(companyId: number, input: AssignInput, user: AuditUser) {
  const reason = input.reason.trim();
  if (!reason) throw new CoreError('Give the reason of the change.');
  if (input.validTo && input.validTo < input.validFrom) throw new CoreError('The end date is before the start date.');
  return db.$transaction(async (tx) => {
    await lockCuration(tx, companyId);
    const unit = await tx.orgUnit.findFirst({ where: { id: input.orgUnitId, companyId, deletedAt: null } });
    if (!unit) throw new CoreError('Unit not found.');
    const head = await tx.curationHead.findFirst({ where: { id: input.headId, companyId }, include: { employee: true } });
    if (!head) throw new CoreError('The curation head was not found in this company.');
    if (!head.active) throw new CoreError('The curation head is not active.');
    const overlap = await tx.curationAssignment.findFirst({ where: { orgUnitId: unit.id, validFrom: { lte: input.validTo ?? new Date('9999-12-31') }, OR: [{ validTo: null }, { validTo: { gte: input.validFrom } }] }, include: { head: true } });
    if (overlap) throw new CoreError(`The unit already has a curation head for a part of these dates (KK ${overlap.head.code}, ${day(overlap.validFrom)} – ${overlap.validTo ? day(overlap.validTo) : 'open'}). End that assignment first.`);
    const a = await tx.curationAssignment.create({ data: { companyId, orgUnitId: unit.id, headId: head.id, validFrom: input.validFrom, validTo: input.validTo, reason, createdBy: user.name } });
    await audit(user, { action: 'CREATE', entity: 'Curation assignment', entityLabel: `${unit.code ?? unit.name} → KK ${head.code}`, entityId: String(a.id), orgUnitId: unit.id, field: 'curation head', oldValue: null, newValue: `KK ${head.code} · ${head.employee.fullName}, ${day(input.validFrom)} – ${input.validTo ? day(input.validTo) : 'open'}; reason: ${reason}`, moduleCode: 'core', companyId }, tx);
    return a;
  });
}

/** Ends an assignment on `lastDay` (today or later, or yesterday to end it now). */
export async function endAssignment(companyId: number, assignmentId: number, lastDay: Date, reason: string, user: AuditUser) {
  const why = reason.trim();
  if (!why) throw new CoreError('Give the reason of the change.');
  await db.$transaction(async (tx) => {
    await lockCuration(tx, companyId);
    const a = await tx.curationAssignment.findFirst({ where: { id: assignmentId, companyId }, include: { head: true, orgUnit: true } });
    if (!a) throw new CoreError('Record not found.');
    const today = await businessDate(tx, companyId); // the day the database guard uses for this transaction
    if (a.validTo && a.validTo < today) throw new CoreError('This assignment has ended already.');
    if (lastDay < a.validFrom) throw new CoreError('The end date is before the start date.');
    if (lastDay < addDays(today, -1)) throw new CoreError('An assignment cannot end before yesterday: the past stays as it was.');
    await tx.curationAssignment.update({ where: { id: a.id }, data: { validTo: lastDay, endedBy: user.name, endedAt: new Date(), endReason: why } });
    await audit(user, { action: 'UPDATE', entity: 'Curation assignment', entityLabel: `${a.orgUnit.code ?? a.orgUnit.name} → KK ${a.head.code}`, entityId: String(a.id), orgUnitId: a.orgUnitId, field: 'validTo', oldValue: a.validTo ? day(a.validTo) : 'open', newValue: `${day(lastDay)}; reason: ${why}`, moduleCode: 'core', companyId }, tx);
  });
}

/** Removes an assignment that has not started yet (a mistake); one that has started is ended instead. */
export async function deleteFutureAssignment(companyId: number, assignmentId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    await lockCuration(tx, companyId);
    const a = await tx.curationAssignment.findFirst({ where: { id: assignmentId, companyId }, include: { head: true, orgUnit: true } });
    if (!a) throw new CoreError('Record not found.');
    if (a.validFrom <= await businessDate(tx, companyId)) throw new CoreError('This assignment has started: end it instead.');
    await tx.curationAssignment.delete({ where: { id: a.id } });
    await audit(user, { action: 'DELETE', entity: 'Curation assignment', entityLabel: `${a.orgUnit.code ?? a.orgUnit.name} → KK ${a.head.code}`, entityId: String(a.id), orgUnitId: a.orgUnitId, oldValue: `${day(a.validFrom)} – ${a.validTo ? day(a.validTo) : 'open'}`, moduleCode: 'core', companyId }, tx);
  });
}

// ───────────────────────────── the overview of the screen

export async function curationOverview(companyId: number) {
  const now = await businessDate(db, companyId);
  const [heads, assignments, units, effective] = await Promise.all([
    db.curationHead.findMany({ where: { companyId }, orderBy: { code: 'asc' }, include: { employee: { include: { assignments: { where: { status: 'ACTIVE', isPrimary: true }, include: { position: { select: { pcode: true, title: true, titleDetail: true } } }, take: 1 } } } } }),
    db.curationAssignment.findMany({ where: { companyId }, orderBy: [{ orgUnitId: 'asc' }, { validFrom: 'asc' }], include: { head: { include: { employee: { select: { fullName: true } } } } } }),
    db.orgUnit.findMany({ where: { companyId, deletedAt: null }, orderBy: [{ level: 'asc' }, { name: 'asc' }, { id: 'asc' }], select: { id: true, parentId: true, code: true, name: true, type: true, level: true, active: true } }),
    curationAt(db, companyId, now),
  ]);
  const byId = new Map(units.map((u) => [u.id, u]));
  const depth = (id: number) => { let d = 0; for (let u = byId.get(id); u && d < 50; u = u.parentId !== null ? byId.get(u.parentId) : undefined) d++; return d; };
  // tree order: parents before their children
  const ordered: typeof units = [];
  const place = (parentId: number | null) => { for (const u of units.filter((x) => x.parentId === parentId)) { ordered.push(u); place(u.id); } };
  place(null);
  return {
    heads: heads.map((h) => ({
      id: h.id, code: h.code, active: h.active, employeeId: h.employeeId, name: h.employee.fullName, employeeNo: h.employee.employeeNo,
      position: h.employee.assignments[0]?.position ?? null,
      directUnits: [...effective.values()].filter((e) => e.headId === h.id && e.direct).length,
      allUnits: [...effective.values()].filter((e) => e.headId === h.id).length,
    })),
    units: ordered.map((u) => ({ ...u, depth: depth(u.id), effective: effective.get(u.id) ?? null, assignments: assignments.filter((a) => a.orgUnitId === u.id) })),
    today: day(now),
  };
}
