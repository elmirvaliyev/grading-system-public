// Two-digit structure codes (roadmap B4.4, applying the map by branch; docs/09 §2.6, §6.0.1).
//
// A code is unique per company + parent unit + coding level (the database index of the foundation) and
// is issued only here, in the transaction that applies a branch of the draft map:
//   - the counter row (company, parent, level) is raised with UPDATE … RETURNING under its row lock;
//   - a new counter starts after the highest code already used there (codes on the units, the ledger), so
//     codes given before continue and a code once issued is never issued again — also after the unit goes;
//   - 01 … 99 only: 00 means "no unit on this level" in a PCODE and never belongs to a real unit;
//   - when 99 are used the apply is refused; the transaction then undoes every code of the branch.
// A preview (previewBases) reads only and reserves nothing.

import type { Prisma, PrismaClient } from '@prisma/client';
import type { AuditUser } from '@/server/audit';
import { CoreError } from './lookups';

type Client = PrismaClient | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;

export const MAX_UNIT_CODE = 99;
export const parentKey = (parentId: number | null) => parentId ?? 0;
export const groupKey = (parentId: number | null, segmentId: number) => `${parentKey(parentId)}|${segmentId}`;
const num = (code: string | null) => (code && /^[0-9]{2}$/.test(code) ? Number(code) : 0);

/** For every parent and level: the highest code already used (counter, units, ledger). Reads only. */
export async function previewBases(client: Client, companyId: number): Promise<Map<string, number>> {
  const [counters, units, ledger] = await Promise.all([
    client.unitCodeCounter.findMany({ where: { companyId } }),
    client.orgUnit.findMany({ where: { companyId, segmentId: { not: null }, segmentCode: { not: null } }, select: { parentId: true, segmentId: true, segmentCode: true } }),
    client.unitCodeLedger.findMany({ where: { companyId }, select: { parentKey: true, segmentId: true, code: true } }),
  ]);
  const out = new Map<string, number>();
  const up = (k: string, n: number) => out.set(k, Math.max(out.get(k) ?? 0, n));
  for (const c of counters) up(`${c.parentKey}|${c.segmentId}`, c.lastCode);
  for (const u of units) up(groupKey(u.parentId, u.segmentId!), num(u.segmentCode));
  for (const l of ledger) up(`${l.parentKey}|${l.segmentId}`, num(l.code));
  return out;
}

const limitText = (where: string) => `All ${MAX_UNIT_CODE} structure codes of this level below ${where} are used. A code is never made longer or issued twice.`;

/**
 * Issues the next two-digit code for a unit (in the caller's transaction) and records it in the ledger.
 * A structure draft (docs/11 step C) uses the same counters: `key` is the parent key it counts under (a live
 * parent's id, 0 for the top, or -(row id) for a parent that is new in the draft) and `draft` ties the ledger row
 * to the draft and its row; unit.id is then the live unit continued by the row, or null.
 */
export async function issueUnitCode(tx: Tx, input: { companyId: number; unit: { id: number | null; code: string | null; parentId: number | null }; segmentId: number; draftId: number | null; parentLabel: string; key?: number; draft?: { versionId: number; rowId: number } }, user: AuditUser): Promise<string> {
  const pk = input.key ?? parentKey(input.unit.parentId);
  const used = await previewBases(tx, input.companyId);
  const start = Math.min(used.get(`${pk}|${input.segmentId}`) ?? 0, MAX_UNIT_CODE);
  await tx.$executeRaw`INSERT INTO "UnitCodeCounter" ("companyId", "parentKey", "segmentId", "lastCode", "updatedAt") VALUES (${input.companyId}, ${pk}, ${input.segmentId}, ${start}, now()) ON CONFLICT ("companyId", "parentKey", "segmentId") DO NOTHING`;
  // a counter made before the codes in the units/ledger were known is brought up to them first
  await tx.$executeRaw`UPDATE "UnitCodeCounter" SET "lastCode" = ${start}, "updatedAt" = now() WHERE "companyId" = ${input.companyId} AND "parentKey" = ${pk} AND "segmentId" = ${input.segmentId} AND "lastCode" < ${start}`;
  const [row] = await tx.$queryRaw<{ lastCode: number }[]>`UPDATE "UnitCodeCounter" SET "lastCode" = "lastCode" + 1, "updatedAt" = now() WHERE "companyId" = ${input.companyId} AND "parentKey" = ${pk} AND "segmentId" = ${input.segmentId} AND "lastCode" < ${MAX_UNIT_CODE} RETURNING "lastCode"`;
  if (!row) throw new CoreError(limitText(input.parentLabel));
  const code = String(row.lastCode).padStart(2, '0');
  await tx.unitCodeLedger.create({ data: { companyId: input.companyId, parentKey: pk, segmentId: input.segmentId, code, orgUnitId: input.unit.id, unitCode: input.unit.code, draftId: input.draftId, issuedBy: user.name, structureVersionId: input.draft?.versionId ?? null, unitVersionId: input.draft?.rowId ?? null } });
  return code;
}
