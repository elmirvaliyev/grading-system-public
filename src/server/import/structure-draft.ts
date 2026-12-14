// Excel import INTO A STRUCTURE DRAFT (docs/11 step B, 2026-10-28). It reuses the file reading, the column
// mapping and the issue format of the import engine (readSheet, autoMap, Issue), but it is not one of the
// engine's import types: it writes draft rows only, never the live structure, and it is staged in an
// ImportJob of its own type ("structureDraft") that the Data import pages do not list.
//
// One file holds units and positions. Every row has an external key; parents and "reports to" refer to keys.
// All rows are read first, then the links are resolved, so a parent may stand below its child in the file.
// A row continues a live record only by its stable ID (unit id or OU code; position id or PCODE) or by the
// live external key of a position — never by its name (a same-named record is shown as a hint). Importing the
// same file again finds the draft rows by their keys: nothing is created twice. Draft rows not in the file
// stay as they are; a row is taken out of the draft only when the file says so (column "Action": Remove).
// Positions keep the order of the source rows (the later automatic PCODE follows it).
// No PCODE is issued, no counter or ledger is written, no assignment and no reference value is created.

import ExcelJS from 'exceljs';
import type { Position, Prisma, PositionVersion, UnitVersion } from '@prisma/client';
import { db } from '@/server/db';
import { audit, type AuditUser } from '@/server/audit';
import { az } from '@/i18n/az';
import { CoreError } from '@/core/lookups';
import { loadRefs, matchRefText, refKey, type RefRow } from '@/core/reference-rules';
import { DEPTH_ERROR, MAX_LEVEL, draftRevision, liveCode, lockDraft, normaliseDraft, removeRow, retireDraftCode } from '@/core/structure-drafts';
import { autoMap, type FieldDef, type Issue, type Sheet } from './engine';

type Tx = Prisma.TransactionClient;
export const DRAFT_IMPORT_TYPE = 'structureDraft';

export const DRAFT_FIELDS: FieldDef[] = [
  { key: 'recordType', label: 'Record type', required: true, aliases: ['type of record', 'qeyd növü', 'record'] },
  { key: 'externalRef', label: 'External key', required: true, aliases: ['external key', 'external id', 'xarici açar', 'xarici istinad açarı', 'shape id'] },
  { key: 'stableId', label: 'Existing ID', aliases: ['existing id', 'mövcud id', 'stable id', 'sabit id'] },
  { key: 'action', label: 'Action', aliases: ['əməliyyat'] },
  { key: 'name', label: 'Name', required: true, aliases: ['ad', 'title', 'vəzifə adı', 'vahidin adı'] },
  { key: 'nameEn', label: 'Name (EN)', aliases: ['ad (en)', 'title (en)'] },
  { key: 'parentKey', label: 'Parent unit (external key)', aliases: ['parent', 'parent key', 'ana vahid', 'ana vahidin xarici açarı'] },
  { key: 'reportsToKey', label: 'Reports to (external key)', aliases: ['reports to', 'rəhbər vəzifə', 'rəhbər vəzifənin xarici açarı'] },
  { key: 'unitType', label: 'Organisational unit type', aliases: ['unit type', 'struktur növü'] },
  { key: 'codingLevel', label: 'Coding level', aliases: ['kodlaşdırma pilləsi', 'pillə'] },
  { key: 'jobFamily', label: 'Job family', aliases: ['iş ailəsi'] },
  { key: 'jobCategory', label: 'Position category', aliases: ['vəzifə kateqoriyası', 'kateqoriya', 'job category'] },
  { key: 'headcount', label: 'Headcount', kind: 'int', aliases: ['ştat sayı', 'ştat'] },
  { key: 'sourceRow', label: 'Source row number', kind: 'int', aliases: ['mənbə sətir nömrəsi', 'source row'] },
];
export const DRAFT_NOTES: Record<string, string> = {
  recordType: 'Unit or Position',
  externalRef: 'Stable key of the row in the source (e.g. the Visio shape ID); unique in the file; importing the file again updates the same draft rows',
  stableId: 'Only for a record that continues an existing one: unit ID or unit code (OU…), position ID or Pcode. Never matched by name',
  action: 'Empty = add or update; Remove = take the row out of the draft',
  name: 'Unit name or position title',
  nameEn: 'Optional',
  parentKey: 'Unit: its parent unit; Position: the unit it belongs to. The external key of a row in the file or in the draft, or the code (OU…) of an existing unit kept in the draft',
  reportsToKey: 'Position only: the position it reports to (external key, or the Pcode of a position kept in the draft). Not the structure parent',
  unitType: 'Unit only: from the list of unit types (not created here)',
  codingLevel: 'Unit only, optional: the coding level of the company scheme (not the grading type)',
  jobFamily: 'Position only, optional: an existing job family',
  jobCategory: 'Position only, optional: an existing position category',
  headcount: 'Position only: whole number, 0 or more',
  sourceRow: 'Optional: the order of the positions in the source; empty = the row of the sheet',
};
const low = (s: string) => s.trim().toLocaleLowerCase('az');
const isUnit = (s: string) => ['unit', 'vahid', 'struktur vahidi', 'structure unit', 'organisational unit'].includes(low(s));
const isPosition = (s: string) => ['position', 'vəzifə'].includes(low(s));
const isRemove = (s: string) => ['remove', 'çıxar', 'ləğv'].includes(low(s));

export interface DraftPlanItem {
  row: number; key: string; kind: 'unit' | 'position'; action: 'create' | 'update' | 'unchanged' | 'remove' | 'error';
  name: string; continues: string | null; targetRowId: number | null; changes: string[];
}
export interface DraftPlan {
  items: DraftPlanItem[]; issues: Issue[]; untouched: { kind: 'unit' | 'position'; id: number; name: string }[];
  counts: Record<DraftPlanItem['action'], number>;
}

/** A link of a row: another row of the file, a draft row, or none. */
type Ref = { file: FileRow } | { draft: number } | null;
interface FileRow {
  n: number; kind: 'unit' | 'position'; key: string; v: Record<string, string>; remove: boolean; bad: boolean;
  stable: number | null; basis: 'STABLE_ID' | 'EXTERNAL_KEY' | null;
  target: UnitVersion | PositionVersion | null;
  parent: Ref; reportsTo: Ref; typeId: number | null; segmentId: number | null; familyId: number | null; categoryId: number | null; headcount: number | null; order: number;
}

/** Reads every row, resolves identities and links, checks the resulting tree. Writes nothing. */
async function analyse(companyId: number, versionId: number, sheet: Sheet, mapping: Record<string, number>, tx: Tx | typeof db) {
  const issues: Issue[] = [];
  const err = (row: number, field: string, value: string, reason: string) => issues.push({ row, field, value, reason, level: 'error' });
  const warn = (row: number, field: string, value: string, reason: string) => issues.push({ row, field, value, reason, level: 'warning' });
  for (const f of DRAFT_FIELDS) if (f.required && mapping[f.key] === undefined) err(0, f.label, '', `Column "${f.label}" is not mapped`);

  const [units, positions, liveUnits, livePositions, types, families, categories, segments] = await Promise.all([
    tx.unitVersion.findMany({ where: { versionId } }), tx.positionVersion.findMany({ where: { versionId } }),
    tx.orgUnit.findMany({ where: { companyId, deletedAt: null } }), tx.position.findMany({ where: { companyId, deletedAt: null } }),
    loadRefs(tx, 'unitType', companyId), loadRefs(tx, 'family', companyId), loadRefs(tx, 'category', companyId),
    tx.codeSegment.findMany({ where: { scheme: { companyId } } }),
  ]);
  const unitByCode = new Map(liveUnits.filter((u) => u.code).map((u) => [low(u.code!), u]));
  const posByCode = new Map(livePositions.map((p) => [low(p.pcode), p]));
  const posByExt = new Map(livePositions.filter((p) => p.externalRef).map((p) => [low(p.externalRef!), p]));
  const draftUnitByExt = new Map(units.filter((u) => u.externalRef).map((u) => [low(u.externalRef!), u]));
  const draftPosByExt = new Map(positions.filter((p) => p.externalRef).map((p) => [low(p.externalRef!), p]));

  // 1. every row: its kind, key and action
  const rows: FileRow[] = [];
  const seenKey = new Map<string, number>();
  for (const r of sheet.rows) {
    const v = Object.fromEntries(DRAFT_FIELDS.map((f) => [f.key, mapping[f.key] === undefined ? '' : (r.c[mapping[f.key]] ?? '').trim()]));
    const kind = isUnit(v.recordType) ? 'unit' : isPosition(v.recordType) ? 'position' : null;
    const row: FileRow = { n: r.n, kind: kind ?? 'unit', key: v.externalRef, v, remove: isRemove(v.action), bad: false, stable: null, basis: null, target: null,
      parent: null, reportsTo: null, typeId: null, segmentId: null, familyId: null, categoryId: null, headcount: null, order: r.n };
    const fail = (field: string, value: string, reason: string) => { err(r.n, field, value, reason); row.bad = true; };
    if (!kind) fail('Record type', v.recordType, 'Record type must be Unit or Position');
    if (v.action && !row.remove) fail('Action', v.action, 'Action must be empty or Remove');
    if (!v.externalRef) fail('External key', '', 'Required field');
    else if (seenKey.has(low(v.externalRef))) fail('External key', v.externalRef, `Duplicate external key in the file (also row ${seenKey.get(low(v.externalRef))})`);
    else seenKey.set(low(v.externalRef), r.n);
    if (!v.name && !row.remove) fail('Name', '', 'Required field');
    rows.push(row);
  }

  // 2. identity: the stable ID (or a position's live external key), then the draft row with the same key
  const seenStable = new Map<string, number>();
  const stableOf = (row: FileRow, t: UnitVersion | PositionVersion) => (row.kind === 'unit' ? (t as UnitVersion).orgUnitId : (t as PositionVersion).positionId);
  for (const row of rows) {
    if (!row.key) continue;
    const { v } = row;
    const fail = (field: string, value: string, reason: string) => { err(row.n, field, value, reason); row.bad = true; };
    if (v.stableId) {
      const s = v.stableId;
      const live = row.kind === 'unit'
        ? (/^\d+$/.test(s) ? liveUnits.find((u) => u.id === Number(s)) : unitByCode.get(low(s)))
        : (posByCode.get(low(s)) ?? (/^\d+$/.test(s) ? livePositions.find((p) => p.id === Number(s)) : undefined));
      if (!live) fail('Existing ID', s, row.kind === 'unit' ? 'No existing unit of this company has this ID or code' : 'No existing position of this company has this ID or Pcode');
      else { row.stable = live.id; row.basis = 'STABLE_ID'; }
    } else if (row.kind === 'position' && posByExt.has(low(row.key))) {
      row.stable = posByExt.get(low(row.key))!.id; row.basis = 'EXTERNAL_KEY';
    }
    if (row.stable !== null) {
      const sk = `${row.kind}:${row.stable}`;
      if (seenStable.has(sk)) fail('Existing ID', v.stableId, `The same existing record is continued twice in the file (also row ${seenStable.get(sk)}); merging and splitting are not supported yet`);
      else seenStable.set(sk, row.n);
    }
    const byKey = row.kind === 'unit' ? draftUnitByExt.get(low(row.key)) : draftPosByExt.get(low(row.key));
    if (row.kind === 'unit' ? draftPosByExt.has(low(row.key)) : draftUnitByExt.has(low(row.key))) fail('External key', row.key, row.kind === 'unit' ? 'This key is a position in the draft' : 'This key is a unit in the draft');
    const byStable = row.stable === null ? undefined : row.kind === 'unit' ? units.find((u) => u.orgUnitId === row.stable) : positions.find((p) => p.positionId === row.stable);
    if (byKey && byStable && byKey.id !== byStable.id) fail('Existing ID', v.stableId, 'Ambiguous: the external key and the existing ID point to two different draft records');
    else if (byKey && row.stable !== null && stableOf(row, byKey) !== null && stableOf(row, byKey) !== row.stable) fail('Existing ID', v.stableId, 'Ambiguous: this draft record already continues another existing record');
    else if (!byKey && byStable?.externalRef) fail('Existing ID', v.stableId, `The existing record is already continued in the draft under the key "${byStable.externalRef}"`);
    row.target = byKey ?? byStable ?? null;
    if (row.target && row.stable === null && stableOf(row, row.target) !== null && !row.remove) warn(row.n, 'Existing ID', '', 'Empty — the draft record stays the continuation of its existing record');
    if (!row.target && row.stable === null && !row.remove && !row.bad) {
      // a hint, never a match: same-named existing records, told apart by code
      const same = row.kind === 'unit'
        ? liveUnits.filter((u) => low(u.name) === low(v.name)).map((u) => `${u.code ?? u.id} ${u.name}`)
        : livePositions.filter((p) => low(p.title) === low(v.name)).slice(0, 5).map((p) => `${p.pcode} ${p.title}`);
      if (same.length) warn(row.n, 'Name', v.name, `Created as NEW. Existing records with the same name: ${same.join('; ')} — if it continues one of them, give its Existing ID`);
    }
  }

  // 3. links and values, resolved among the file rows first, then the draft
  const fileUnits = new Map(rows.filter((r) => r.kind === 'unit' && r.key && !r.remove).map((r) => [low(r.key), r]));
  const filePositions = new Map(rows.filter((r) => r.kind === 'position' && r.key && !r.remove).map((r) => [low(r.key), r]));
  const keptUnit = new Map(units.filter((u) => u.orgUnitId).map((u) => [u.orgUnitId!, u]));
  const keptPos = new Map(positions.filter((p) => p.positionId).map((p) => [p.positionId!, p]));
  const resolveUnit = (k: string): Ref | undefined => {
    if (!k) return null;
    const f = fileUnits.get(low(k)); if (f) return { file: f };
    const d = draftUnitByExt.get(low(k)); if (d) return { draft: d.id };
    const live = unitByCode.get(low(k)); const kept = live && keptUnit.get(live.id); if (kept) return { draft: kept.id };
    return undefined;
  };
  const resolvePosition = (k: string): Ref | undefined => {
    if (!k) return null;
    const f = filePositions.get(low(k)); if (f) return { file: f };
    const d = draftPosByExt.get(low(k)); if (d) return { draft: d.id };
    const live = posByCode.get(low(k)); const kept = live && keptPos.get(live.id); if (kept) return { draft: kept.id };
    return undefined;
  };
  const ref = (kind: 'unitType' | 'family' | 'category', text: string, list: RefRow[], current: number | null, field: string, row: FileRow) => {
    const m = matchRefText(kind, text, list, current);
    if (!m.ok) { err(row.n, field, text, m.reason); row.bad = true; return null; }
    return m.row?.id ?? null;
  };
  for (const row of rows) {
    if (row.remove || !row.key) continue;
    const { v } = row;
    const t = row.target as (UnitVersion & PositionVersion) | null;
    const fail = (field: string, value: string, reason: string) => { err(row.n, field, value, reason); row.bad = true; };
    const parent = resolveUnit(v.parentKey);
    if (parent === undefined) fail('Parent unit (external key)', v.parentKey, 'Parent unit not found in the file or in the draft');
    else row.parent = parent;
    if (row.kind === 'position' && parent === null) fail('Parent unit (external key)', '', 'A position needs the unit it belongs to');
    if (row.kind === 'position') {
      const r = resolvePosition(v.reportsToKey);
      if (r === undefined) fail('Reports to (external key)', v.reportsToKey, 'The position it reports to was not found in the file or in the draft');
      else if (r && 'file' in r && r.file === row) fail('Reports to (external key)', v.reportsToKey, 'A position does not report to itself');
      else row.reportsTo = r;
      if (v.jobFamily) row.familyId = ref('family', v.jobFamily, families, t?.jobFamilyId ?? null, 'Job family', row);
      if (v.jobCategory) row.categoryId = ref('category', v.jobCategory, categories, t?.jobCategoryId ?? null, 'Position category', row);
      if (v.headcount) { if (!/^\d+$/.test(v.headcount)) fail('Headcount', v.headcount, 'Must be a whole number, 0 or more'); else row.headcount = Number(v.headcount); }
    } else {
      if (v.reportsToKey) warn(row.n, 'Reports to (external key)', v.reportsToKey, 'Ignored for a unit — the structure parent is the Parent unit column');
      if (!v.unitType && !t && row.stable === null) fail('Organisational unit type', '', 'Required for a new unit');
      if (v.unitType) row.typeId = ref('unitType', v.unitType, types, t?.unitTypeId ?? null, 'Organisational unit type', row);
      if (v.codingLevel) {
        const hits = segments.filter((s) => [s.code, s.nameAz, s.nameEn].some((x) => x && low(x) === low(v.codingLevel)));
        if (hits.length !== 1) fail('Coding level', v.codingLevel, hits.length ? 'More than one coding level matches — use its code' : 'Coding level not found in the company scheme (not created here)');
        else row.segmentId = hits[0].id;
      }
    }
    if (v.sourceRow) { if (!/^\d+$/.test(v.sourceRow)) fail('Source row number', v.sourceRow, 'Must be a whole number'); else row.order = Number(v.sourceRow); }
  }

  // 4. removals: only a draft record, and nothing kept may still point at it
  const removedUnits = new Set<number>(), removedPositions = new Set<number>();
  for (const row of rows.filter((r) => r.remove && !r.bad)) {
    if (!row.target) { warn(row.n, 'Action', row.v.action, 'Nothing to remove: the record is not in the draft'); continue; }
    (row.kind === 'unit' ? removedUnits : removedPositions).add(row.target.id);
  }
  const nodeOf = (r: Ref) => (r === null ? null : 'file' in r ? (r.file.target ? `d${r.file.target.id}` : `f${r.file.n}`) : `d${r.draft}`);
  const upserts = rows.filter((r) => !r.remove && r.key);
  for (const row of rows.filter((r) => r.remove && r.target && !r.bad)) {
    const id = `d${row.target!.id}`;
    const changed = new Set(upserts.filter((r) => r.target).map((r) => `${r.kind}:${r.target!.id}`));
    const users = row.kind === 'unit'
      ? [...units.filter((u) => `d${u.parentRowId}` === id && !removedUnits.has(u.id) && !changed.has(`unit:${u.id}`)).map((u) => u.name),
        ...positions.filter((p) => `d${p.unitRowId}` === id && !removedPositions.has(p.id) && !changed.has(`position:${p.id}`)).map((p) => p.title),
        ...upserts.filter((r) => nodeOf(r.parent) === id).map((r) => r.v.name)]
      : [...positions.filter((p) => `d${p.reportsToRowId}` === id && !removedPositions.has(p.id) && !changed.has(`position:${p.id}`)).map((p) => p.title),
        ...upserts.filter((r) => nodeOf(r.reportsTo) === id).map((r) => r.v.name)];
    if (users.length) { err(row.n, 'Action', row.v.action, `Cannot be removed: still used by ${[...new Set(users)].slice(0, 5).join(', ')}`); row.bad = true; }
  }

  // 5. the resulting tree: a circle, a missing or removed parent, or a fourth level is refused
  const parentOf = new Map<string, string | null>();
  for (const u of units) if (!removedUnits.has(u.id)) parentOf.set(`d${u.id}`, u.parentRowId === null ? null : `d${u.parentRowId}`);
  const unitNode = new Map<string, FileRow>();
  for (const row of upserts) if (row.kind === 'unit' && !row.bad) { const id = nodeOf({ file: row })!; parentOf.set(id, nodeOf(row.parent)); unitNode.set(id, row); }
  for (const row of upserts) if (row.kind === 'unit' && row.bad && row.target) parentOf.delete(`d${row.target.id}`);
  const depth = new Map<string, number>(), circle = new Set<string>();
  const depthOf = (id: string, stack: string[]): number => {
    if (depth.has(id)) return depth.get(id)!;
    const at = stack.indexOf(id);
    if (at >= 0) { stack.slice(at).forEach((x) => circle.add(x)); return 0; }
    const p = parentOf.get(id);
    const d = p == null || !parentOf.has(p) ? 1 : depthOf(p, [...stack, id]) + 1;
    depth.set(id, d);
    return d;
  };
  for (const id of parentOf.keys()) depthOf(id, []);
  for (const [id, row] of unitNode) {
    const p = parentOf.get(id);
    if (circle.has(id)) { err(row.n, 'Parent unit (external key)', row.v.parentKey, 'The parents make a circle'); row.bad = true; }
    else if (p != null && !parentOf.has(p)) { err(row.n, 'Parent unit (external key)', row.v.parentKey, 'The parent unit is removed or has an error'); row.bad = true; }
    else if (depth.get(id)! > MAX_LEVEL) { err(row.n, 'Parent unit (external key)', row.v.parentKey, DEPTH_ERROR); row.bad = true; }
  }
  for (const [id] of parentOf) if (!unitNode.has(id) && depth.get(id)! > MAX_LEVEL) err(0, 'Parent unit (external key)', id, `${DEPTH_ERROR} A unit kept in the draft would move below level ${MAX_LEVEL}.`);
  for (const row of upserts.filter((r) => r.kind === 'position' && !r.bad)) {
    const p = nodeOf(row.parent);
    if (p !== null && !parentOf.has(p)) { err(row.n, 'Parent unit (external key)', row.v.parentKey, 'The unit is removed or has an error'); row.bad = true; }
    const r = row.reportsTo && 'file' in row.reportsTo ? row.reportsTo.file : null;
    if (r?.bad || (row.reportsTo && 'draft' in row.reportsTo && removedPositions.has(row.reportsTo.draft))) { err(row.n, 'Reports to (external key)', row.v.reportsToKey, 'The position it reports to is removed or has an error'); row.bad = true; }
  }
  // a circle in the reporting line (file + draft)
  const up = new Map<string, string | null>();
  for (const p of positions) if (!removedPositions.has(p.id)) up.set(`d${p.id}`, p.reportsToRowId === null ? null : `d${p.reportsToRowId}`);
  for (const row of upserts) if (row.kind === 'position' && !row.bad) up.set(nodeOf({ file: row })!, nodeOf(row.reportsTo));
  for (const row of upserts.filter((r) => r.kind === 'position' && !r.bad)) {
    const start = nodeOf({ file: row })!;
    for (let cur = up.get(start) ?? null, n = 0; cur !== null && n < 10000; cur = up.get(cur) ?? null, n++) {
      if (cur === start) { err(row.n, 'Reports to (external key)', row.v.reportsToKey, 'The reporting line makes a circle'); row.bad = true; break; }
    }
  }
  return { rows, issues, units, positions, liveUnits, livePositions, types, families, categories, nodeOf, warn };
}

/** What the import would do, row by row, and the draft rows the file does not mention (left as they are). */
export async function planDraftImport(companyId: number, versionId: number, sheet: Sheet, mapping: Record<string, number>, tx: Tx | typeof db = db): Promise<DraftPlan> {
  const a = await analyse(companyId, versionId, sheet, mapping, tx);
  return toPlan(a);
}

function toPlan(a: Awaited<ReturnType<typeof analyse>>): DraftPlan {
  const { rows, units, positions, liveUnits, livePositions, nodeOf } = a;
  const label = (kind: 'unit' | 'position', id: number | null) => (id === null ? null : kind === 'unit' ? (liveUnits.find((u) => u.id === id)?.code ?? `#${id}`) : (livePositions.find((p) => p.id === id)?.pcode ?? `#${id}`));
  const items: DraftPlanItem[] = rows.map((row) => {
    const t = row.target as (UnitVersion & PositionVersion) | null;
    const continued = row.stable ?? (t ? (row.kind === 'unit' ? t.orgUnitId : t.positionId) : null);
    const base = { row: row.n, key: row.key, kind: row.kind, name: row.v.name || (t ? (row.kind === 'unit' ? t.name : t.title) : ''), continues: label(row.kind, continued), targetRowId: t?.id ?? null, changes: [] as string[] };
    if (row.bad || !row.key) return { ...base, action: 'error' as const };
    if (row.remove) return { ...base, action: t ? ('remove' as const) : ('unchanged' as const) };
    if (!t) return { ...base, action: 'create' as const };
    const changes: string[] = [];
    const was = row.kind === 'unit' ? (t.parentRowId === null ? null : `d${t.parentRowId}`) : `d${t.unitRowId}`;
    if (nodeOf(row.parent) !== was) changes.push(row.kind === 'unit' ? 'parent' : 'unit');
    if ((row.kind === 'unit' ? t.name : t.title) !== row.v.name) changes.push('name');
    if (row.v.nameEn && (row.kind === 'unit' ? t.nameEn : t.titleEn) !== row.v.nameEn) changes.push('name (EN)');
    if (t.externalRef !== row.key) changes.push('external key');
    if (row.stable !== null && (row.kind === 'unit' ? t.orgUnitId : t.positionId) !== row.stable) changes.push('continues');
    if (row.kind === 'unit') {
      if (row.typeId !== null && t.unitTypeId !== row.typeId) changes.push('type');
      if (row.v.codingLevel && t.segmentId !== row.segmentId) changes.push('coding level');
    } else {
      const now = nodeOf(row.reportsTo), before = t.reportsToRowId === null ? null : `d${t.reportsToRowId}`;
      if (now !== before) changes.push('reports to');
      if (row.headcount !== null && t.headcount !== row.headcount) changes.push('headcount');
      if (row.familyId !== null && t.jobFamilyId !== row.familyId) changes.push('job family');
      if (row.categoryId !== null && t.jobCategoryId !== row.categoryId) changes.push('category');
      if (t.rowNo !== row.order) changes.push('order');
    }
    return { ...base, action: changes.length ? ('update' as const) : ('unchanged' as const), changes };
  });
  const inFile = new Set(rows.filter((r) => r.target).map((r) => `${r.kind}:${r.target!.id}`));
  const untouched = [
    ...units.filter((u) => !inFile.has(`unit:${u.id}`)).map((u) => ({ kind: 'unit' as const, id: u.id, name: u.name })),
    ...positions.filter((p) => !inFile.has(`position:${p.id}`)).map((p) => ({ kind: 'position' as const, id: p.id, name: p.title })),
  ];
  const counts = { create: 0, update: 0, unchanged: 0, remove: 0, error: 0 };
  for (const i of items) counts[i.action]++;
  return { items, issues: a.issues.sort((x, y) => x.row - y.row), untouched, counts };
}

/**
 * Applies a checked file to the draft, all or nothing. The draft must not have changed since the preview
 * (its revision is compared); the file is analysed again inside the transaction and must have no error.
 */
export async function commitDraftImport(companyId: number, versionId: number, runId: number, revision: string, user: AuditUser) {
  return db.$transaction(async (tx) => {
    const v = await lockDraft(tx, companyId, versionId);
    if (draftRevision(v) !== revision) throw new CoreError('The draft changed after the preview. Check the preview again before importing.');
    const run = await tx.importRun.findFirst({ where: { id: runId, companyId, type: DRAFT_IMPORT_TYPE, status: 'PREVIEW' } });
    if (!run?.staged || JSON.parse(run.result ?? '{}').structureVersionId !== versionId) throw new CoreError('Import not found.');
    const sheet: Sheet = { headers: JSON.parse(run.headers), rows: JSON.parse(run.staged) };
    const a = await analyse(companyId, versionId, sheet, JSON.parse(run.mapping), tx);
    const plan = toPlan(a);
    if (plan.counts.error || plan.issues.some((i) => i.level === 'error')) throw new CoreError('The file has errors. Correct them and upload it again.');
    const { rows, types, families, categories } = a;
    const famGroup = new Map((await tx.jobFamily.findMany({ where: { companyId } })).map((f) => [f.id, f.groupName]));
    const rowId = new Map<FileRow, number>();
    const idOf = (r: Ref): number | null => (r === null ? null : 'file' in r ? rowId.get(r.file)! : r.draft);
    const key = () => `I${runId}-${Math.random().toString(36).slice(2, 10)}`;
    const upserts = rows.filter((r) => !r.remove);

    // units: rows first (no parent yet), then every unit gets its parent; a coding level code holds only for
    // the same parent and level (it is given in a later step otherwise)
    const prev = new Map<FileRow, { parentRowId: number | null; segmentId: number | null; segmentCode: string | null } | null>();
    for (const r of upserts.filter((x) => x.kind === 'unit')) {
      const type = r.typeId !== null ? types.find((t) => t.id === r.typeId)! : null;
      if (r.target) {
        const t = r.target as UnitVersion;
        prev.set(r, { parentRowId: t.parentRowId, segmentId: t.segmentId, segmentCode: t.segmentCode });
        const live = r.stable !== null && t.orgUnitId === null ? await tx.orgUnit.findUniqueOrThrow({ where: { id: r.stable } }) : null;
        await tx.unitVersion.update({ where: { id: t.id }, data: {
          name: r.v.name, nameAz: r.v.name, ...(r.v.nameEn ? { nameEn: r.v.nameEn } : {}), externalRef: r.key,
          ...(type ? { unitTypeId: type.id, type: refKey('unitType', type) } : {}), ...(r.v.codingLevel ? { segmentId: r.segmentId } : {}),
          ...(live ? { orgUnitId: live.id, matchBasis: r.basis ?? 'STABLE_ID', code: live.code } : {}),
        } });
        rowId.set(r, t.id);
      } else {
        const live = r.stable !== null ? await tx.orgUnit.findUniqueOrThrow({ where: { id: r.stable } }) : null;
        const t = type ?? (live?.unitTypeId ? types.find((x) => x.id === live.unitTypeId) ?? null : null);
        prev.set(r, live ? { parentRowId: -1, segmentId: live.segmentId, segmentCode: live.segmentCode } : null);
        const created = await tx.unitVersion.create({ data: {
          companyId, versionId, draftKey: key(), externalRef: r.key, name: r.v.name, nameAz: r.v.name, nameEn: r.v.nameEn || live?.nameEn || null,
          unitTypeId: t?.id ?? null, type: t ? refKey('unitType', t) : live!.type, level: 1, segmentId: r.v.codingLevel ? r.segmentId : live?.segmentId ?? null,
          code: live?.code ?? null, orgUnitId: live?.id ?? null, matchBasis: live ? (r.basis ?? 'STABLE_ID') : 'NEW',
        } });
        rowId.set(r, created.id);
      }
    }
    const liveParentRow = async (orgUnitId: number) => {
      const live = await tx.orgUnit.findUniqueOrThrow({ where: { id: orgUnitId } });
      return live.parentId === null ? null : (await tx.unitVersion.findFirst({ where: { versionId, orgUnitId: live.parentId } }))?.id ?? -2;
    };
    for (const r of upserts.filter((x) => x.kind === 'unit')) {
      const id = rowId.get(r)!;
      const row = await tx.unitVersion.findUniqueOrThrow({ where: { id } });
      const parent = idOf(r.parent);
      const p = prev.get(r);
      // the place a code belongs to: the draft row's earlier parent, or (a live unit just added) its live parent
      const samePlace = p ? (p.parentRowId === -1 ? (await liveParentRow(row.orgUnitId!)) === parent : p.parentRowId === parent) : false;
      const segmentCode = p && samePlace && p.segmentId === row.segmentId ? p.segmentCode : null;
      if (row.parentRowId !== parent || row.segmentCode !== segmentCode) await tx.unitVersion.update({ where: { id }, data: { parentRowId: parent, segmentCode } });
    }
    // positions in the order of the source rows
    for (const r of upserts.filter((x) => x.kind === 'position').sort((x, y) => x.order - y.order || x.n - y.n)) {
      const fam = r.familyId !== null ? families.find((f) => f.id === r.familyId)! : null;
      const cat = r.categoryId !== null ? categories.find((c) => c.id === r.categoryId)! : null;
      const data = {
        title: r.v.name, ...(r.v.nameEn ? { titleEn: r.v.nameEn } : {}), externalRef: r.key, unitRowId: idOf(r.parent), rowNo: r.order,
        ...(r.headcount !== null ? { headcount: r.headcount } : {}),
        ...(fam ? { jobFamilyId: fam.id, jobFamily: refKey('family', fam), jobFamilyGroup: famGroup.get(fam.id) ?? '' } : {}),
        ...(cat ? { jobCategoryId: cat.id, positionCategory: refKey('category', cat) } : {}),
      };
      const continuing = async (live: Position) => ({ positionId: live.id, matchBasis: r.basis ?? 'STABLE_ID', ...(await liveCode(tx, live)) });
      if (r.target) {
        const t = r.target as PositionVersion;
        const live = r.stable !== null && t.positionId === null ? await tx.position.findUniqueOrThrow({ where: { id: r.stable } }) : null;
        if (live && t.ledgerId) await retireDraftCode(tx, t.ledgerId, 'REISSUED');
        await tx.positionVersion.update({ where: { id: t.id }, data: { ...data, ...(live ? await continuing(live) : {}) } });
        rowId.set(r, t.id);
      } else {
        const live = r.stable !== null ? await tx.position.findUniqueOrThrow({ where: { id: r.stable } }) : null;
        const copied = live ? {
          titleEn: live.titleEn, titleDetail: live.titleDetail, categoryL1: live.categoryL1, categoryL2: live.categoryL2, jobFamilyId: live.jobFamilyId, jobFamily: live.jobFamily,
          jobFamilyGroup: live.jobFamilyGroup, jobCategoryId: live.jobCategoryId, positionCategory: live.positionCategory, headcount: live.headcount, approvedHeadcount: live.approvedHeadcount,
          currentBudget: live.currentBudget, marketMin: live.marketMin, marketMax: live.marketMax, ...(await continuing(live)),
        } : { codeState: 'PREVIEW', matchBasis: 'NEW' };
        const created = await tx.positionVersion.create({ data: { companyId, versionId, draftKey: key(), ...copied, ...data } });
        rowId.set(r, created.id);
      }
    }
    for (const r of upserts.filter((x) => x.kind === 'position')) {
      const t = r.target as PositionVersion | null;
      const reportsTo = idOf(r.reportsTo);
      if ((t?.reportsToRowId ?? null) !== reportsTo || !t) await tx.positionVersion.update({ where: { id: rowId.get(r)! }, data: { reportsToRowId: reportsTo } });
    }
    // removals: positions first, then units from the deepest (each records ABOLISH for a continued record)
    for (const r of rows.filter((x) => x.remove && x.target && x.kind === 'position')) await removeRow(companyId, versionId, 'position', r.target!.id, user, tx);
    const unitRemovals = rows.filter((x) => x.remove && x.target && x.kind === 'unit');
    for (let pass = 0; unitRemovals.length && pass <= MAX_LEVEL; pass++) {
      for (const r of [...unitRemovals]) {
        if (await tx.unitVersion.count({ where: { parentRowId: r.target!.id } })) continue;
        await removeRow(companyId, versionId, 'unit', r.target!.id, user, tx);
        unitRemovals.splice(unitRemovals.indexOf(r), 1);
      }
    }
    // a continued record is no longer "not continued"; levels and grading chains follow the new tree
    for (const r of upserts.filter((x) => x.stable !== null)) await tx.structureLineage.deleteMany({ where: { versionId, kind: 'ABOLISH', ...(r.kind === 'unit' ? { fromUnitId: r.stable! } : { fromPositionId: r.stable! }) } });
    await normaliseDraft(tx, versionId);
    await tx.structureVersion.update({ where: { id: versionId }, data: { updatedAt: new Date() } });
    const counts = plan.counts;
    await tx.importRun.update({ where: { id: run.id }, data: { status: 'COMPLETED', staged: null, finishedAt: new Date(), rowsCreated: counts.create, rowsUpdated: counts.update + counts.remove, rowsSkipped: counts.unchanged, rowsFailed: 0, result: JSON.stringify({ structureVersionId: versionId, counts }) } });
    await audit(user, { action: 'DRAFT_IMPORT', entity: 'Structure draft', entityId: String(versionId), entityLabel: run.fileName, moduleCode: 'core', companyId, newValueJson: { run: run.id, ...counts } }, tx);
    return counts;
  }, { timeout: 120000 });
}

/** The template: the columns, an example on its own sheet (never imported by mistake) and notes. */
export async function draftTemplate(t: (k: string) => string) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Import');
  ws.addRow(DRAFT_FIELDS.map((f) => t(f.label))).font = { bold: true };
  DRAFT_FIELDS.forEach((f, i) => { if (f.required) ws.getRow(1).getCell(i + 1).font = { bold: true, color: { argb: 'FFB91C1C' } }; });
  // every column is text: codes and keys keep their leading zeros
  ws.columns = DRAFT_FIELDS.map(() => ({ width: 24, style: { numFmt: '@' } }));
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  const ex = wb.addWorksheet(t('Example'));
  ex.addRow(DRAFT_FIELDS.map((f) => t(f.label))).font = { bold: true };
  const sample: Record<string, string>[] = [
    { recordType: t('Position'), externalRef: 'P-10', name: 'Mühasib', parentKey: 'U-2', reportsToKey: 'P-1', headcount: '2', sourceRow: '2' },
    { recordType: t('Unit'), externalRef: 'U-1', name: 'Maliyyə departamenti', unitType: 'Departament' },
    { recordType: t('Unit'), externalRef: 'U-2', name: 'Mühasibatlıq şöbəsi', parentKey: 'U-1', unitType: 'Şöbə' },
    { recordType: t('Position'), externalRef: 'P-1', name: 'Maliyyə direktoru', parentKey: 'U-1', headcount: '1', sourceRow: '1' },
  ];
  for (const s of sample) ex.addRow(DRAFT_FIELDS.map((f) => s[f.key] ?? ''));
  ex.columns = DRAFT_FIELDS.map(() => ({ width: 22, style: { numFmt: '@' } }));
  const info = wb.addWorksheet(t('Notes'));
  info.columns = [{ width: 34 }, { width: 12 }, { width: 110 }];
  info.addRow([t('Column'), t('Required'), t('Notes')]).font = { bold: true };
  for (const f of DRAFT_FIELDS) info.addRow([t(f.label), f.required ? t('Yes') : '', t(DRAFT_NOTES[f.key] ?? '')]);
  return wb;
}

/** Column titles in English or Azerbaijani (and the aliases) map themselves. */
export const draftAutoMap = (headers: string[]) => autoMap(headers, DRAFT_FIELDS.map((f) => ({ ...f, aliases: [...(f.aliases ?? []), az[f.label] ?? ''].filter(Boolean) })));
