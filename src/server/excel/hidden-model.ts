// The alternative weight tree on the hidden "Calculation parameters" sheet (15 / 50 / 35).
// No workbook formula references it. It is kept as a DRAFT model version for review and What-If
// only; nothing here activates it.

import ExcelJS from 'exceljs';
import { db, dec } from '../db';
import { audit, type AuditEntry, type AuditUser } from '../audit';
import { cloneVersion } from '../model-repo';
import { cellValue } from './legacy-workbook';

export const CURRENT_MODEL_NAME = 'Current Excel Model — 35 / 50 / 15';
export const HIDDEN_MODEL_NAME = 'Hidden Parameters Model — 15 / 50 / 35';

/** factor code -> cells on the hidden sheet whose product is the factor's weight within its parent */
const WEIGHT_CELLS: Record<string, string[]> = {
  responsibility: ['E4'], resp_list: ['H4'], reporting: ['H7'],
  resp_type: ['P4'], resp_obligation: ['P5'], resp_effect: ['P6'], reporting_type: ['P7'],
  qualification: ['E8'], edu_exp: ['H8'], skills: ['H13'], functional: ['H16'],
  // the sheet nests Təhsil (L8), Təcrübə (L10) and Sertifikat (L12) under "education & experience"
  education_level: ['L8', 'P8'], education_direction: ['L8', 'P9'], experience: ['L10', 'P10'],
  leadership_experience: ['L10', 'P11'], certificate: ['L12', 'P12'],
  language: ['P13'], computer: ['P14'], functional_skill: ['P15'],
  autonomy: ['P16'], decision_making: ['P17'], planning: ['P18'],
  conditions_hierarchy: ['E19'], working_conditions: ['H19'], hierarchy: ['H23'],
  physical_work: ['P19'], location: ['P20'], weight_lifting: ['P21'], walking: ['P22'],
  hierarchy_structure: ['P23'], job_family: ['P24'], position_category: ['P25'],
};
/** Indicators rows 167-172: the leadership-experience scale the hidden tree scores but the live model does not */
const LEADERSHIP_OPTIONS: [number, number] = [167, 172];

export async function createHiddenParametersDraft(workbookPath: string, sourceVersionId: number, user: AuditUser): Promise<{ id: number; created: boolean; changes: string[] }> {
  const existing = await db.modelVersion.findFirst({ where: { name: HIDDEN_MODEL_NAME } });
  if (existing) return { id: existing.id, created: false, changes: [] };

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(workbookPath);
  const sheet = wb.getWorksheet('Calculation parameters'), ind = wb.getWorksheet('Indicators');
  if (!sheet || !ind) throw new Error('Sheets "Calculation parameters" / "Indicators" not found.');
  const n = (ws: ExcelJS.Worksheet, addr: string) => {
    const v = cellValue(ws, addr);
    if (typeof v !== 'number') throw new Error(`Expected a number in ${ws.name}!${addr}`);
    return v;
  };
  const weightOf = (code: string) => WEIGHT_CELLS[code].reduce((w, addr) => w * n(sheet, addr), 1);

  const id = await cloneVersion(sourceVersionId, HIDDEN_MODEL_NAME, user);
  const changes: string[] = [];
  const entries: AuditEntry[] = [];
  const factors = await db.factor.findMany({ where: { modelVersionId: id } });
  for (const f of factors) {
    if (!(f.code in WEIGHT_CELLS)) continue;
    const w = dec(weightOf(f.code));
    if (w === f.weight) continue;
    await db.factor.update({ where: { id: f.id }, data: { weight: w } });
    changes.push(`${f.name}: ${f.weight} → ${w}`);
    entries.push({ action: 'UPDATE', entity: 'Factor', entityLabel: f.name, field: 'weight', oldValue: f.weight, newValue: w, modelVersionId: id });
  }

  // the indicator that exists only in the hidden methodology
  const experience = factors.find((f) => f.code === 'experience')!;
  const options = [];
  for (let r = LEADERSHIP_OPTIONS[0]; r <= LEADERSHIP_OPTIONS[1]; r++) {
    options.push({ label: String(cellValue(ind, `B${r}`)), coefficient: dec(n(ind, `C${r}`)), sortOrder: r - LEADERSHIP_OPTIONS[0] + 1 });
  }
  const name = String(cellValue(sheet, 'O11')).trim();
  const lw = dec(weightOf('leadership_experience'));
  await db.factor.create({
    data: {
      modelVersionId: id, code: 'leadership_experience', name, parentCode: experience.parentCode, kind: 'INDICATOR', weight: lw,
      calcOrder: 5, sortOrder: experience.sortOrder, active: true, sourceType: 'ANSWER',
      description: 'Only in the hidden "Calculation parameters" tree. The workbook holds no answers for it, so it scores 0 until positions are evaluated on it.',
      options: { create: options },
    },
  });
  changes.push(`${name}: new indicator, weight ${lw}, ${options.length} options`);
  entries.push({ action: 'CREATE', entity: 'Factor', entityLabel: name, newValue: `INDICATOR, weight ${lw}`, modelVersionId: id });

  await db.modelVersion.update({
    where: { id },
    data: { notes: 'Weights from the hidden sheet "Calculation parameters" (α 15% / β 50% / γ 35%). Not referenced by any workbook formula. For review and What-If only — do not activate without explicit approval.' },
  });
  await audit(user, entries);
  return { id, created: true, changes };
}
