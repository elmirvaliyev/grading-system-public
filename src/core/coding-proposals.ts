// Suggestions for the structure coding map (roadmap B4.4) — shared by the read-only preview
// (scripts/structure-map-preview.ts) and the administrator's draft screen. A suggestion is never applied
// by itself: the administrator accepts it per unit into a draft. It comes from facts in the data (grading
// type, depth, the parent's type) and the decisions of 2026-10-27, never from a name alone; every
// suggestion carries its basis and how sure it is, and order conflicts between suggestions are marked.

import { APPROVED_LEVELS } from './coding';

export type Confidence = 'high' | 'medium' | 'low' | 'none';
export interface Proposal { level: string | null; basis: string; confidence: Confidence }
export interface ProposalUnit { id: number; code: string | null; name: string; type: string; level: number; parentId: number | null }

const position = (code: string | null) => APPROVED_LEVELS.find((l) => l.code === code)?.position ?? null;

/** pending: units whose positions wait for a decision (e.g. OU0022/OU0023) — no suggestion for them. */
export function proposeLevels(units: ProposalUnit[], pending: Set<number>): Map<number, Proposal> {
  const byId = new Map(units.map((u) => [u.id, u]));
  const out = new Map<number, Proposal>();
  for (const u of units) {
    const parentType = u.parentId !== null ? byId.get(u.parentId)?.type ?? null : null;
    let p: Proposal;
    if (pending.has(u.id)) p = { level: null, basis: 'positions of this unit have a structure chain that differs from the tree (pending decision)', confidence: 'none' };
    else if (u.type === 'Departament') p = u.level === 1 ? { level: 'DD', basis: 'grading type Departament, a top unit (no curation known → KK = 00)', confidence: 'high' } : { level: 'DD', basis: `grading type Departament below "${parentType}"`, confidence: 'medium' };
    else if (u.type === 'Şöbə') p = parentType === 'Departament' ? { level: 'SS', basis: 'grading type Şöbə below a Departament', confidence: 'high' }
      : u.level === 1 ? { level: 'SS', basis: 'grading type Şöbə, but a top unit (no Departament above → DD = 00)', confidence: 'medium' }
        : { level: 'SS', basis: `grading type Şöbə below "${parentType}"`, confidence: 'medium' };
    else if (u.type === 'Bölmə') p = parentType === 'Şöbə' ? { level: 'BB', basis: 'grading type Bölmə below a Şöbə', confidence: 'high' } : { level: 'BB', basis: `grading type Bölmə below "${parentType}" (SS = 00, a skipped level)`, confidence: 'medium' };
    else if (u.type === 'Rəhbərlik') p = u.name.trim().toLocaleLowerCase('az').endsWith('şöbəsi')
      ? { level: 'SS', basis: 'grading type Rəhbərlik; decision 6 allows such divisions on the Şöbə level; the name ends in "şöbəsi" (a hint, not a fact)', confidence: 'medium' }
      : { level: null, basis: 'grading type Rəhbərlik without a division name: management office, curation or not coded?', confidence: 'none' };
    else p = { level: null, basis: `grading type "${u.type}" has no rule`, confidence: 'none' };
    out.set(u.id, p);
  }
  // a suggestion must itself respect the coding order
  for (const u of units) {
    const parent = u.parentId !== null ? byId.get(u.parentId) : undefined;
    if (!parent) continue;
    const pp = out.get(parent.id)!, cp = out.get(u.id)!;
    const a = position(pp.level), b = position(cp.level);
    if (a !== null && b !== null && a >= b) {
      const note = ` — CONFLICT: ${parent.code} and its sub-unit ${u.code} would both be on ${pp.level}`;
      out.set(parent.id, { ...pp, confidence: 'low', basis: pp.basis + note });
      out.set(u.id, { ...cp, confidence: 'low', basis: cp.basis + note });
    }
  }
  return out;
}

/**
 * Ambiguous structures to explain before a decision: a unit of grading type Rəhbərlik whose only
 * sub-unit has the same name (one division recorded twice by the original 3-column workbook), and a
 * Rəhbərlik unit without a division name.
 */
export function ambiguousStructures(units: ProposalUnit[]): { kind: 'SAME_NAME_PAIR' | 'MANAGEMENT'; unitIds: number[] }[] {
  const out: { kind: 'SAME_NAME_PAIR' | 'MANAGEMENT'; unitIds: number[] }[] = [];
  for (const u of units.filter((x) => x.type === 'Rəhbərlik')) {
    const kids = units.filter((x) => x.parentId === u.id);
    const twin = kids.find((k) => k.name.trim() === u.name.trim());
    const parentTwin = u.parentId !== null ? units.find((x) => x.id === u.parentId && x.name.trim() === u.name.trim()) : undefined;
    if (twin) out.push({ kind: 'SAME_NAME_PAIR', unitIds: [u.id, twin.id] });
    else if (parentTwin) out.push({ kind: 'SAME_NAME_PAIR', unitIds: [u.id, parentTwin.id] });
    else if (!kids.length && !u.name.trim().toLocaleLowerCase('az').endsWith('şöbəsi')) out.push({ kind: 'MANAGEMENT', unitIds: [u.id] });
  }
  return out;
}
