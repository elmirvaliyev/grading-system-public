// Filters of the Audit Log screen and its export (one definition for both). Read-only.

import type { Prisma } from '@prisma/client';
import { db } from './db';

export interface AuditFilters { from?: string; to?: string; user?: string; employee?: string; module?: string; entity?: string; action?: string; unit?: string; record?: string; q?: string }
export const AUDIT_FILTER_KEYS: (keyof AuditFilters)[] = ['from', 'to', 'user', 'employee', 'module', 'entity', 'action', 'unit', 'record', 'q'];

export function readFilters(sp: Record<string, string | string[] | undefined>): AuditFilters {
  const out: AuditFilters = {};
  for (const k of AUDIT_FILTER_KEYS) { const v = sp[k]; const s = (Array.isArray(v) ? v[0] : v)?.trim(); if (s) out[k] = s.slice(0, 200); }
  return out;
}

/** Offset (ms) of a time zone at an instant, e.g. Asia/Baku → +4 h. */
function offsetMs(instant: Date, timeZone: string): number {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(instant).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - instant.getTime();
}
/** The UTC instant of local midnight of a YYYY-MM-DD date in the company's time zone. */
export function zonedDayStart(day: string, timeZone: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const guess = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(guess.getTime())) return null;
  return new Date(guess.getTime() - offsetMs(guess, timeZone));
}

const ci = (v: string) => ({ contains: v, mode: 'insensitive' as const });

export async function auditWhere(companyId: number | null, f: AuditFilters, timeZone: string): Promise<Prisma.AuditLogWhereInput> {
  const and: Prisma.AuditLogWhereInput[] = [{ companyId: companyId ?? -1 }];
  const from = f.from ? zonedDayStart(f.from, timeZone) : null;
  const to = f.to ? zonedDayStart(f.to, timeZone) : null;
  if (from) and.push({ createdAt: { gte: from } });
  if (to) and.push({ createdAt: { lt: new Date(to.getTime() + 86_400_000) } });
  if (f.user) and.push(/^\d+$/.test(f.user) ? { userId: Number(f.user) } : { userName: ci(f.user) });
  if (f.employee) {
    const e = await db.employee.findFirst({ where: { companyId: companyId ?? -1, OR: [{ employeeNo: f.employee }, ...(/^\d+$/.test(f.employee) ? [{ id: Number(f.employee) }] : [])] } });
    and.push({ employeeId: e?.id ?? -1 });
  }
  if (f.module) and.push({ moduleCode: f.module });
  if (f.entity) and.push({ entity: { startsWith: f.entity } });
  if (f.action) and.push({ action: f.action });
  if (f.unit && /^\d+$/.test(f.unit)) {
    // the unit and every unit below it
    const units = await db.orgUnit.findMany({ where: { companyId: companyId ?? -1 }, select: { id: true, parentId: true } });
    const ids = new Set([Number(f.unit)]);
    for (let grew = true; grew;) { grew = false; for (const u of units) if (u.parentId !== null && ids.has(u.parentId) && !ids.has(u.id)) { ids.add(u.id); grew = true; } }
    and.push({ orgUnitId: { in: [...ids] } });
  }
  if (f.record) and.push({ OR: [{ entityId: f.record }, { entityLabel: f.record }] });
  if (f.q) and.push({ OR: [{ entityLabel: ci(f.q) }, { userName: ci(f.q) }, { field: ci(f.q) }, { newValue: ci(f.q) }, { oldValue: ci(f.q) }, { description: ci(f.q) }] });
  return { AND: and };
}

export async function companyTimeZone(companyId: number | null): Promise<string> {
  const c = companyId ? await db.company.findUnique({ where: { id: companyId }, select: { timezone: true } }) : null;
  return c?.timezone || 'Asia/Baku';
}
