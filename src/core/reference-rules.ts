// Choosing a job family, job category or organisational unit type (roadmap B4.1,
// docs/09-lookups-structure-position-codes-plan.md). ONE rule for the business forms (by id) and the
// position and unit imports (by text): only EXISTING entries of the company are used — a form or an
// import never creates one; new entries are added on the Lookups page (src/app/(app)/admin/lookups).
//
// An inactive entry is not offered for a new choice; a record that already has it keeps it.
// A text in an import is matched on the code, the Azerbaijani and the English name (trimmed, case-
// insensitive); a text that fits more than one entry is refused, never resolved to the first one.
// The value written into the scored text column is the entry's fixed key (job family/category:
// gradingKey (B4.2), unit type: code) — never a display name, so renaming an entry changes nothing.

import { db, type Tx } from '@/server/db';

export type RefKind = 'family' | 'category' | 'unitType';
/** gradingKey: the fixed key the grading matches (for a unit type: its code). */
export interface RefRow { id: number; companyId: number; code: string; gradingKey: string; nameAz: string; nameEn: string | null; active: boolean; deletedAt?: Date | null; descriptionAz?: string | null; descriptionEn?: string | null }
export type RefProblem = 'NOT_FOUND' | 'OTHER_COMPANY' | 'INACTIVE' | 'AMBIGUOUS';
export type RefResult = { ok: true; row: RefRow | null } | { ok: false; problem: RefProblem; reason: string };

/** English reasons (translated for display). */
export const REF_REASONS: Record<RefKind, Record<RefProblem, string>> = {
  family: {
    NOT_FOUND: 'Job family not found — add it on the Lookups page first',
    OTHER_COMPANY: 'The job family belongs to another company',
    INACTIVE: 'The job family is inactive — choose an active one',
    AMBIGUOUS: 'The job family text matches more than one entry — use its code',
  },
  category: {
    NOT_FOUND: 'Job category not found — add it on the Lookups page first',
    OTHER_COMPANY: 'The job category belongs to another company',
    INACTIVE: 'The job category is inactive — choose an active one',
    AMBIGUOUS: 'The job category text matches more than one entry — use its code',
  },
  unitType: {
    NOT_FOUND: 'Organisational unit type not found — add it on the Lookups page first',
    OTHER_COMPANY: 'The organisational unit type belongs to another company',
    INACTIVE: 'The organisational unit type is inactive — choose an active one',
    AMBIGUOUS: 'The organisational unit type text matches more than one entry — use its code',
  },
};

const fail = (kind: RefKind, problem: RefProblem): RefResult => ({ ok: false, problem, reason: REF_REASONS[kind][problem] });
// case-insensitive in Azerbaijani (İ→i, I→ı) and in English (I→i): names of both languages are matched
const folds = (s: string) => { const t = s.trim(); return t ? [t.toLocaleLowerCase('az'), t.toLowerCase()] : []; };
const same = (a: string, b: string) => { const fb = folds(b); return folds(a).some((x) => fb.includes(x)); };

/** The key written into the text column the grading reads. */
export const refKey = (kind: RefKind, row: RefRow) => (kind === 'unitType' ? row.code : row.gradingKey);

/**
 * A choice by id (forms). `found` is the row with that id from any company (or undefined);
 * currentId is what the record has now (kept even when inactive). null id = no value.
 */
export function checkRefChoice(kind: RefKind, id: number | null, found: RefRow | undefined, companyId: number, currentId: number | null): RefResult {
  if (id === null) return { ok: true, row: null };
  if (!found || found.deletedAt) return fail(kind, 'NOT_FOUND');
  if (found.companyId !== companyId) return fail(kind, 'OTHER_COMPANY');
  if (!found.active && found.id !== currentId) return fail(kind, 'INACTIVE');
  return { ok: true, row: found };
}

/** A choice by text (imports), among the company's entries: code, grading key, AZ or EN name. Empty text = no value. */
export function matchRefText(kind: RefKind, text: string, rows: RefRow[], currentId: number | null): RefResult {
  if (!text.trim()) return { ok: true, row: null };
  const hits = rows.filter((r) => !r.deletedAt && [r.code, r.gradingKey, r.nameAz, r.nameEn ?? ''].some((x) => x && same(x, text)));
  const distinct = [...new Map(hits.map((r) => [r.id, r])).values()];
  if (!distinct.length) return fail(kind, 'NOT_FOUND');
  if (distinct.length > 1) return fail(kind, 'AMBIGUOUS');
  if (!distinct[0].active && distinct[0].id !== currentId) return fail(kind, 'INACTIVE');
  return { ok: true, row: distinct[0] };
}

type Client = Tx | typeof db;
const sel = { id: true, companyId: true, code: true, nameAz: true, nameEn: true, active: true, descriptionAz: true, descriptionEn: true } as const;

/** The company's entries of a kind (for imports and for the choice lists). */
export async function loadRefs(tx: Client, kind: RefKind, companyId: number): Promise<RefRow[]> {
  if (kind === 'family') return tx.jobFamily.findMany({ where: { companyId, deletedAt: null }, select: { ...sel, gradingKey: true, deletedAt: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
  if (kind === 'category') return tx.jobCategory.findMany({ where: { companyId, deletedAt: null }, select: { ...sel, gradingKey: true, deletedAt: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] });
  return (await tx.organisationalUnitType.findMany({ where: { companyId }, select: sel, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] })).map((r) => ({ ...r, gradingKey: r.code }));
}

/** One entry by id, of any company (so a foreign id is told apart from an unknown one). */
export async function loadRef(tx: Client, kind: RefKind, id: number | null): Promise<RefRow | undefined> {
  if (id === null) return undefined;
  if (kind === 'family') return (await tx.jobFamily.findUnique({ where: { id }, select: { ...sel, gradingKey: true, deletedAt: true } })) ?? undefined;
  if (kind === 'category') return (await tx.jobCategory.findUnique({ where: { id }, select: { ...sel, gradingKey: true, deletedAt: true } })) ?? undefined;
  const t = await tx.organisationalUnitType.findUnique({ where: { id }, select: sel });
  return t ? { ...t, gradingKey: t.code } : undefined;
}

/** Posted by a form for a record whose text has no entry yet (legacy data): keep that text unchanged. */
export const KEEP_UNLINKED = '__keep';

/** Parses a posted id: '' = none; anything but digits is refused as "not found". */
export function parseRefId(kind: RefKind, raw: string): number | null | RefResult {
  if (raw === '') return null;
  if (!/^\d+$/.test(raw)) return fail(kind, 'NOT_FOUND');
  return Number(raw);
}
