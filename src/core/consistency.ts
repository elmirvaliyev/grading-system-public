// Text ↔ ID consistency of the shared HR master data (roadmap B0, docs/08-core-hr-periods-plan.md).
// READ-ONLY: nothing is corrected here. Since B3 the grading engine reads the ID side
// (src/core/grading-attributes.ts applies the same rules and refuses to calculate on a conflict).
//
//   1 structure  Position.unit1Id/unit2Id/unit3Id  ↔  Position.orgUnitId and its parent units
//   2 unitType   OrgUnit.type (text)               ↔  OrgUnit.unitTypeId → OrganisationalUnitType.code
//   3 category   Position.positionCategory (text)  ↔  Position.jobCategoryId → JobCategory.gradingKey
//   4 family     Position.jobFamily (text)         ↔  Position.jobFamilyId → JobFamily.gradingKey
//                (since B4.2 the text is a copy of the fixed grading key; nameAz/nameEn are display names)
//
// Problem kinds: EMPTY (one side set, the other missing), MISSING_REF (the referenced row does not
// exist or is soft-deleted), CROSS_COMPANY (the referenced row belongs to another company) and
// MISMATCH (both sides present, values differ). Values are compared exactly, as the engine does;
// display names (nameEn, labelAz/labelEn) and the job family group are not part of the rule.

import { db } from '@/server/db';
import { positionWhere, type Scope } from '@/server/scope';

export type Relation = 'structure' | 'unitType' | 'category' | 'family';
export type ProblemKind = 'EMPTY' | 'MISSING_REF' | 'CROSS_COMPANY' | 'MISMATCH';
export const RELATIONS: Relation[] = ['structure', 'unitType', 'category', 'family'];
export const PROBLEM_KINDS: ProblemKind[] = ['EMPTY', 'MISSING_REF', 'CROSS_COMPANY', 'MISMATCH'];

export interface ConsistencyIssue {
  relation: Relation;
  kind: ProblemKind;
  record: 'position' | 'unit';
  id: number;
  code: string;
  name: string;
  /** what the grading text side says */
  textValue: string;
  /** what the ID side says (the referenced row, or the expected chain) */
  idValue: string;
  /** English reason; translated for display */
  reason: string;
}

interface UnitRow { id: number; companyId: number; parentId: number | null; level: number; name: string; code: string | null; type: string; unitTypeId: number | null; deletedAt: Date | null }
interface TypeRow { id: number; companyId: number; code: string }
interface RefRow { id: number; companyId: number; gradingKey: string; deletedAt: Date | null }
interface PositionRow { id: number; companyId: number; pcode: string; title: string; orgUnitId: number | null; unit1Id: number | null; unit2Id: number | null; unit3Id: number | null; positionCategory: string; jobCategoryId: number | null; jobFamily: string; jobFamilyId: number | null }

export interface ConsistencyData { positions: PositionRow[]; units: UnitRow[]; unitTypes: TypeRow[]; categories: RefRow[]; families: RefRow[]; /** units whose own type rule is checked (the caller's scope) */ checkUnits?: UnitRow[] }

const show = (v: string | null | undefined) => (v === null || v === undefined ? '∅' : v === '' ? '""' : v);

/** The pure rule set (tested in tests/consistency.test.ts). */
export function findInconsistencies(d: ConsistencyData): ConsistencyIssue[] {
  const out: ConsistencyIssue[] = [];
  const unitById = new Map(d.units.map((u) => [u.id, u]));
  const typeById = new Map(d.unitTypes.map((t) => [t.id, t]));
  const catById = new Map(d.categories.map((c) => [c.id, c]));
  const famById = new Map(d.families.map((f) => [f.id, f]));
  const unitLabel = (id: number | null) => { if (id === null) return '∅'; const u = unitById.get(id); return u ? `${u.code ?? `#${u.id}`} ${u.name || '—'}` : `#${id}`; };

  for (const p of d.positions) {
    const pos = { record: 'position' as const, id: p.id, code: p.pcode, name: p.title };
    // 1 · structure chain
    const stored = [p.unit1Id, p.unit2Id, p.unit3Id];
    const storedText = stored.map(unitLabel).join(' › ');
    const refs = [p.orgUnitId, ...stored].filter((x): x is number => x !== null);
    const missing = refs.filter((id) => { const u = unitById.get(id); return !u || u.deletedAt !== null; });
    const foreign = refs.filter((id) => { const u = unitById.get(id); return u && u.companyId !== p.companyId; });
    if (p.orgUnitId === null && stored.some((x) => x !== null)) {
      out.push({ ...pos, relation: 'structure', kind: 'EMPTY', textValue: storedText, idValue: '∅', reason: 'The position has grading structure levels but no home unit (orgUnitId)' });
    } else if (p.orgUnitId !== null && stored.every((x) => x === null)) {
      out.push({ ...pos, relation: 'structure', kind: 'EMPTY', textValue: storedText, idValue: unitLabel(p.orgUnitId), reason: 'The position has a home unit but no grading structure levels' });
    } else if (missing.length) {
      out.push({ ...pos, relation: 'structure', kind: 'MISSING_REF', textValue: storedText, idValue: unitLabel(p.orgUnitId), reason: 'The position refers to a unit that does not exist or was deleted' });
    } else if (foreign.length) {
      out.push({ ...pos, relation: 'structure', kind: 'CROSS_COMPANY', textValue: storedText, idValue: unitLabel(p.orgUnitId), reason: 'The position refers to a unit of another company' });
    } else if (p.orgUnitId !== null) {
      // expected levels: the home unit and each of its parents, at their own level
      const expected: (number | null)[] = [null, null, null];
      let u = unitById.get(p.orgUnitId);
      for (let guard = 0; u && guard < 10; guard++) { if (u.level >= 1 && u.level <= 3) expected[u.level - 1] = u.id; u = u.parentId !== null ? unitById.get(u.parentId) : undefined; }
      if (expected.some((x, i) => x !== stored[i])) {
        out.push({ ...pos, relation: 'structure', kind: 'MISMATCH', textValue: storedText, idValue: expected.map(unitLabel).join(' › '), reason: 'The grading structure levels differ from the home unit and its parent units' });
      }
    }
    // 3 · category, 4 · family
    for (const [relation, text, refId, map, label] of [
      ['category', p.positionCategory, p.jobCategoryId, catById, 'job category'],
      ['family', p.jobFamily, p.jobFamilyId, famById, 'job family'],
    ] as const) {
      const ref = refId !== null ? map.get(refId) : undefined;
      if (text.trim() === '' && refId === null) continue;
      if (refId === null) out.push({ ...pos, relation, kind: 'EMPTY', textValue: show(text), idValue: '∅', reason: `The scored text has no ${label} reference` });
      else if (!ref || ref.deletedAt !== null) out.push({ ...pos, relation, kind: 'MISSING_REF', textValue: show(text), idValue: `#${refId}`, reason: `The ${label} reference does not exist or was deleted` });
      else if (ref.companyId !== p.companyId) out.push({ ...pos, relation, kind: 'CROSS_COMPANY', textValue: show(text), idValue: show(ref.gradingKey), reason: `The ${label} belongs to another company` });
      else if (ref.gradingKey !== text) out.push({ ...pos, relation, kind: text.trim() === '' ? 'EMPTY' : 'MISMATCH', textValue: show(text), idValue: show(ref.gradingKey), reason: text.trim() === '' ? `The ${label} is set but the scored text is empty` : `The scored text differs from the ${label} grading key` });
    }
  }
  // 2 · unit type
  for (const u of d.checkUnits ?? d.units) {
    if (u.deletedAt !== null) continue;
    const rec = { record: 'unit' as const, id: u.id, code: u.code ?? `#${u.id}`, name: u.name || '—', relation: 'unitType' as const };
    const t = u.unitTypeId !== null ? typeById.get(u.unitTypeId) : undefined;
    if (u.unitTypeId === null) { if (u.type !== '') out.push({ ...rec, kind: 'EMPTY', textValue: show(u.type), idValue: '∅', reason: 'The unit has a type text but no unit type reference' }); }
    else if (!t) out.push({ ...rec, kind: 'MISSING_REF', textValue: show(u.type), idValue: `#${u.unitTypeId}`, reason: 'The unit type reference does not exist' });
    else if (t.companyId !== u.companyId) out.push({ ...rec, kind: 'CROSS_COMPANY', textValue: show(u.type), idValue: show(t.code), reason: 'The unit type belongs to another company' });
    else if (t.code !== u.type) out.push({ ...rec, kind: 'MISMATCH', textValue: show(u.type), idValue: show(t.code), reason: 'The type text differs from the unit type code' });
  }
  return out;
}

/**
 * Loads the data and checks it. companyId null = the whole database (db:check); otherwise one
 * company, and with a scope only the positions and units the user may see. Referenced rows are
 * loaded across companies on purpose, so a cross-company reference is reported, not hidden.
 */
export async function consistencyReport(companyId: number | null, scope: Scope): Promise<ConsistencyIssue[]> {
  const company = companyId === null ? {} : { companyId };
  const unitSelect = { id: true, companyId: true, parentId: true, level: true, name: true, code: true, type: true, unitTypeId: true, deletedAt: true } as const;
  const [positions, units, unitTypes, categories, families] = await Promise.all([
    db.position.findMany({ where: { ...company, deletedAt: null, ...positionWhere(scope) }, orderBy: [{ rowNo: 'asc' }, { id: 'asc' }], select: { id: true, companyId: true, pcode: true, title: true, orgUnitId: true, unit1Id: true, unit2Id: true, unit3Id: true, positionCategory: true, jobCategoryId: true, jobFamily: true, jobFamilyId: true } }),
    db.orgUnit.findMany({ select: unitSelect }),
    db.organisationalUnitType.findMany({ select: { id: true, companyId: true, code: true } }),
    db.jobCategory.findMany({ select: { id: true, companyId: true, gradingKey: true, deletedAt: true } }),
    db.jobFamily.findMany({ select: { id: true, companyId: true, gradingKey: true, deletedAt: true } }),
  ]);
  const checkUnits = units.filter((u) => (companyId === null || u.companyId === companyId) && (!scope || scope.unitIds.has(u.id))).sort((a, b) => a.level - b.level || a.id - b.id);
  return findInconsistencies({ positions, units, unitTypes, categories, families, checkUnits });
}

/** Counts per relation and kind (all combinations present, zero included). */
export function countByKind(issues: ConsistencyIssue[]): Record<Relation, Record<ProblemKind, number>> {
  const out = Object.fromEntries(RELATIONS.map((r) => [r, Object.fromEntries(PROBLEM_KINDS.map((k) => [k, 0]))])) as Record<Relation, Record<ProblemKind, number>>;
  for (const i of issues) out[i.relation][i.kind]++;
  return out;
}
