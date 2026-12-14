'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { db } from '@/server/db';
import { authorize, permit, type SessionUser } from '@/server/auth';
import { CORE_LOOKUPS, CORE_POSITIONS, CORE_STRUCTURE, moduleRes, type Action } from '@/platform/permissions';
import { autoMap, commitImport, fieldsFor, importRes, isImportType, isMode, MAX_FILE_BYTES, readSheet, savedMapping, type ImportType } from '@/server/import/engine';
import { flag, InputError, run, text, type ActionResult } from './helpers';

/**
 * Import changes positions and structures, so it needs an editing permission level (Administrator
 * or HR) AND the import permissions of Access Management: View on the Import module and on the
 * import type, Create to add records, Edit to update existing ones. All checked here, on the server.
 */
async function gate(type: string, action: Action): Promise<SessionUser> {
  const user = await authorize('ADMIN', 'HR');
  await permit(moduleRes('import'), 'VIEW');
  await permit(importRes(type), action, 'import');
  // core master data is also governed by Core HR: the reference lists by their own resource (B4.1)
  if (CORE_TYPES.includes(type)) { const [res, parent] = coreRes(type); await permit(res, action === 'VIEW' ? 'VIEW' : action, parent); }
  return user;
}
const CORE_TYPES = ['employees', 'assignments', 'lookups', 'jobFamilies', 'jobCategories'];
const LOOKUP_TYPES = ['lookups', 'jobFamilies', 'jobCategories'];
const coreRes = (type: string): [string, undefined] | [string, string] => (LOOKUP_TYPES.includes(type) ? [CORE_LOOKUPS, 'core'] : [moduleRes('core'), undefined]);

async function ownRun(id: number, user: SessionUser) {
  const row = await db.importRun.findUnique({ where: { id } });
  // a structure-draft import (docs/11 step B) is staged here too, but it is never handled by the Data import
  if (!row || !isImportType(row.type) || (row.userId !== user.id && user.role !== 'ADMIN')) throw new InputError('Import not found.');
  return row;
}

/** Steps 1–3: reads the file, maps the columns and stages the rows for the preview. Nothing is imported yet. */
export async function uploadImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const type = text(fd, 'type');
    if (!isImportType(type)) throw new InputError('Choose what to import.');
    const user = await gate(type, 'VIEW');
    const mode = text(fd, 'mode');
    const file = fd.get('file');
    if (!(file instanceof File) || file.size === 0) throw new InputError('Choose an .xlsx file.');
    if (!file.name.toLowerCase().endsWith('.xlsx')) throw new InputError('Only .xlsx files are supported.');
    if (file.size > MAX_FILE_BYTES) throw new InputError('The file is larger than 5 MB.');
    const sheet = await readSheet(await file.arrayBuffer());
    const mapping = autoMap(sheet.headers, await fieldsFor(type as ImportType), await savedMapping(type as ImportType, user.companyId ?? 1));
    const row = await db.importRun.create({ data: {
      type, fileName: file.name.replace(/[^\p{L}\p{N}.\- _()]+/gu, '_').slice(0, 150), mode: isMode(mode) ? mode : 'SKIP', atomic: flag(fd, 'atomic'), companyId: user.companyId ?? 1,
      headers: JSON.stringify(sheet.headers), mapping: JSON.stringify(mapping), staged: JSON.stringify(sheet.rows), rowsRead: sheet.rows.length,
      userId: user.id, userName: user.name,
    } });
    redirect(`/import/${row.id}`);
  });
}

/** Steps 4–5: changes the column mapping and the duplicate handling of a staged import. */
export async function updateImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const id = Number(text(fd, 'id'));
    const user = await authorize('ADMIN', 'HR');
    const row = await ownRun(id, user);
    await gate(row.type, 'VIEW');
    if (row.status !== 'PREVIEW') throw new InputError('This import is no longer waiting for confirmation.');
    const headers = JSON.parse(row.headers) as string[];
    const mapping: Record<string, number> = {};
    const used = new Set<number>();
    for (const f of await fieldsFor(row.type as ImportType)) {
      const v = text(fd, `map|${f.key}`);
      if (v === '') continue;
      const col = Number(v);
      if (!Number.isInteger(col) || col < 0 || col >= headers.length) throw new InputError('Unknown column.');
      if (used.has(col)) throw new InputError('The same column is mapped to two fields.');
      used.add(col); mapping[f.key] = col;
    }
    const mode = text(fd, 'mode');
    await db.importRun.update({ where: { id }, data: { mapping: JSON.stringify(mapping), mode: isMode(mode) ? mode : row.mode, allowScored: flag(fd, 'allowScored'), atomic: flag(fd, 'atomic') } });
    revalidatePath(`/import/${id}`);
    return 'Mapping applied — check the preview below';
  });
}

/** Step 8: saves the valid rows. The rows are validated once more inside the transaction. */
export async function confirmImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const id = Number(text(fd, 'id'));
    const user = await authorize('ADMIN', 'HR');
    const row = await ownRun(id, user);
    await gate(row.type, 'VIEW');
    if (CORE_TYPES.includes(row.type)) await permit(coreRes(row.type)[0], 'EDIT', coreRes(row.type)[1]);
    const res = await commitImport(id, user, async (plan) => {
      if (plan.counts.create + plan.counts.update === 0) throw new InputError('There is nothing to import: no row is valid.');
      if (plan.counts.create) await permit(importRes(row.type), 'CREATE', 'import');
      // creating master data by import also needs the right to create it on its own page: units and positions apart (B4.5)
      if (plan.counts.create && row.type === 'positions') await permit(CORE_POSITIONS, 'CREATE', 'core');
      if (plan.counts.create && row.type === 'units') await permit(CORE_STRUCTURE, 'CREATE', 'core');
      if (plan.counts.update) await permit(importRes(row.type), 'EDIT', 'import');
    });
    revalidatePath('/', 'layout');
    if (res.rejected) return { ok: `Nothing was saved: ${res.rowsFailed} rows have errors (all-or-nothing import).` };
    return `Import finished: ${res.rowsCreated} created, ${res.rowsUpdated} updated, ${res.rowsSkipped} skipped, ${res.rowsFailed} failed.`;
  });
}

/** Leaves without saving anything; the staged rows are removed. */
export async function cancelImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const id = Number(text(fd, 'id'));
    const user = await authorize('ADMIN', 'HR');
    const row = await ownRun(id, user);
    if (row.status !== 'PREVIEW') throw new InputError('This import is no longer waiting for confirmation.');
    await db.importRun.update({ where: { id }, data: { status: 'CANCELLED', staged: null, finishedAt: new Date() } });
    revalidatePath('/import', 'layout');
    redirect('/import');
  });
}
