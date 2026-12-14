// Employee transfers to the positions of a structure draft — step D (docs/11-structure-versions-plan.md, 2026-10-29).
//
// A transfer is a PLAN kept with the draft: no EmployeeAssignment, no employee and nothing of the active structure
// changes here. The activation (step E) applies them: the old primary assignment ends on D-1, the new one starts
// on D (= the draft's effective date); additional assignments are never ended automatically.
//
// Matching, never by a name:
//   employee — by its id or its TabelNo (unique in the company); both given → the same employee;
//   target   — by the PCODE, among the FIXED, still valid codes of THIS draft only (a preview code, an out-of-date
//              code, another draft's or a live position's code is refused); a position version row id in the file
//              must be that same row.
// Days are calendar days compared as UTC dates (the assignments are stored at 00:00 UTC), so no time zone moves a day.
// Out of date: a transfer remembers the employee's current primary assignment (or none), the target's code and a
// fingerprint of its path, activity and headcount, and the day. Any change since is shown; nothing is re-pointed
// by itself. A file is never trusted by its stamps alone: every row is checked against the database.

import { createHash } from 'node:crypto';
import ExcelJS from 'exceljs';
import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { CoreError } from './lookups';
import { draftRevision, lockDraft } from './structure-drafts';
import { exportRows } from './structure-draft-codes';

type Client = PrismaClient | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;

export const TRANSFER_IMPORT_TYPE = 'positionTransfers';
const day = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : '');
const sha = (x: unknown) => createHash('sha1').update(JSON.stringify(x)).digest('hex').slice(0, 16);

/** What a transfer is checked against on its target: code, path (row ids), activity and headcount. */
const targetStampOf = (r: { pcode: string | null; unitRowId: number | null; active: boolean; headcount: number }, path: string) => sha([r.pcode, r.unitRowId, path, r.active, r.headcount]);
const fromStampOf = (a: { updatedAt: Date } | null | undefined) => (a ? a.updatedAt.toISOString() : 'NONE');

/** The draft, its valid targets (fixed codes) and every employee's current primary assignment. Reads only. */
async function context(companyId: number, versionId: number, client: Client = db) {
  const ex = await exportRows(companyId, versionId, client);
  const byCode = new Map(ex.valid.map((x) => [x.row.pcode!, x]));
  const byRow = new Map(ex.valid.map((x) => [x.row.id, x]));
  const notReady = new Map(ex.notReady.map((x) => [x.row.id, x]));
  const employees = await client.employee.findMany({ where: { companyId, deletedAt: null }, orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }, { id: 'asc' }] });
  const assignments = await client.employeeAssignment.findMany({ where: { companyId, status: 'ACTIVE' }, include: { position: { select: { id: true, pcode: true, title: true } }, orgUnit: { select: { id: true, name: true, code: true } } } });
  const primary = new Map(assignments.filter((a) => a.isPrimary).map((a) => [a.employeeId, a]));
  const additional = assignments.filter((a) => !a.isPrimary);
  // a planned transfer always has its target (database rule)
  const transfers = (await client.positionTransfer.findMany({ where: { versionId, status: 'PLANNED' } })).map((t) => ({ ...t, targetRowId: t.targetRowId! }));
  return { ex, version: ex.version, byCode, byRow, notReady, employees, primary, additional, transfers };
}
type Ctx = Awaited<ReturnType<typeof context>>;

/** Why a planned transfer is out of date (empty: it still holds). */
export function staleReasons(t: { fromAssignmentId: number | null; fromStamp: string; targetRowId: number; targetPcode: string; targetStamp: string; effectiveDate: Date; employeeId: number }, ctx: Ctx): string[] {
  const out: string[] = [];
  const now = ctx.primary.get(t.employeeId) ?? null;
  if ((now?.id ?? null) !== t.fromAssignmentId || fromStampOf(now) !== t.fromStamp) out.push('The employee\'s current primary assignment changed since the transfer was prepared.');
  if (day(ctx.version.effectiveFrom) !== day(t.effectiveDate)) out.push('The effective date of the draft changed.');
  const target = ctx.byRow.get(t.targetRowId);
  if (!target) out.push('The target position has no valid fixed code any more (taken out, moved, or its code is out of date).');
  else if (target.row.pcode !== t.targetPcode) out.push('The code of the target position changed.');
  else if (targetStampOf(target.row, target.path) !== t.targetStamp) out.push('The path, activity or headcount of the target position changed.');
  return out;
}

// ── checks shared by the import and the form ────────────────────────────────────────────────────────
interface Want { employeeId: number; pcode: string; rowId?: number | null; date?: string; currentAssignmentId?: string; reason: string }
interface Checked { employee: Ctx['employees'][number]; target: NonNullable<ReturnType<Ctx['byCode']['get']>>; from: Ctx['primary'] extends Map<number, infer A> ? A | null : never; reason: string; date: Date }

async function checkOne(ctx: Ctx, w: Want, client: Client): Promise<{ ok: true; c: Checked; warnings: string[] } | { ok: false; errors: string[] }> {
  const errors: string[] = [], warnings: string[] = [];
  const employee = ctx.employees.find((e) => e.id === w.employeeId);
  if (!employee) return { ok: false, errors: ['Employee not found in this company.'] };
  if (!employee.active) warnings.push('The employee is inactive.');
  if (!ctx.version.effectiveFrom) errors.push('The draft has no effective date yet.');
  // the target: a fixed, valid code of THIS draft
  const pcode = w.pcode.trim();
  const target = ctx.byCode.get(pcode);
  if (!target) {
    if (/^[0-9]+$/.test(pcode) && pcode.length < 13) errors.push(`The PCODE "${pcode}" has fewer than 13 digits — Excel may have turned it into a number and dropped the leading zeros; keep the column as text.`);
    else {
      const inDraft = await client.positionVersion.findFirst({ where: { versionId: ctx.version.id, pcode } });
      if (inDraft) errors.push(`The PCODE ${pcode} is not a valid fixed code of this draft (its code is out of date or not issued yet).`);
      else if (await client.positionCodeLedger.findFirst({ where: { companyId: ctx.version.companyId, code: pcode, source: 'DRAFT', NOT: { structureVersionId: ctx.version.id } } })) errors.push(`The PCODE ${pcode} belongs to another structure draft.`);
      else if (await client.position.findFirst({ where: { companyId: ctx.version.companyId, pcode } })) errors.push(`The PCODE ${pcode} is the code of an active position, not a position of this draft.`);
      else errors.push(`The PCODE ${pcode} is not a position of this draft.`);
    }
  }
  if (target && w.rowId != null && w.rowId !== target.row.id) errors.push(`The position version row ID ${w.rowId} is not the row of PCODE ${pcode} (row ${target.row.id}).`);
  // the day: the draft's effective date (compared as a UTC calendar day)
  if (w.date && ctx.version.effectiveFrom && w.date !== day(ctx.version.effectiveFrom)) errors.push(`The effective date ${w.date} differs from the effective date of the structure version (${day(ctx.version.effectiveFrom)}); a transfer of this version takes effect on that day.`);
  // the current primary assignment, as the file saw it
  const from = ctx.primary.get(employee.id) ?? null;
  if (w.currentAssignmentId !== undefined && w.currentAssignmentId !== '' && w.currentAssignmentId !== String(from?.id ?? '')) errors.push(`The current assignment in the file (${w.currentAssignmentId}) is not the employee's current primary assignment (${from?.id ?? 'none'}) — it changed since the file was made.`);
  if (!from) warnings.push('The employee has no primary assignment: this will be a first assignment.');
  else {
    if (from.startDate.toISOString().slice(11) !== '00:00:00.000Z') warnings.push(`The current assignment starts at ${from.startDate.toISOString()} — not at the start of a day; the activation ends it on the day before the transfer date.`);
    if (ctx.version.effectiveFrom && day(ctx.version.effectiveFrom) <= day(from.startDate)) errors.push(`The transfer day must be after the start of the current primary assignment (${day(from.startDate)}): it ends on the day before.`);
    if (target && target.row.positionId !== null && target.row.positionId === from.positionId) warnings.push('The target continues the position the employee holds today.');
  }
  if (ctx.additional.some((a) => a.employeeId === employee.id)) warnings.push('The employee has additional assignments; they are not ended by this transfer.');
  if (errors.length || !target) return { ok: false, errors };
  return { ok: true, c: { employee, target, from: from as Checked['from'], reason: w.reason.trim() || `Structure version: ${ctx.version.name}`, date: ctx.version.effectiveFrom! }, warnings };
}

const dataOf = (c: Checked) => ({
  fromAssignmentId: c.from?.id ?? null, fromStamp: fromStampOf(c.from), targetRowId: c.target.row.id, targetPcode: c.target.row.pcode!,
  targetStamp: targetStampOf(c.target.row, c.target.path), effectiveDate: c.date, reason: c.reason,
});
const same = (t: { fromAssignmentId: number | null; fromStamp: string; targetRowId: number; targetPcode: string; targetStamp: string; effectiveDate: Date; reason: string }, d: ReturnType<typeof dataOf>) =>
  t.fromAssignmentId === d.fromAssignmentId && t.fromStamp === d.fromStamp && t.targetRowId === d.targetRowId && t.targetPcode === d.targetPcode && t.targetStamp === d.targetStamp && day(t.effectiveDate) === day(d.effectiveDate) && t.reason === d.reason;

// ── the form: one transfer ───────────────────────────────────────────────────────────────────────────
export async function saveTransfer(companyId: number, versionId: number, input: { employeeId: number; pcode: string; reason: string }, user: AuditUser) {
  return db.$transaction(async (tx) => {
    await lockDraft(tx, companyId, versionId);
    const ctx = await context(companyId, versionId, tx);
    const r = await checkOne(ctx, { employeeId: input.employeeId, pcode: input.pcode, reason: input.reason }, tx);
    if (!r.ok) throw new CoreError(r.errors.join(' '));
    const data = dataOf(r.c);
    const before = ctx.transfers.find((t) => t.employeeId === input.employeeId);
    const t = before
      ? await tx.positionTransfer.update({ where: { id: before.id }, data: { ...data, updatedBy: user.name } })
      : await tx.positionTransfer.create({ data: { ...data, companyId, versionId, employeeId: input.employeeId, createdBy: user.name } });
    await audit(user, { action: before ? 'DRAFT_TRANSFER_UPDATE' : 'DRAFT_TRANSFER_CREATE', entity: 'Structure draft', entityId: String(versionId), entityLabel: `${r.c.employee.employeeNo} → ${data.targetPcode}`, employeeId: r.c.employee.id, moduleCode: 'core', companyId,
      newValueJson: { transfer: t.id, target: data.targetPcode, before: before ? { target: before.targetPcode, reason: before.reason } : null } }, tx);
    return { transfer: t, warnings: r.warnings };
  });
}

/** A transfer is cancelled, never deleted (it stays in the history). */
export async function cancelTransfer(companyId: number, versionId: number, transferId: number, user: AuditUser) {
  await db.$transaction(async (tx) => {
    await lockDraft(tx, companyId, versionId);
    const t = await tx.positionTransfer.findFirst({ where: { id: transferId, versionId, companyId, status: 'PLANNED' }, include: { employee: true } });
    if (!t) throw new CoreError('Transfer not found.');
    await tx.positionTransfer.update({ where: { id: t.id }, data: { status: 'CANCELLED', cancelledAt: new Date(), cancelledBy: user.name } });
    await audit(user, { action: 'DRAFT_TRANSFER_CANCEL', entity: 'Structure draft', entityId: String(versionId), entityLabel: `${t.employee.employeeNo} → ${t.targetPcode}`, employeeId: t.employeeId, moduleCode: 'core', companyId, newValueJson: { transfer: t.id } }, tx);
  });
}

// ── the Excel import ─────────────────────────────────────────────────────────────────────────────────
export const TRANSFER_FIELDS = [
  { key: 'employeeId', label: 'Employee ID', aliases: ['işçi id', 'employee id'] },
  { key: 'employeeNo', label: 'TabelNo', aliases: ['tabel no', 'tabel nömrəsi', 'employee number', 'employee no.', 'işçi nömrəsi'] },
  { key: 'fullName', label: 'Employee (for information)', aliases: ['ad soyad', 'employee name', 'name'] },
  { key: 'currentAssignmentId', label: 'Current assignment ID', aliases: ['cari təyinat id', 'current assignment id'] },
  { key: 'currentPosition', label: 'Current position (for information)', aliases: ['cari vəzifə'] },
  { key: 'currentPcode', label: 'Current PCODE (for information)', aliases: ['cari pcode'] },
  { key: 'currentUnit', label: 'Current structure (for information)', aliases: ['cari struktur'] },
  { key: 'versionId', label: 'Target structure version ID', aliases: ['hədəf struktur versiyası', 'structure version id', 'target structure version'] },
  { key: 'pcode', label: 'New PCODE', aliases: ['yeni pcode', 'new pcode', 'pcode'] },
  { key: 'rowId', label: 'Target position version row ID', aliases: ['vəzifə versiya sətrinin id-si', 'position version row id'] },
  { key: 'effectiveDate', label: 'Effective date', aliases: ['qüvvəyə minmə tarixi', 'effective date'] },
  { key: 'reason', label: 'Reason for the change', aliases: ['dəyişiklik səbəbi', 'reason', 'səbəb'] },
] as const;

export interface TransferPlanItem {
  row: number; action: 'create' | 'update' | 'unchanged' | 'skip' | 'error'; employee: string; employeeId: number | null;
  current: string; currentUnit: string; target: string; targetPath: string; date: string; reason: string; changes: string[];
}
export interface TransferIssue { row: number; field: string; value: string; reason: string; level: 'error' | 'warning' }

type Sheet = { headers: string[]; rows: { n: number; c: string[] }[] };
const cell = (mapping: Record<string, number>, r: Sheet['rows'][number], key: string) => (mapping[key] === undefined ? '' : (r.c[mapping[key]] ?? '').trim());
const isoOf = (s: string) => {
  let m = /^(\d{4})-(\d{2})-(\d{2})(T.*)?$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(s);
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
};

async function analyse(companyId: number, versionId: number, sheet: Sheet, mapping: Record<string, number>, client: Client) {
  const ctx = await context(companyId, versionId, client);
  const issues: TransferIssue[] = [];
  const items: TransferPlanItem[] = [];
  const planned: { item: TransferPlanItem; c: Checked; existing: (typeof ctx.transfers)[number] | undefined }[] = [];
  if (mapping.pcode === undefined) issues.push({ row: 0, field: 'New PCODE', value: '', reason: 'Column "New PCODE" is not mapped', level: 'error' });
  if (mapping.employeeId === undefined && mapping.employeeNo === undefined) issues.push({ row: 0, field: 'TabelNo', value: '', reason: 'Map the Employee ID or the TabelNo column', level: 'error' });
  const byNo = new Map(ctx.employees.map((e) => [e.employeeNo.trim().toLowerCase(), e]));
  const seen = new Map<number, number>();
  for (const r of sheet.rows) {
    const v = Object.fromEntries(TRANSFER_FIELDS.map((f) => [f.key, cell(mapping, r, f.key)]));
    const base: TransferPlanItem = { row: r.n, action: 'skip', employee: v.employeeNo || v.employeeId, employeeId: null, current: '', currentUnit: '', target: v.pcode, targetPath: '', date: '', reason: v.reason, changes: [] };
    const err = (field: string, value: string, reason: string) => { issues.push({ row: r.n, field, value, reason, level: 'error' }); base.action = 'error'; };
    if (!v.pcode) { items.push(base); continue; } // no new position asked for in this row
    // the employee: its id and / or its TabelNo, never its name
    const byId = v.employeeId ? (/^\d+$/.test(v.employeeId) ? ctx.employees.find((e) => e.id === Number(v.employeeId)) : undefined) : undefined;
    const byNumber = v.employeeNo ? byNo.get(v.employeeNo.toLowerCase()) : undefined;
    if (v.employeeId && !byId) err('Employee ID', v.employeeId, 'No employee of this company has this ID');
    if (v.employeeNo && !byNumber) err('TabelNo', v.employeeNo, 'No employee of this company has this TabelNo');
    if (!v.employeeId && !v.employeeNo) err('TabelNo', '', 'Give the Employee ID or the TabelNo');
    if (byId && byNumber && byId.id !== byNumber.id) err('TabelNo', v.employeeNo, `The Employee ID ${v.employeeId} and the TabelNo ${v.employeeNo} are two different employees`);
    const employee = byId ?? byNumber;
    if (employee) {
      base.employee = `${employee.employeeNo} · ${employee.fullName}`; base.employeeId = employee.id;
      if (seen.has(employee.id)) { err('TabelNo', employee.employeeNo, `The same employee is in the file twice (also row ${seen.get(employee.id)})`); const first = items.find((i) => i.row === seen.get(employee.id)); if (first && first.action !== 'error') { first.action = 'error'; issues.push({ row: first.row, field: 'TabelNo', value: employee.employeeNo, reason: `The same employee is in the file twice (also row ${r.n})`, level: 'error' }); } }
      seen.set(employee.id, r.n);
      const from = ctx.primary.get(employee.id);
      base.current = from ? `${from.position.pcode} · ${from.position.title}` : '—'; base.currentUnit = from?.orgUnit.name ?? '';
    }
    if (v.versionId && v.versionId !== String(versionId)) err('Target structure version ID', v.versionId, `The row is for structure version ${v.versionId}, not this draft (${versionId})`);
    const date = v.effectiveDate ? isoOf(v.effectiveDate) : '';
    if (v.effectiveDate && !date) err('Effective date', v.effectiveDate, 'Not a valid date (use YYYY-MM-DD or DD.MM.YYYY)');
    if (v.rowId && !/^\d+$/.test(v.rowId)) err('Target position version row ID', v.rowId, 'Must be a whole number');
    if (employee && base.action !== 'error') {
      const res = await checkOne(ctx, { employeeId: employee.id, pcode: v.pcode, rowId: v.rowId ? Number(v.rowId) : null, date: date || undefined, currentAssignmentId: mapping.currentAssignmentId === undefined ? undefined : v.currentAssignmentId, reason: v.reason }, client);
      if (!res.ok) for (const e of res.errors) err('New PCODE', v.pcode, e);
      else {
        for (const w of res.warnings) issues.push({ row: r.n, field: 'TabelNo', value: employee.employeeNo, reason: w, level: 'warning' });
        base.target = `${res.c.target.row.pcode} · ${res.c.target.row.title}`; base.targetPath = res.c.target.path; base.date = day(res.c.date); base.reason = res.c.reason;
        const existing = ctx.transfers.find((t) => t.employeeId === employee.id);
        const d = dataOf(res.c);
        if (!existing) base.action = 'create';
        else if (same(existing, d)) base.action = 'unchanged';
        else {
          base.action = 'update';
          if (existing.targetRowId !== d.targetRowId) base.changes.push('target');
          if (existing.reason !== d.reason) base.changes.push('reason');
          if (existing.fromAssignmentId !== d.fromAssignmentId || existing.fromStamp !== d.fromStamp || existing.targetStamp !== d.targetStamp || existing.targetPcode !== d.targetPcode || day(existing.effectiveDate) !== day(d.effectiveDate)) base.changes.push('checked again');
        }
        planned.push({ item: base, c: res.c, existing });
      }
    }
    items.push(base);
  }
  // headcount: a warning, never a limit
  const load = new Map<number, number>();
  for (const p of planned.filter((x) => x.item.action !== 'error')) load.set(p.c.target.row.id, (load.get(p.c.target.row.id) ?? 0) + 1);
  for (const t of ctx.transfers) if (!planned.some((p) => p.c.employee.id === t.employeeId)) load.set(t.targetRowId, (load.get(t.targetRowId) ?? 0) + 1);
  for (const [rowId, n] of load) { const x = ctx.byRow.get(rowId); if (x && n > x.row.headcount) issues.push({ row: 0, field: 'New PCODE', value: x.row.pcode!, reason: `${n} employees are planned on ${x.row.pcode} ${x.row.title}, its headcount is ${x.row.headcount}`, level: 'warning' }); }
  const counts = { create: 0, update: 0, unchanged: 0, skip: 0, error: 0 };
  for (const i of items) counts[i.action]++;
  const inFile = new Set(planned.map((p) => p.c.employee.id));
  const untouched = ctx.transfers.filter((t) => !inFile.has(t.employeeId)).length;
  return { items, issues: issues.sort((a, b) => a.row - b.row), counts, untouched, planned, ctx };
}

export async function planTransferImport(companyId: number, versionId: number, sheet: Sheet, mapping: Record<string, number>, client: Client = db) {
  const a = await analyse(companyId, versionId, sheet, mapping, client);
  return { items: a.items, issues: a.issues, counts: a.counts, untouched: a.untouched };
}

/** Writes the planned transfers of a checked file, all or nothing; the draft must not have changed since the preview. */
export async function commitTransferImport(companyId: number, versionId: number, runId: number, revision: string, user: AuditUser) {
  return db.$transaction(async (tx) => {
    const v = await lockDraft(tx, companyId, versionId);
    if (draftRevision(v) !== revision) throw new CoreError('The draft changed after the preview. Check the preview again before importing.');
    const run = await tx.importRun.findFirst({ where: { id: runId, companyId, type: TRANSFER_IMPORT_TYPE, status: 'PREVIEW' } });
    if (!run?.staged || JSON.parse(run.result ?? '{}').structureVersionId !== versionId) throw new CoreError('Import not found.');
    const a = await analyse(companyId, versionId, { headers: JSON.parse(run.headers), rows: JSON.parse(run.staged) }, JSON.parse(run.mapping), tx);
    if (a.counts.error || a.issues.some((i) => i.level === 'error')) throw new CoreError('The file has errors. Correct them and upload it again.');
    let created = 0, updated = 0;
    for (const p of a.planned) {
      if (p.item.action === 'unchanged') continue;
      const d = dataOf(p.c);
      if (p.existing) { await tx.positionTransfer.update({ where: { id: p.existing.id }, data: { ...d, importRunId: run.id, rowNo: p.item.row, updatedBy: user.name } }); updated++; }
      else { await tx.positionTransfer.create({ data: { ...d, companyId, versionId, employeeId: p.c.employee.id, importRunId: run.id, rowNo: p.item.row, createdBy: user.name } }); created++; }
      // one line per transfer — never the file with the employees' data
      await audit(user, { action: p.existing ? 'DRAFT_TRANSFER_UPDATE' : 'DRAFT_TRANSFER_CREATE', entity: 'Structure draft', entityId: String(versionId), entityLabel: `${p.c.employee.employeeNo} → ${d.targetPcode}`, employeeId: p.c.employee.id, moduleCode: 'core', companyId, newValueJson: { run: run.id, row: p.item.row, target: d.targetPcode } }, tx);
    }
    await tx.importRun.update({ where: { id: run.id }, data: { status: 'COMPLETED', staged: null, finishedAt: new Date(), rowsCreated: created, rowsUpdated: updated, rowsSkipped: a.counts.unchanged + a.counts.skip, rowsFailed: 0, result: JSON.stringify({ structureVersionId: versionId, counts: a.counts }) } });
    await audit(user, { action: 'DRAFT_TRANSFER_IMPORT', entity: 'Structure draft', entityId: String(versionId), entityLabel: run.fileName, moduleCode: 'core', companyId, newValueJson: { run: run.id, created, updated, unchanged: a.counts.unchanged, skipped: a.counts.skip } }, tx);
    return { created, updated, unchanged: a.counts.unchanged };
  }, { timeout: 120000 });
}

// ── completeness ─────────────────────────────────────────────────────────────────────────────────────
/** Who gets a new position, who does not, whose position ends without a transfer, empty positions, headcount. */
export async function transferSummary(companyId: number, versionId: number, client: Client = db) {
  const ctx = await context(companyId, versionId, client);
  const rows = await client.positionVersion.findMany({ where: { versionId }, select: { id: true, positionId: true, pcode: true, title: true, headcount: true } });
  const kept = new Map(rows.filter((r) => r.positionId !== null).map((r) => [r.positionId!, r]));
  const planned = ctx.transfers.map((t) => ({ t, stale: staleReasons(t, ctx), employee: ctx.employees.find((e) => e.id === t.employeeId)! }));
  const withTransfer = new Set(ctx.transfers.map((t) => t.employeeId));
  const active = ctx.employees.filter((e) => e.active);
  const without = active.filter((e) => !withTransfer.has(e.id));
  const staying = without.filter((e) => ctx.primary.has(e.id) && kept.has(ctx.primary.get(e.id)!.positionId));
  const ending = without.filter((e) => ctx.primary.has(e.id) && !kept.has(ctx.primary.get(e.id)!.positionId));
  const noPrimary = without.filter((e) => !ctx.primary.has(e.id));
  const additionalEnding = ctx.additional.filter((a) => !kept.has(a.positionId));
  // planned occupancy of each draft position: transfers to it + employees who stay on the position it continues
  const load = new Map<number, number>();
  for (const p of planned) load.set(p.t.targetRowId, (load.get(p.t.targetRowId) ?? 0) + 1);
  for (const e of staying) { const r = kept.get(ctx.primary.get(e.id)!.positionId)!; load.set(r.id, (load.get(r.id) ?? 0) + 1); }
  const positions = rows.map((r) => ({ ...r, planned: load.get(r.id) ?? 0 }));
  return {
    version: ctx.version,
    planned, stale: planned.filter((p) => p.stale.length),
    staying: staying.map((e) => ({ e, a: ctx.primary.get(e.id)! })), ending: ending.map((e) => ({ e, a: ctx.primary.get(e.id)! })), noPrimary,
    additionalEnding,
    vacant: positions.filter((p) => p.headcount > 0 && p.planned === 0),
    over: positions.filter((p) => p.planned > p.headcount),
    positions,
    blocks: [
      ...ending.map((e) => `${e.employeeNo} ${e.fullName}: the current position is not continued in the draft and there is no transfer`),
      ...additionalEnding.map((a) => `${ctx.employees.find((e) => e.id === a.employeeId)?.employeeNo ?? a.employeeId}: an additional assignment on ${a.position.pcode} ends with the position — end it first`),
      ...planned.filter((p) => p.stale.length).map((p) => `${p.employee.employeeNo}: the transfer is out of date`),
    ],
  };
}

// ── the template ─────────────────────────────────────────────────────────────────────────────────────
/** One row per employee with the current primary assignment; a planned transfer is filled in. Codes and TabelNo as text. */
export async function transferTemplate(companyId: number, versionId: number, includeInactive: boolean, t: (k: string) => string) {
  const ctx = await context(companyId, versionId);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(t('Transfers'));
  const TEXT = new Set(['employeeNo', 'currentPcode', 'pcode', 'effectiveDate']);
  ws.columns = TRANSFER_FIELDS.map((f) => ({ width: f.key.includes('Position') || f.key === 'fullName' || f.key === 'currentUnit' ? 34 : 18, style: TEXT.has(f.key) ? { numFmt: '@' } : {} }));
  ws.addRow(TRANSFER_FIELDS.map((f) => t(f.label))).font = { bold: true };
  const planned = new Map(ctx.transfers.map((x) => [x.employeeId, x]));
  for (const e of ctx.employees.filter((x) => includeInactive || x.active)) {
    const a = ctx.primary.get(e.id);
    const p = planned.get(e.id);
    const row = ws.addRow([e.id, e.employeeNo, e.fullName, a?.id ?? '', a?.position.title ?? '', a?.position.pcode ?? '', a?.orgUnit.name ?? '', ctx.version.id, p?.targetPcode ?? '', p?.targetRowId ?? '', day(ctx.version.effectiveFrom), p?.reason ?? '']);
    TRANSFER_FIELDS.forEach((f, i) => { if (TEXT.has(f.key)) { const c = row.getCell(i + 1); c.value = c.value === null || c.value === undefined ? '' : String(c.value); c.numFmt = '@'; } });
  }
  ws.views = [{ state: 'frozen', ySplit: 1, xSplit: 3 }];
  const info = wb.addWorksheet(t('About'));
  info.columns = [{ width: 32 }, { width: 100 }];
  const exportId = `SV${ctx.version.id}-${sha(draftRevision(ctx.version)).slice(0, 6)}-${ctx.ex.stamp}`;
  for (const [k, v] of [
    [t('Status'), t('DRAFT — transfers prepared here change no assignment until the structure version is activated.')],
    [t('Structure version'), `${ctx.version.id} · ${ctx.version.name}`], [t('Effective date'), day(ctx.version.effectiveFrom) || t('not set')],
    [t('Export ID'), exportId], [t('Code stamp'), ctx.ex.stamp], [t('Prepared at'), new Date().toISOString().slice(0, 19).replace('T', ' ')],
    [t('Use'), t('Write the New PCODE of the position export next to each employee. The row ID is found by the server; if you give it, it must be the row of that PCODE. Rows without a New PCODE are left out. Employees are found by ID or TabelNo, never by name.')],
  ]) info.addRow([k, v]).getCell(2).numFmt = '@';
  info.getColumn(1).font = { bold: true };
  return { wb, exportId, rows: ws.rowCount - 1 };
}
