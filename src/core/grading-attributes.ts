// The attributes a position gives the grading engine (roadmap B3, docs/08-core-hr-periods-plan.md).
// ONE place builds them; every path that runs the engine goes through it (src/server/evaluation.ts).
//
//   attribute            source (ID → master row)                          legacy text (still written, compared)
//   unit1..3_name        Position.unitNId → OrgUnit.name                    — (already read through the ID)
//   unit1..3_type        unitNId → OrgUnit.unitTypeId → OrgUnitType.code    OrgUnit.type
//   position_category    Position.jobCategoryId → JobCategory.gradingKey    Position.positionCategory
//   job_family           Position.jobFamilyId → JobFamily.gradingKey        Position.jobFamily
//   job_family_group     Position.jobFamilyGroup (text)                     — JobFamily.groupName is set on first use and
//                                                                              changed by the job family import on its own,
//                                                                              so it cannot become the source without a
//                                                                              grading change nobody approved
//   category_l1 / _l2    Position.categoryL1 / categoryL2 (text)            — no master table (a schema change)
//
// The values read are the KEYS the model's options are matched with, never display names:
// OrgUnitType.code is fixed once created (nameAz/nameEn are display only), JobCategory/JobFamily.gradingKey
// is fixed once created (B4.2: nameAz/nameEn are display names and may be renamed freely), and
// OrgUnit.name is a grading field whose change
// needs the grading permission and recalculates (src/app/actions/manage.ts). So renaming a display name
// in AZ or EN does not reach the calculation.
//
// Conflicts (the same rules as the B0 consistency check, src/core/consistency.ts): an ID that is missing
// while the text is set (or the other way round), a reference that was deleted or belongs to another
// company, or a text that differs from the referenced key. A conflict is NOT resolved by picking one
// side: the value of the attribute stays the legacy text (what the stored results were calculated
// with), the conflict is reported, and src/server/evaluation.ts refuses to calculate while any exist.

import type { PositionAttribute } from '@/engine/types';

export interface AttrUnitType { companyId: number; code: string }
export interface AttrUnit { companyId: number; name: string; type: string; unitTypeId: number | null; unitType: AttrUnitType | null }
export interface AttrRef { companyId: number; gradingKey: string; deletedAt: Date | null }
export interface AttrPosition {
  pcode: string; companyId: number;
  unit1: AttrUnit | null; unit2: AttrUnit | null; unit3: AttrUnit | null;
  categoryL1: string; categoryL2: string; jobFamilyGroup: string;
  positionCategory: string; jobCategoryId: number | null; jobCategoryRef: AttrRef | null;
  jobFamily: string; jobFamilyId: number | null; jobFamilyRef: AttrRef | null;
}

/** What a Prisma query must include for gradingAttributes(). */
export const GRADING_INCLUDE = {
  unit1: { include: { unitType: true } }, unit2: { include: { unitType: true } }, unit3: { include: { unitType: true } },
  jobCategoryRef: true, jobFamilyRef: true,
} as const;

export type ConflictKind = 'EMPTY' | 'MISSING_REF' | 'CROSS_COMPANY' | 'MISMATCH';
export interface AttributeConflict { pcode: string; attribute: PositionAttribute; kind: ConflictKind; text: string; idValue: string }

type Resolved = { value: string; conflict?: { kind: ConflictKind; idValue: string } };

function unitType(u: AttrUnit | null): Resolved {
  if (!u) return { value: '' };
  if (u.unitTypeId === null) return u.type === '' ? { value: '' } : { value: u.type, conflict: { kind: 'EMPTY', idValue: '∅' } };
  if (!u.unitType) return { value: u.type, conflict: { kind: 'MISSING_REF', idValue: `#${u.unitTypeId}` } };
  if (u.unitType.companyId !== u.companyId) return { value: u.type, conflict: { kind: 'CROSS_COMPANY', idValue: u.unitType.code } };
  if (u.unitType.code !== u.type) return { value: u.type, conflict: { kind: 'MISMATCH', idValue: u.unitType.code } };
  return { value: u.unitType.code };
}

function jobRef(companyId: number, text: string, id: number | null, ref: AttrRef | null): Resolved {
  // no reference and a blank text: no value, exactly as stored (a blank is not a key)
  if (id === null) return text.trim() === '' ? { value: text } : { value: text, conflict: { kind: 'EMPTY', idValue: '∅' } };
  if (!ref || ref.deletedAt !== null) return { value: text, conflict: { kind: 'MISSING_REF', idValue: `#${id}` } };
  if (ref.companyId !== companyId) return { value: text, conflict: { kind: 'CROSS_COMPANY', idValue: ref.gradingKey } };
  if (ref.gradingKey !== text) return { value: text, conflict: { kind: text.trim() === '' ? 'EMPTY' : 'MISMATCH', idValue: ref.gradingKey } };
  return { value: ref.gradingKey };
}

/** The engine attributes of a position, and the text/ID conflicts found while building them. */
export function gradingAttributes(p: AttrPosition): { attributes: Record<PositionAttribute, string>; conflicts: AttributeConflict[] } {
  const conflicts: AttributeConflict[] = [];
  const take = (attribute: PositionAttribute, text: string, r: Resolved) => {
    if (r.conflict) conflicts.push({ pcode: p.pcode, attribute, kind: r.conflict.kind, text, idValue: r.conflict.idValue });
    return r.value;
  };
  const attributes: Record<PositionAttribute, string> = {
    unit1_name: p.unit1?.name ?? '', unit1_type: take('unit1_type', p.unit1?.type ?? '', unitType(p.unit1)),
    unit2_name: p.unit2?.name ?? '', unit2_type: take('unit2_type', p.unit2?.type ?? '', unitType(p.unit2)),
    unit3_name: p.unit3?.name ?? '', unit3_type: take('unit3_type', p.unit3?.type ?? '', unitType(p.unit3)),
    category_l1: p.categoryL1, category_l2: p.categoryL2,
    position_category: take('position_category', p.positionCategory, jobRef(p.companyId, p.positionCategory, p.jobCategoryId, p.jobCategoryRef)),
    job_family_group: p.jobFamilyGroup,
    job_family: take('job_family', p.jobFamily, jobRef(p.companyId, p.jobFamily, p.jobFamilyId, p.jobFamilyRef)),
  };
  return { attributes, conflicts };
}

/**
 * The attributes as they were read before B3 (texts only). Kept for the comparison checks
 * (scripts/attribute-compare.ts, tests/grading-attributes.test.ts); nothing calculates with it.
 */
export function legacyAttributes(p: AttrPosition): Record<PositionAttribute, string> {
  return {
    unit1_name: p.unit1?.name ?? '', unit1_type: p.unit1?.type ?? '',
    unit2_name: p.unit2?.name ?? '', unit2_type: p.unit2?.type ?? '',
    unit3_name: p.unit3?.name ?? '', unit3_type: p.unit3?.type ?? '',
    category_l1: p.categoryL1, category_l2: p.categoryL2, position_category: p.positionCategory,
    job_family_group: p.jobFamilyGroup, job_family: p.jobFamily,
  };
}

/** English message (translated for display) listing the first conflicts. */
export function conflictMessage(conflicts: AttributeConflict[]): string {
  const list = conflicts.slice(0, 5).map((c) => `${c.pcode} ${c.attribute} ${c.kind}`).join(', ') + (conflicts.length > 5 ? ', …' : '');
  return `Grading was not calculated: ${conflicts.length} position attribute(s) have conflicting text and ID values (${list}). Nothing was changed — fix them on the Data quality page.`;
}
