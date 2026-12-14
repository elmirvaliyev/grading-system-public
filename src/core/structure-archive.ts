// Structure archive — step F (docs/11-structure-versions-plan.md §2.8, 2026-10-29). Reads only.
//
// Source: the rows of an ARCHIVED structure version — never today's units, positions, lookups, curation or
// assignments in their place:
//   - units and positions (UnitVersion / PositionVersion): names, codes, tree, home unit, "reports to", headcount —
//     the state on the version's LAST day (when it was replaced). Changes made while it was active are not versions
//     of their own; they are in the audit log;
//   - unit type and coding level names, curation head and KK: kept by the freeze (frozenDetail) on the last day;
//   - assignments (AssignmentVersion): as recorded when the version was replaced, with their own dates — the employees
//     of any day of the version are read from them.
// A version frozen before step F (frozenDetail = false) has no such details: the archive says so and leaves them empty.
//
// Access: the current rights and the current structure grants of the user, applied to the ARCHIVED tree (a grant on a
// unit covers that unit and — with "include sub-units" — what was below it in that version). Nothing else gives
// access: not a past curation, a past assignment or a past grant. A unit not continued or moved is visible only through
// a current grant on it or on a unit it was under in that version. Positions without a unit: unrestricted users only.

import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from '@/server/db';
import type { Scope } from '@/server/scope';

type Client = PrismaClient | Prisma.TransactionClient;
export const ARCHIVE_PAGE = 20;
const dayOf = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);
export const asDay = (s: string) => new Date(`${s}T00:00:00Z`);
const isDay = (s: string | null | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(asDay(s).getTime()) && dayOf(asDay(s)) === s;

export interface ArchiveAccess { scope: Scope; employees: boolean }
type Version = { id: number; no: number; name: string; status: string; effectiveFrom: Date | null; effectiveTo: Date | null; archivedAt: Date | null; archivedBy: string | null; frozenAt: Date | null; frozenDetail: boolean; migrated: boolean; migratedAt: Date | null; note: string | null };
const VERSION = { id: true, no: true, name: true, status: true, effectiveFrom: true, effectiveTo: true, archivedAt: true, archivedBy: true, frozenAt: true, frozenDetail: true, migrated: true, migratedAt: true, note: true } as const;

/** The days of a version: `from` null = the start is not known (the migrated or first version). */
export const rangeOf = (v: Pick<Version, 'effectiveFrom' | 'effectiveTo'>) => ({ from: dayOf(v.effectiveFrom), to: dayOf(v.effectiveTo) });
export const inRange = (v: Pick<Version, 'effectiveFrom' | 'effectiveTo'>, day: string) => { const r = rangeOf(v); return (r.from === null || day >= r.from) && (r.to === null || day <= r.to); };

type UnitRow = { id: number; orgUnitId: number | null; parentRowId: number | null; name: string; nameEn: string | null; code: string | null; type: string; level: number; segmentCode: string | null; active: boolean; typeNameAz: string | null; typeNameEn: string | null; segmentNameAz: string | null; segmentNameEn: string | null; frozenKk: string | null; frozenHeadId: number | null };
type PosRow = { id: number; unitRowId: number | null; unit1RowId: number | null; unit2RowId: number | null; unit3RowId: number | null; headcount: number };
const UNIT = { id: true, orgUnitId: true, parentRowId: true, name: true, nameEn: true, code: true, type: true, level: true, segmentCode: true, active: true, typeNameAz: true, typeNameEn: true, segmentNameAz: true, segmentNameEn: true, frozenKk: true, frozenHeadId: true } as const;
const POS = { id: true, unitRowId: true, unit1RowId: true, unit2RowId: true, unit3RowId: true, headcount: true } as const;

/** The rows of the archived tree the user may see; null = all (an unrestricted user). */
export function archiveScope(scope: Scope, units: Pick<UnitRow, 'id' | 'orgUnitId' | 'parentRowId'>[]): Set<number> | null {
  if (!scope) return null;
  const kids = new Map<number, number[]>();
  for (const u of units) if (u.parentRowId !== null) kids.set(u.parentRowId, [...(kids.get(u.parentRowId) ?? []), u.id]);
  const out = new Set<number>();
  for (const g of scope.grants) {
    const row = units.find((u) => u.orgUnitId === g.unitId);
    if (!row) continue;
    out.add(row.id);
    if (g.includeChildren) for (const stack = [row.id]; stack.length;) for (const c of kids.get(stack.pop()!) ?? []) if (!out.has(c)) { out.add(c); stack.push(c); }
  }
  return out;
}
/** A position is the user's when its home in the grading chain (the deepest level, as in the live rule) is visible. */
const homeRow = (p: Pick<PosRow, 'unit1RowId' | 'unit2RowId' | 'unit3RowId'>) => p.unit3RowId ?? p.unit2RowId ?? p.unit1RowId;
const posVisible = (seen: Set<number> | null, p: Pick<PosRow, 'unit1RowId' | 'unit2RowId' | 'unit3RowId'>) => seen === null || (homeRow(p) !== null && seen.has(homeRow(p)!));

async function archived(companyId: number, versionId: number, client: Client) {
  return client.structureVersion.findFirst({ where: { id: versionId, companyId, status: 'ARCHIVED' }, select: VERSION });
}

export interface ArchiveListItem { version: Version; units: number; positions: number; headcount: number }
/** The archived versions with the counts of the user's own scope; the active version for the header. */
export async function archiveList(companyId: number, access: ArchiveAccess, client: Client = db) {
  const [versions, active] = await Promise.all([
    client.structureVersion.findMany({ where: { companyId, status: 'ARCHIVED' }, orderBy: { no: 'desc' }, select: VERSION }),
    client.structureVersion.findFirst({ where: { companyId, status: 'ACTIVE' }, select: VERSION }),
  ]);
  const items: ArchiveListItem[] = [];
  for (const v of versions) {
    const [units, positions] = await Promise.all([
      client.unitVersion.findMany({ where: { versionId: v.id }, select: { id: true, orgUnitId: true, parentRowId: true } }),
      client.positionVersion.findMany({ where: { versionId: v.id }, select: POS }),
    ]);
    const seen = archiveScope(access.scope, units);
    const mine = positions.filter((p) => posVisible(seen, p));
    items.push({ version: v, units: seen === null ? units.length : seen.size, positions: mine.length, headcount: mine.reduce((s, p) => s + p.headcount, 0) });
  }
  return { items, active };
}

export type DateMatch =
  | { kind: 'archived'; version: Version; startUnknown: boolean }
  | { kind: 'active'; version: Version; startUnknown: boolean }
  | { kind: 'future' }
  | { kind: 'none' }
  | { kind: 'invalid' };
/** The version in force on a day — never "the current structure" for a day it does not cover. */
export async function versionForDate(companyId: number, day: string, today: string, client: Client = db): Promise<DateMatch> {
  if (!isDay(day)) return { kind: 'invalid' };
  if (day > today) return { kind: 'future' };
  const versions = await client.structureVersion.findMany({ where: { companyId, status: { in: ['ARCHIVED', 'ACTIVE'] } }, orderBy: { no: 'asc' }, select: VERSION });
  for (const v of versions) {
    if (v.status === 'ARCHIVED' && inRange(v, day)) return { kind: 'archived', version: v, startUnknown: v.effectiveFrom === null };
  }
  const active = versions.find((v) => v.status === 'ACTIVE');
  // the active version covers its days from its start; an unknown start covers only what no archive explains
  if (active && (active.effectiveFrom ? day >= dayOf(active.effectiveFrom)! : !versions.some((v) => v.status === 'ARCHIVED'))) return { kind: 'active', version: active, startUnknown: active.effectiveFrom === null };
  return { kind: 'none' };
}

/** The day the employees of an archived version are shown for: inside its days, its last day by default. */
export function archiveDay(v: Pick<Version, 'effectiveFrom' | 'effectiveTo'>, wanted: string | null | undefined): { day: string; outside: boolean } {
  const last = dayOf(v.effectiveTo)!;
  if (!isDay(wanted)) return { day: last, outside: !!wanted };
  return inRange(v, wanted) ? { day: wanted, outside: false } : { day: last, outside: true };
}
const activeOn = (day: string): Prisma.AssignmentVersionWhereInput => ({ startDate: { lte: asDay(day) }, OR: [{ endDate: null }, { endDate: { gte: asDay(day) } }] });

export interface ArchiveUnit {
  rowId: number; orgUnitId: number | null; depth: number; name: string; nameEn: string | null; code: string | null; path: string[]; type: string; typeName: { az: string; en: string } | null;
  level: number; segment: { az: string; en: string } | null; segmentCode: string | null; active: boolean; kk: string | null; head: string | null; positions: number; headcount: number; employees: number | null;
}
/** One archived version: the tree of the user's scope with counts; employees on `day` (primary assignments) with the right. */
export async function archiveTree(companyId: number, versionId: number, access: ArchiveAccess, wanted?: string | null, client: Client = db) {
  const v = await archived(companyId, versionId, client);
  if (!v) return null;
  const { day, outside } = archiveDay(v, wanted);
  const [units, positions] = await Promise.all([
    client.unitVersion.findMany({ where: { versionId }, select: UNIT }) as Promise<UnitRow[]>,
    client.positionVersion.findMany({ where: { versionId }, select: POS }),
  ]);
  const seen = archiveScope(access.scope, units);
  const byId = new Map(units.map((u) => [u.id, u]));
  const visible = units.filter((u) => seen === null || seen.has(u.id));
  const mine = positions.filter((p) => posVisible(seen, p));
  const own = new Map<number, { n: number; hc: number }>();
  for (const p of mine) if (p.unitRowId !== null) { const x = own.get(p.unitRowId) ?? { n: 0, hc: 0 }; x.n++; x.hc += p.headcount; own.set(p.unitRowId, x); }
  const employees = new Map<number, number>();
  if (access.employees && v.frozenDetail) {
    const rows = await client.assignmentVersion.findMany({ where: { versionId, isPrimary: true, ...activeOn(day) }, select: { positionRowId: true, positionRow: { select: { unitRowId: true, unit1RowId: true, unit2RowId: true, unit3RowId: true } } } });
    for (const r of rows) if (r.positionRow && posVisible(seen, r.positionRow) && r.positionRow.unitRowId !== null) employees.set(r.positionRow.unitRowId, (employees.get(r.positionRow.unitRowId) ?? 0) + 1);
  }
  const heads = access.employees ? new Map((await client.curationHead.findMany({ where: { companyId, id: { in: [...new Set(units.map((u) => u.frozenHeadId).filter((x): x is number => x !== null))] } }, select: { id: true, employee: { select: { fullName: true } } } })).map((h) => [h.id, h.employee.fullName])) : new Map<number, string>();
  const path = (u: UnitRow) => { const out: string[] = []; for (let x: UnitRow | undefined = u, g = 0; x && g < 50; x = x.parentRowId !== null ? byId.get(x.parentRowId) : undefined, g++) out.unshift(x.name); return out; };
  // tree order; a restricted user's tree starts at the visible units whose parent is not visible
  const vis = new Set(visible.map((u) => u.id));
  const ordered: ArchiveUnit[] = [];
  const add = (u: UnitRow, depth: number) => {
    const x = own.get(u.id);
    ordered.push({
      rowId: u.id, orgUnitId: u.orgUnitId, depth, name: u.name, nameEn: u.nameEn, code: u.code, path: path(u), type: u.type,
      typeName: u.typeNameAz !== null ? { az: u.typeNameAz, en: u.typeNameEn ?? u.typeNameAz } : null, level: u.level,
      segment: u.segmentNameAz !== null ? { az: u.segmentNameAz, en: u.segmentNameEn ?? u.segmentNameAz } : null, segmentCode: u.segmentCode, active: u.active,
      kk: v.frozenDetail ? u.frozenKk : null, head: u.frozenHeadId !== null ? heads.get(u.frozenHeadId) ?? null : null,
      positions: x?.n ?? 0, headcount: x?.hc ?? 0, employees: access.employees && v.frozenDetail ? employees.get(u.id) ?? 0 : null,
    });
    for (const c of visible.filter((k) => k.parentRowId === u.id).sort((a, b) => a.name.localeCompare(b.name, 'az'))) add(c, depth + 1);
  };
  for (const r of visible.filter((u) => u.parentRowId === null || !vis.has(u.parentRowId)).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name, 'az'))) add(r, 0);
  const totals = { units: visible.length, positions: mine.length, headcount: mine.reduce((s, p) => s + p.headcount, 0), employees: access.employees && v.frozenDetail ? [...employees.values()].reduce((s, n) => s + n, 0) : null };
  const unplaced = mine.filter((p) => p.unitRowId === null).length;
  return { version: v, range: rangeOf(v), day, outside, units: ordered, totals, unplaced };
}

export interface ArchivePosition { rowId: number; positionId: number | null; pcode: string | null; title: string; unit: string; headcount: number; reportsTo: string | null; active: boolean; employees?: { employeeNo: string; fullName: string; primary: boolean; start: string; end: string | null; recordedUnit: string | null }[] }
/** The positions of one archived unit (optionally with its sub-units): server-side search and paging, the user's scope. */
export async function archivePositions(companyId: number, versionId: number, unitRowId: number, opts: { children: boolean; q: string; page: number; day?: string | null } & ArchiveAccess, client: Client = db) {
  const v = await archived(companyId, versionId, client);
  if (!v) return null;
  const units = await client.unitVersion.findMany({ where: { versionId }, select: { id: true, orgUnitId: true, parentRowId: true, name: true, code: true, type: true, typeNameAz: true, typeNameEn: true } });
  const unit = units.find((u) => u.id === unitRowId);
  const seen = archiveScope(opts.scope, units);
  if (!unit || (seen !== null && !seen.has(unit.id))) return null;
  const byId = new Map(units.map((u) => [u.id, u]));
  const path: string[] = [];
  for (let x: typeof unit | undefined = unit, g = 0; x && g < 50; x = x.parentRowId !== null ? byId.get(x.parentRowId) : undefined, g++) path.unshift(x.name);
  const ids = [unit.id];
  if (opts.children) for (let i = 0; i < ids.length; i++) for (const u of units) if (u.parentRowId === ids[i]) ids.push(u.id);
  const homes = seen === null ? null : [...seen];
  const q = opts.q.trim().slice(0, 100);
  const where: Prisma.PositionVersionWhereInput = { AND: [
    { versionId, unitRowId: { in: ids } },
    homes === null ? {} : { OR: [{ unit3RowId: { in: homes } }, { unit3RowId: null, unit2RowId: { in: homes } }, { unit3RowId: null, unit2RowId: null, unit1RowId: { in: homes } }] },
    q ? { OR: [{ pcode: { contains: q, mode: 'insensitive' } }, { title: { contains: q, mode: 'insensitive' } }, { titleDetail: { contains: q, mode: 'insensitive' } }] } : {},
  ] };
  const page = Math.max(1, opts.page || 1);
  const [total, rows] = await Promise.all([
    client.positionVersion.count({ where }),
    client.positionVersion.findMany({ where, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }], skip: (page - 1) * ARCHIVE_PAGE, take: ARCHIVE_PAGE, select: { id: true, positionId: true, pcode: true, title: true, titleDetail: true, headcount: true, active: true, unitRowId: true, reportsTo: { select: { pcode: true, title: true } } } }),
  ]);
  const { day } = archiveDay(v, opts.day);
  const people = opts.employees && v.frozenDetail
    ? await client.assignmentVersion.findMany({ where: { versionId, positionRowId: { in: rows.map((r) => r.id) }, ...activeOn(day) }, orderBy: [{ isPrimary: 'desc' }, { startDate: 'asc' }], select: { positionRowId: true, unitRowId: true, isPrimary: true, startDate: true, endDate: true, employee: { select: { employeeNo: true, fullName: true } } } })
    : null;
  const items: ArchivePosition[] = rows.map((r) => ({
    rowId: r.id, positionId: r.positionId, pcode: r.pcode, title: r.titleDetail || r.title, unit: r.unitRowId !== null ? byId.get(r.unitRowId)?.name ?? '' : '', headcount: r.headcount, active: r.active,
    reportsTo: r.reportsTo ? `${r.reportsTo.pcode ?? ''} ${r.reportsTo.title}`.trim() : null,
    // an employee is placed by the position's row (its unit of the last day); the unit the assignment itself recorded is
    // named where it differs (a position moved while the version was in force) — neither is a day-by-day unit
    ...(people ? { employees: people.filter((a) => a.positionRowId === r.id).map((a) => ({ employeeNo: a.employee.employeeNo, fullName: a.employee.fullName, primary: a.isPrimary, start: dayOf(a.startDate)!, end: dayOf(a.endDate),
      recordedUnit: a.unitRowId !== r.unitRowId ? (a.unitRowId !== null ? byId.get(a.unitRowId)?.name ?? '' : '') : null })) } : {}),
  }));
  return { version: v, day, detail: v.frozenDetail, unit: { rowId: unit.id, name: unit.name, code: unit.code, type: unit.typeNameAz ?? unit.type, path }, items, total, page, more: (page - 1) * ARCHIVE_PAGE + rows.length < total };
}

/** Everything of an archived version in the user's scope, for the Excel export (assignments with the right only). */
export async function archiveExport(companyId: number, versionId: number, access: ArchiveAccess, client: Client = db) {
  const tree = await archiveTree(companyId, versionId, { ...access, employees: false }, null, client);
  if (!tree) return null;
  const units = await client.unitVersion.findMany({ where: { versionId }, select: { id: true, orgUnitId: true, parentRowId: true, name: true } });
  const seen = archiveScope(access.scope, units);
  const byRow = new Map(tree.units.map((u) => [u.rowId, u]));
  const positions = (await client.positionVersion.findMany({ where: { versionId }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }], include: { reportsTo: { select: { pcode: true } } } })).filter((p) => posVisible(seen, p));
  const assignments = access.employees && tree.version.frozenDetail
    ? (await client.assignmentVersion.findMany({ where: { versionId }, orderBy: [{ employeeId: 'asc' }, { startDate: 'asc' }], include: { employee: { select: { employeeNo: true, fullName: true } }, positionRow: true, unitRow: { select: { name: true } } } }))
        .filter((a) => seen === null || (a.positionRow !== null && posVisible(seen, a.positionRow)))
    : null;
  return { ...tree, byRow, positions, assignments };
}
