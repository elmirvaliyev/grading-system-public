// Structure coding (roadmap B4.4 foundation, docs/09-lookups-structure-position-codes-plan.md §2.4–§2.6, §6.0).
// READ-ONLY helpers: the prefix KK DD SS BB AA of a unit and the check that two units never share one.
// Nothing here writes, and no PCODE is produced (CodeScheme.enabled stays false until the map is approved).
//
// The coding level of a unit (CodeSegment) is neither its depth (OrgUnit.level) nor its grading type
// (OrgUnit.type / unitType): a "Rəhbərlik" division may be coded on the Şöbə level (decision 6). Levels
// may be skipped; a missing level is 00 in the prefix, and 00 is never a unit's own code.

/** The scheme approved for this customer (decisions of 2026-10-27). A template only: not written anywhere. */
export const APPROVED_LEVELS = [
  { position: 1, code: 'KK', nameAz: 'Kurasiya rəhbərliyi', nameEn: 'Curation' },
  { position: 2, code: 'DD', nameAz: 'Departament', nameEn: 'Department' },
  { position: 3, code: 'SS', nameAz: 'Şöbə', nameEn: 'Division' },
  { position: 4, code: 'BB', nameAz: 'Bölmə', nameEn: 'Section' },
  { position: 5, code: 'AA', nameAz: 'Sahə', nameEn: 'Site' },
] as const;
export const SEQUENCE_WIDTH = 3;

export interface CodedUnit { id: number; parentId: number | null; segmentPosition: number | null; segmentCode: string | null }
export type PrefixResult =
  | { ok: true; prefix: string }
  | { ok: false; problem: 'NOT_MAPPED' | 'ANCESTOR_NOT_MAPPED' | 'LEVEL_ORDER'; unitId: number };

/**
 * The prefix of a unit: per coding level the code of the unit on that level in its path, 00 where the
 * path has no unit on it. Needs the unit and every unit above it to be mapped (see prefixCollisions).
 */
export function prefixOf(unitId: number, units: Map<number, CodedUnit>, levels = APPROVED_LEVELS.length): PrefixResult {
  const parts = Array.from({ length: levels }, () => '00');
  let last = Infinity;
  for (let u = units.get(unitId), guard = 0; u && guard < 50; u = u.parentId !== null ? units.get(u.parentId) : undefined, guard++) {
    if (u.segmentPosition === null || !u.segmentCode) return { ok: false, problem: u.id === unitId ? 'NOT_MAPPED' : 'ANCESTOR_NOT_MAPPED', unitId: u.id };
    if (u.segmentPosition >= last) return { ok: false, problem: 'LEVEL_ORDER', unitId: u.id };
    last = u.segmentPosition;
    parts[u.segmentPosition - 1] = u.segmentCode;
  }
  return { ok: true, prefix: parts.join('') };
}

/**
 * Units whose prefix would not be unique: (a) two fully mapped units with the same prefix — impossible
 * while codes are unique per parent and level and all ancestors are mapped; (b) coded units with a
 * not-mapped unit above them, where the per-parent rule is not enough (docs/09 §6.0.1).
 */
export function prefixCollisions(units: CodedUnit[]): { duplicates: { prefix: string; unitIds: number[] }[]; unmappedAbove: number[] } {
  const byId = new Map(units.map((u) => [u.id, u]));
  const seen = new Map<string, number[]>();
  const unmappedAbove: number[] = [];
  for (const u of units) {
    if (u.segmentPosition === null || !u.segmentCode) continue;
    const r = prefixOf(u.id, byId);
    if (!r.ok) { if (r.problem === 'ANCESTOR_NOT_MAPPED') unmappedAbove.push(u.id); continue; }
    seen.set(r.prefix, [...(seen.get(r.prefix) ?? []), u.id]);
  }
  return { duplicates: [...seen.entries()].filter(([, ids]) => ids.length > 1).map(([prefix, unitIds]) => ({ prefix, unitIds })), unmappedAbove };
}

/** "0102020000002" → "01 | 02 | 02 | 00 | 00 | 002" (display only). */
export const formatPcode = (pcode: string) => [0, 2, 4, 6, 8].map((i) => pcode.slice(i, i + 2)).concat(pcode.slice(10)).join(' | ');
