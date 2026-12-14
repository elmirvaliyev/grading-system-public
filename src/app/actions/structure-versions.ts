'use server';

// Structure drafts (docs/11 step B). Administrator level and the EDIT right on core:structure; rows of positions
// also need EDIT on core:positions. Checked here, on the server; the company is the user's own. A draft never
// changes the live structure, so these are audited as "Structure draft" actions, not as unit or position changes.

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { db } from '@/server/db';
import { authorize, permit, type SessionUser } from '@/server/auth';
import { CORE_POSITIONS, CORE_STRUCTURE, moduleRes } from '@/platform/permissions';
import { CoreError } from '@/core/lookups';
import { parseDay } from '@/core/curation';
import { issueDraftCodes } from '@/core/structure-draft-codes';
import { activateDraft } from '@/core/structure-activation';
import { cancelTransfer, commitTransferImport, saveTransfer, TRANSFER_FIELDS, TRANSFER_IMPORT_TYPE } from '@/core/structure-transfers';
import { autoMap } from '@/server/import/engine';
import { az } from '@/i18n/az';
import { createDraft, discardDraft, removeRow, resolveStale, restoreLive, savePositionRow, saveUnitRow, updateDraftInfo, type StaleDecision } from '@/core/structure-drafts';
import { DRAFT_FIELDS, DRAFT_IMPORT_TYPE, commitDraftImport, draftAutoMap } from '@/server/import/structure-draft';
import { MAX_FILE_BYTES, readSheet } from '@/server/import/engine';
import { run, text, type ActionResult } from './helpers';

async function drafter(positions = false): Promise<SessionUser> {
  const user = await authorize('ADMIN');
  await permit(CORE_STRUCTURE, 'EDIT', 'core');
  if (positions) await permit(CORE_POSITIONS, 'EDIT', 'core');
  return user;
}
const company = (u: SessionUser) => u.companyId ?? 1;
const num = (fd: FormData, key: string) => { const v = text(fd, key); if (!/^\d+$/.test(v)) throw new CoreError('Record not found.'); return Number(v); };
const optNum = (fd: FormData, key: string) => { const v = text(fd, key); if (!v) return null; if (!/^\d+$/.test(v)) throw new CoreError('Record not found.'); return Number(v); };
const intField = (fd: FormData, key: string, label: string) => { const v = text(fd, key); if (!v) return null; if (!/^\d+$/.test(v)) throw new CoreError(`${label}: a whole number, 0 or more.`); return Number(v); };
const page = (id: number, tab?: string) => `/structures/versions/${id}${tab ? `?tab=${tab}` : ''}`;
const done = (id: number, msg = 'Saved') => { revalidatePath('/structures/versions', 'layout'); revalidatePath(page(id)); return msg; };
const kindOf = (fd: FormData) => { const k = text(fd, 'kind'); if (k !== 'unit' && k !== 'position') throw new CoreError('Record not found.'); return k; };

export async function createDraftAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  let id = 0;
  const r = await run(async () => {
    const user = await drafter(true);
    const from = text(fd, 'from') === 'ACTIVE' ? 'ACTIVE' : 'EMPTY';
    id = (await createDraft(company(user), { name: text(fd, 'name'), note: text(fd, 'note') || null, from }, user)).id;
    return done(id, 'Draft created');
  });
  if (r.ok && id) redirect(page(id));
  return r;
}

export async function updateDraftInfoAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await drafter();
    const id = num(fd, 'versionId');
    const raw = text(fd, 'effectiveFrom');
    const effectiveFrom = raw ? parseDay(raw) : null;
    if (raw && !effectiveFrom) throw new CoreError('Not a valid date (use YYYY-MM-DD or DD.MM.YYYY)');
    await updateDraftInfo(company(user), id, { name: text(fd, 'name'), note: text(fd, 'note') || null, ...(fd.has('effectiveFrom') ? { effectiveFrom } : {}) }, user);
    return done(id);
  });
}

export async function discardDraftAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await drafter(); const id = num(fd, 'versionId'); await discardDraft(company(user), id, text(fd, 'reason'), user); return done(id, 'Draft discarded'); });
}

export async function saveUnitRowAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  let back = '';
  const r = await run(async () => {
    const user = await drafter();
    const versionId = num(fd, 'versionId');
    await saveUnitRow(company(user), versionId, {
      id: optNum(fd, 'id'), name: text(fd, 'name'), nameEn: text(fd, 'nameEn') || null, unitTypeId: optNum(fd, 'unitTypeId'), segmentId: optNum(fd, 'segmentId'),
      parentRowId: optNum(fd, 'parentRowId'), externalRef: text(fd, 'externalRef') || null, orgUnitId: optNum(fd, 'orgUnitId'),
      ...(fd.has('curation') ? { curation: text(fd, 'curation') === 'NONE' ? 'NONE' as const : /^\d+$/.test(text(fd, 'curation')) ? Number(text(fd, 'curation')) : 'INHERIT' as const } : {}),
    }, user);
    back = page(versionId);
    return done(versionId);
  });
  if (r.ok && back) redirect(back);
  return r;
}

export async function savePositionRowAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  let back = '';
  const r = await run(async () => {
    const user = await drafter(true);
    const versionId = num(fd, 'versionId');
    await savePositionRow(company(user), versionId, {
      id: optNum(fd, 'id'), title: text(fd, 'title'), titleEn: text(fd, 'titleEn') || null, titleDetail: text(fd, 'titleDetail'), unitRowId: optNum(fd, 'unitRowId'),
      headcount: intField(fd, 'headcount', 'Headcount') ?? 0, approvedHeadcount: intField(fd, 'approvedHeadcount', 'Approved headcount'),
      jobFamilyId: optNum(fd, 'jobFamilyId'), jobCategoryId: optNum(fd, 'jobCategoryId'), reportsToRowId: optNum(fd, 'reportsToRowId'),
      externalRef: text(fd, 'externalRef') || null, positionId: optNum(fd, 'positionId'),
    }, user);
    back = page(versionId, 'positions');
    return done(versionId);
  });
  if (r.ok && back) redirect(back);
  return r;
}

export async function removeRowAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const kind = kindOf(fd); const user = await drafter(kind === 'position'); const id = num(fd, 'versionId'); await removeRow(company(user), id, kind, num(fd, 'row'), user); return done(id, 'Removed from the draft'); });
}

export async function restoreLiveAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const kind = kindOf(fd); const user = await drafter(kind === 'position'); const id = num(fd, 'versionId'); await restoreLive(company(user), id, kind, num(fd, 'id'), user); return done(id, 'Added to the draft'); });
}

const DECISIONS: StaleDecision[] = ['TAKE_LIVE', 'KEEP_DRAFT', 'ADD', 'IGNORE', 'REMOVE_ROW', 'KEEP_AS_NEW'];
export async function resolveStaleAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const kind = kindOf(fd);
    const user = await drafter(kind === 'position');
    const id = num(fd, 'versionId');
    const decision = text(fd, 'decision') as StaleDecision;
    if (!DECISIONS.includes(decision)) throw new CoreError('Choose a decision.');
    await resolveStale(company(user), id, kind, num(fd, 'id'), decision, user);
    return done(id, 'Decision saved');
  });
}

/**
 * "Issue codes" (docs/11 step C): fixed structure codes and PCODEs for the draft, from the shared counters.
 * The Administrator with the APPROVE right on core:structure (it reserves codes for good).
 */
export async function issueDraftCodesAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await authorize('ADMIN');
    await permit(CORE_STRUCTURE, 'APPROVE', 'core');
    await permit(CORE_POSITIONS, 'EDIT', 'core');
    const id = num(fd, 'versionId');
    const r = await issueDraftCodes(company(user), id, user);
    return done(id, r.units + r.positions ? `Codes issued: ${r.units} structure codes, ${r.positions} PCODEs (${r.reissued} issued again)` : 'Every code is issued already; nothing changed');
  });
}

// ── activation (docs/11 step E) ─────────────────────────────────────────────────────────────────────
/**
 * Activates the draft: the Administrator with APPROVE on core:structure, EDIT on core:positions and EDIT on the core
 * module (assignments). `stamp` is the preview that was approved; the server checks it again in the transaction.
 */
export async function activateDraftAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  let ok = false;
  const r = await run(async () => {
    const user = await authorize('ADMIN');
    await permit(CORE_STRUCTURE, 'APPROVE', 'core');
    await permit(CORE_POSITIONS, 'EDIT', 'core');
    await permit(moduleRes('core'), 'EDIT');
    const id = num(fd, 'versionId');
    const c = await activateDraft(company(user), id, { stamp: text(fd, 'stamp'), gradingAck: text(fd, 'gradingAck') === 'on' }, user);
    revalidatePath('/', 'layout');
    ok = true;
    return `Activated: ${c.unitsCreated} new units, ${c.positionsCreated} new positions, ${c.codesChanged} codes changed, ${c.transfers} transfers applied`;
  });
  if (ok) redirect('/structures/versions?activated=1');
  return r;
}

// ── employee transfers (docs/11 step D) ────────────────────────────────────────────────────────────
/**
 * Transfers are prepared by the Administrator who may edit the structure (core:structure EDIT) and the employees
 * and their assignments (core EDIT — the right of the Employees screens). Nothing of an assignment changes here.
 */
async function transferer(): Promise<SessionUser> {
  const user = await authorize('ADMIN');
  await permit(CORE_STRUCTURE, 'EDIT', 'core');
  await permit(moduleRes('core'), 'EDIT');
  return user;
}
const transferPage = (id: number) => `${page(id, 'transfers')}`;

export async function saveTransferAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await transferer();
    const id = num(fd, 'versionId');
    const r = await saveTransfer(company(user), id, { employeeId: num(fd, 'employeeId'), pcode: text(fd, 'pcode'), reason: text(fd, 'reason') }, user);
    revalidatePath(transferPage(id));
    return done(id, r.warnings.length ? `Saved — ${r.warnings.join(' ')}` : 'Saved');
  });
}

export async function cancelTransferAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => { const user = await transferer(); const id = num(fd, 'versionId'); await cancelTransfer(company(user), id, num(fd, 'transfer'), user); return done(id, 'Transfer cancelled'); });
}

async function ownTransferRun(user: SessionUser, runId: number, versionId: number) {
  const r = await db.importRun.findFirst({ where: { id: runId, companyId: company(user), type: TRANSFER_IMPORT_TYPE } });
  if (!r || JSON.parse(r.result ?? '{}').structureVersionId !== versionId) throw new CoreError('Import not found.');
  return r;
}
const transferMap = (headers: string[]) => autoMap(headers, TRANSFER_FIELDS.map((f) => ({ key: f.key, label: f.label, aliases: [...f.aliases, az[f.label] ?? ''].filter(Boolean) })));

/** Reads an employee transfer file and stages it for the preview; nothing is planned yet. */
export async function uploadTransferImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  let to = '';
  const r = await run(async () => {
    const user = await transferer();
    const versionId = num(fd, 'versionId');
    const v = await db.structureVersion.findFirst({ where: { id: versionId, companyId: company(user), status: 'DRAFT' } });
    if (!v) throw new CoreError('Only a draft structure version can be changed; the active and archived versions are read only.');
    const file = fd.get('file');
    if (!(file instanceof File) || file.size === 0) throw new CoreError('Choose an .xlsx file.');
    if (!file.name.toLowerCase().endsWith('.xlsx')) throw new CoreError('Only .xlsx files are supported.');
    if (file.size > MAX_FILE_BYTES) throw new CoreError('The file is larger than 5 MB.');
    const sheet = await readSheet(await file.arrayBuffer());
    const row = await db.importRun.create({ data: {
      type: TRANSFER_IMPORT_TYPE, fileName: file.name.replace(/[^\p{L}\p{N}.\- _()]+/gu, '_').slice(0, 150), mode: 'UPDATE', atomic: true, companyId: company(user),
      headers: JSON.stringify(sheet.headers), mapping: JSON.stringify(transferMap(sheet.headers)), staged: JSON.stringify(sheet.rows), rowsRead: sheet.rows.length,
      userId: user.id, userName: user.name, result: JSON.stringify({ structureVersionId: versionId }),
    } });
    to = `${transferPage(versionId)}&run=${row.id}`;
    return 'Read';
  });
  if (r.ok && to) redirect(to);
  return r;
}

export async function remapTransferImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await transferer();
    const versionId = num(fd, 'versionId');
    const r = await ownTransferRun(user, num(fd, 'run'), versionId);
    if (r.status !== 'PREVIEW') throw new CoreError('This import is finished.');
    const headers = JSON.parse(r.headers) as string[];
    const mapping: Record<string, number> = {};
    for (const f of TRANSFER_FIELDS) { const v = text(fd, `map_${f.key}`); if (/^\d+$/.test(v) && Number(v) < headers.length) mapping[f.key] = Number(v); }
    await db.importRun.update({ where: { id: r.id }, data: { mapping: JSON.stringify(mapping) } });
    return done(versionId, 'Mapping saved');
  });
}

export async function commitTransferImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await transferer();
    const versionId = num(fd, 'versionId');
    await ownTransferRun(user, num(fd, 'run'), versionId);
    const c = await commitTransferImport(company(user), versionId, num(fd, 'run'), text(fd, 'revision'), user);
    return done(versionId, `Transfers saved in the draft: ${c.created} new, ${c.updated} updated, ${c.unchanged} unchanged`);
  });
}

export async function cancelTransferImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await transferer();
    const versionId = num(fd, 'versionId');
    const r = await ownTransferRun(user, num(fd, 'run'), versionId);
    if (r.status === 'PREVIEW') await db.importRun.update({ where: { id: r.id }, data: { status: 'CANCELLED', staged: null, finishedAt: new Date() } });
    return done(versionId, 'Cancelled');
  });
}

// ── Excel import into the draft ──────────────────────────────────────────────────────────────────────
async function ownDraftRun(user: SessionUser, runId: number, versionId: number) {
  const r = await db.importRun.findFirst({ where: { id: runId, companyId: company(user), type: DRAFT_IMPORT_TYPE } });
  if (!r || JSON.parse(r.result ?? '{}').structureVersionId !== versionId) throw new CoreError('Import not found.');
  return r;
}

/** Reads the file and stages it for the preview; nothing changes in the draft yet. */
export async function uploadDraftImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  let to = '';
  const r = await run(async () => {
    const user = await drafter(true);
    const versionId = num(fd, 'versionId');
    const v = await db.structureVersion.findFirst({ where: { id: versionId, companyId: company(user), status: 'DRAFT' } });
    if (!v) throw new CoreError('Only a draft structure version can be changed; the active and archived versions are read only.');
    const file = fd.get('file');
    if (!(file instanceof File) || file.size === 0) throw new CoreError('Choose an .xlsx file.');
    if (!file.name.toLowerCase().endsWith('.xlsx')) throw new CoreError('Only .xlsx files are supported.');
    if (file.size > MAX_FILE_BYTES) throw new CoreError('The file is larger than 5 MB.');
    const sheet = await readSheet(await file.arrayBuffer());
    const row = await db.importRun.create({ data: {
      type: DRAFT_IMPORT_TYPE, fileName: file.name.replace(/[^\p{L}\p{N}.\- _()]+/gu, '_').slice(0, 150), mode: 'UPDATE', atomic: true, companyId: company(user),
      headers: JSON.stringify(sheet.headers), mapping: JSON.stringify(draftAutoMap(sheet.headers)), staged: JSON.stringify(sheet.rows), rowsRead: sheet.rows.length,
      userId: user.id, userName: user.name, result: JSON.stringify({ structureVersionId: versionId }),
    } });
    to = `${page(versionId, 'import')}&run=${row.id}`;
    return 'Read';
  });
  if (r.ok && to) redirect(to);
  return r;
}

/** A column mapping chosen on the preview. */
export async function remapDraftImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await drafter(true);
    const versionId = num(fd, 'versionId');
    const r = await ownDraftRun(user, num(fd, 'run'), versionId);
    if (r.status !== 'PREVIEW') throw new CoreError('This import is finished.');
    const headers = JSON.parse(r.headers) as string[];
    const mapping: Record<string, number> = {};
    for (const f of DRAFT_FIELDS) { const v = text(fd, `map_${f.key}`); if (/^\d+$/.test(v) && Number(v) < headers.length) mapping[f.key] = Number(v); }
    await db.importRun.update({ where: { id: r.id }, data: { mapping: JSON.stringify(mapping) } });
    return done(versionId, 'Mapping saved');
  });
}

export async function commitDraftImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await drafter(true);
    const versionId = num(fd, 'versionId');
    await ownDraftRun(user, num(fd, 'run'), versionId);
    const c = await commitDraftImport(company(user), versionId, num(fd, 'run'), text(fd, 'revision'), user);
    return done(versionId, `Imported into the draft: ${c.create} new, ${c.update} updated, ${c.remove} removed, ${c.unchanged} unchanged`);
  });
}

export async function cancelDraftImportAction(_: ActionResult, fd: FormData): Promise<ActionResult> {
  return run(async () => {
    const user = await drafter(true);
    const versionId = num(fd, 'versionId');
    const r = await ownDraftRun(user, num(fd, 'run'), versionId);
    if (r.status === 'PREVIEW') await db.importRun.update({ where: { id: r.id }, data: { status: 'CANCELLED', staged: null, finishedAt: new Date() } });
    return done(versionId, 'Cancelled');
  });
}

