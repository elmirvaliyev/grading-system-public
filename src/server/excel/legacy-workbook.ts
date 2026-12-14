// Reader for the original workbook layout ("Grading Rev1.xlsx").
// This is migration code: it knows where things live in the legacy file and turns them into a
// ModelDefinition, positions and (for the parity test) Excel's own cached results.
// The numbers themselves are read from the workbook — none are typed in here.

import ExcelJS from 'exceljs';
import type { FactorDef, FormulaDef, ModelDefinition, OptionDef, ParameterDef, PositionInput } from '@/engine/types';

type Cell = string | number | boolean | null;

export function cellValue(ws: ExcelJS.Worksheet, addr: string): Cell {
  const cell = ws.getCell(addr);
  // exceljs omits a cached result of 0 from `.value`; `.result` still has it
  if (cell.type === ExcelJS.ValueType.Formula) return plain(cell.result as ExcelJS.CellValue);
  return plain(cell.value);
}

export function plain(v: ExcelJS.CellValue): Cell {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') {
    if ('result' in v) return plain(v.result as ExcelJS.CellValue);
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
    if ('text' in v) return String(v.text);
    if ('error' in v) return String(v.error);
    if ('formula' in v || 'sharedFormula' in v) return null;
    return null;
  }
  return v;
}

const num = (ws: ExcelJS.Worksheet, addr: string): number => {
  const v = cellValue(ws, addr);
  if (typeof v !== 'number') throw new Error(`Expected a number in ${ws.name}!${addr}, found ${JSON.stringify(v)}`);
  return v;
};
const text = (v: Cell): string => (v === null ? '' : String(v));
/** Excel stores "no unit" as 0 in the name columns. */
const unitName = (v: Cell): string => (v === 0 || v === null ? '' : String(v));

interface FactorMap {
  code: string;
  parent: string | null;
  nameCell: string;
  weightCell: string;
  calcOrder: number;
  indicator?: {
    source: 'ANSWER' | 'ATTRIBUTE' | 'FORMULA';
    /** Indicators rows holding the option table (label in B) */
    options: [number, number];
    coefCol?: 'C' | 'D';
    groupCol?: 'C';
    attributeKey?: string;
    formula?: string;
    /** Calculation columns: answer, looked-up coefficient */
    answerCol?: string;
    coefResultCol: string;
  };
  /** Calculation columns holding Excel's % and points for a group */
  pctCol?: string;
  pointsCol?: string;
  /** named range holding the group's point total */
  pointsName?: string;
}

// Layout of the factor tree on the Indicators sheet and of the matching Calculation columns.
export const FACTOR_MAP: FactorMap[] = [
  { code: 'total', parent: null, nameCell: 'G74', weightCell: 'H74', calcOrder: 1, pctCol: 'CJ', pointsCol: 'CI', pointsName: 'total_point' },

  { code: 'responsibility', parent: 'total', nameCell: 'G75', weightCell: 'H75', calcOrder: 1, pctCol: 'AF', pointsCol: 'AG' },
  { code: 'reporting', parent: 'responsibility', nameCell: 'G80', weightCell: 'H80', calcOrder: 1, pctCol: 'AC', pointsCol: 'AD', pointsName: 'TotalReporting_point' },
  { code: 'reporting_type', parent: 'reporting', nameCell: 'B145', weightCell: 'H81', calcOrder: 1, indicator: { source: 'ANSWER', options: [146, 149], answerCol: 'AA', coefResultCol: 'AB' } },
  { code: 'resp_list', parent: 'responsibility', nameCell: 'G76', weightCell: 'H76', calcOrder: 2, pctCol: 'X', pointsCol: 'Y', pointsName: 'TotalResponsibilities_point' },
  { code: 'resp_type', parent: 'resp_list', nameCell: 'G77', weightCell: 'H77', calcOrder: 1, indicator: { source: 'ANSWER', options: [132, 136], answerCol: 'R', coefResultCol: 'S' } },
  { code: 'resp_obligation', parent: 'resp_list', nameCell: 'G78', weightCell: 'H78', calcOrder: 2, indicator: { source: 'ANSWER', options: [138, 141], answerCol: 'T', coefResultCol: 'U' } },
  { code: 'resp_effect', parent: 'resp_list', nameCell: 'G79', weightCell: 'H79', calcOrder: 3, indicator: { source: 'ANSWER', options: [143, 144], answerCol: 'V', coefResultCol: 'W' } },

  { code: 'qualification', parent: 'total', nameCell: 'G82', weightCell: 'H82', calcOrder: 2, pctCol: 'BL', pointsCol: 'BM', pointsName: 'totalqr_com_point' },
  { code: 'functional', parent: 'qualification', nameCell: 'G95', weightCell: 'H95', calcOrder: 1, pctCol: 'BI', pointsCol: 'BJ', pointsName: 'totalfunctional_point' },
  { code: 'autonomy', parent: 'functional', nameCell: 'G96', weightCell: 'H96', calcOrder: 1, indicator: { source: 'ANSWER', options: [199, 203], answerCol: 'BC', coefResultCol: 'BD' } },
  { code: 'decision_making', parent: 'functional', nameCell: 'G97', weightCell: 'H97', calcOrder: 2, indicator: { source: 'ANSWER', options: [205, 209], answerCol: 'BE', coefResultCol: 'BF' } },
  { code: 'planning', parent: 'functional', nameCell: 'G98', weightCell: 'H98', calcOrder: 3, indicator: { source: 'ANSWER', options: [211, 215], answerCol: 'BG', coefResultCol: 'BH' } },
  { code: 'skills', parent: 'qualification', nameCell: 'G91', weightCell: 'H91', calcOrder: 2, pctCol: 'AZ', pointsCol: 'BA', pointsName: 'totalskills_point' },
  { code: 'language', parent: 'skills', nameCell: 'G92', weightCell: 'H92', calcOrder: 1, indicator: { source: 'ANSWER', options: [180, 183], answerCol: 'AT', coefResultCol: 'AU' } },
  { code: 'computer', parent: 'skills', nameCell: 'G93', weightCell: 'H93', calcOrder: 2, indicator: { source: 'ANSWER', options: [188, 191], answerCol: 'AV', coefResultCol: 'AW' } },
  { code: 'functional_skill', parent: 'skills', nameCell: 'G94', weightCell: 'H94', calcOrder: 3, indicator: { source: 'ANSWER', options: [193, 197], answerCol: 'AX', coefResultCol: 'AY' } },
  { code: 'edu_exp', parent: 'qualification', nameCell: 'G83', weightCell: 'H83', calcOrder: 3, pctCol: 'AQ', pointsCol: 'AR', pointsName: 'total_education_exp_point' },
  { code: 'education_level', parent: 'edu_exp', nameCell: 'G85', weightCell: 'H85', calcOrder: 1, indicator: { source: 'ANSWER', options: [151, 154], answerCol: 'AI', coefResultCol: 'AJ' } },
  { code: 'education_direction', parent: 'edu_exp', nameCell: 'G86', weightCell: 'H86', calcOrder: 2, indicator: { source: 'ANSWER', options: [156, 158], answerCol: 'AK', coefResultCol: 'AL' } },
  { code: 'certificate', parent: 'edu_exp', nameCell: 'G90', weightCell: 'H90', calcOrder: 3, indicator: { source: 'ANSWER', options: [174, 175], answerCol: 'AM', coefResultCol: 'AN' } },
  { code: 'experience', parent: 'edu_exp', nameCell: 'G87', weightCell: 'H87', calcOrder: 4, indicator: { source: 'ANSWER', options: [160, 165], answerCol: 'AO', coefResultCol: 'AP' } },

  { code: 'conditions_hierarchy', parent: 'total', nameCell: 'G99', weightCell: 'H99', calcOrder: 3, pointsCol: 'CG' },
  { code: 'hierarchy', parent: 'conditions_hierarchy', nameCell: 'G106', weightCell: 'H106', calcOrder: 1, pctCol: 'CC', pointsCol: 'CD', pointsName: 'totalhierarchy_point' },
  {
    code: 'hierarchy_structure', parent: 'hierarchy', nameCell: 'G108', weightCell: 'H108', calcOrder: 1,
    indicator: {
      source: 'FORMULA', options: [99, 102], coefResultCol: 'BZ',
      // Calculation!BZ: nested IF over the structure types, deepest level first
      formula: 'IF(unit3_type = "Bölmə", COEF(unit3_type), IF(unit2_type = "Şöbə", COEF(unit2_type), IF(unit1_type = "Departament", COEF(unit1_type), IF(unit1_type = "Rəhbərlik", COEF(unit1_type), 0))))',
    },
  },
  { code: 'position_category', parent: 'hierarchy', nameCell: 'G110', weightCell: 'H110', calcOrder: 2, indicator: { source: 'ATTRIBUTE', attributeKey: 'position_category', options: [87, 97], coefResultCol: 'CA' } },
  { code: 'job_family', parent: 'hierarchy', nameCell: 'G109', weightCell: 'H109', calcOrder: 3, indicator: { source: 'ATTRIBUTE', attributeKey: 'job_family', options: [104, 130], coefCol: 'D', groupCol: 'C', coefResultCol: 'CB' } },
  { code: 'working_conditions', parent: 'conditions_hierarchy', nameCell: 'G100', weightCell: 'H100', calcOrder: 2, pctCol: 'BW', pointsCol: 'BX', pointsName: 'totalworkingconditions_point' },
  { code: 'physical_work', parent: 'working_conditions', nameCell: 'G102', weightCell: 'H102', calcOrder: 1, indicator: { source: 'ANSWER', options: [217, 218], answerCol: 'BO', coefResultCol: 'BP' } },
  { code: 'location', parent: 'working_conditions', nameCell: 'G103', weightCell: 'H103', calcOrder: 2, indicator: { source: 'ANSWER', options: [220, 221], answerCol: 'BQ', coefResultCol: 'BR' } },
  { code: 'weight_lifting', parent: 'working_conditions', nameCell: 'G104', weightCell: 'H104', calcOrder: 3, indicator: { source: 'ANSWER', options: [223, 224], answerCol: 'BS', coefResultCol: 'BT' } },
  { code: 'walking', parent: 'working_conditions', nameCell: 'G105', weightCell: 'H105', calcOrder: 4, indicator: { source: 'ANSWER', options: [226, 227], answerCol: 'BU', coefResultCol: 'BV' } },
];

// The ToRate formulas (columns E..M), written in the controlled expression language.
// The constants 20 and 30% that Excel has typed inside the formulas become parameters.
export const LEGACY_FORMULAS: Omit<FormulaDef, 'sortOrder'>[] = [
  { code: 'score_min', name: 'Score — band minimum', expression: 'IF(g = 0, 0, g / grade_count * max_score)', description: 'ToRate!E — grade threshold: grade ÷ grade count × highest score' },
  { code: 'score_width', name: 'Score — band width', expression: 'IF(g = 0, 0, score_min - prev_score_min)', description: 'ToRate!D' },
  { code: 'score_mid', name: 'Score — band midpoint', expression: 'score_min + score_width / 2', description: 'ToRate!F' },
  { code: 'score_max', name: 'Score — band maximum', expression: 'score_mid + score_width / 2', description: 'ToRate!G' },
  { code: 'step_pct', name: 'Step % between grades', expression: 'IF(g = 0, 0, score_min * salary_step_rate / max_score)', description: 'ToRate!H' },
  { code: 'increase_pct', name: 'Step % incl. inflation', expression: 'IF(g = 0, 0, step_pct + inflation_rate)', description: 'ToRate!I' },
  { code: 'salary_min', name: 'Salary — minimum', expression: 'IF(g = 0, min_wage, prev_salary_min + prev_salary_min * increase_pct)', description: 'ToRate!K' },
  { code: 'salary_gap', name: 'Salary gap to grade below', expression: 'IF(g = 0, 0, salary_min - prev_salary_min)', description: 'ToRate!J' },
  { code: 'salary_mid', name: 'Salary — midpoint', expression: 'salary_min + salary_gap / 2', description: 'ToRate!L' },
  { code: 'salary_max', name: 'Salary — maximum', expression: 'salary_mid + salary_gap / 2', description: 'ToRate!M' },
];

export interface LegacyPosition {
  rowNo: number;
  pcode: string;
  unit1Name: string; unit1Type: string; unit2Name: string; unit2Type: string; unit3Name: string; unit3Type: string;
  title: string; titleDetail: string;
  categoryL1: string; categoryL2: string; positionCategory: string;
  jobFamilyGroup: string; jobFamily: string;
  answers: Record<string, string | null>;
  marketMin: number | null; marketMax: number | null;
  headcount: number; currentBudget: number;
}

export interface LegacyExpected {
  /** per Pcode: every cached Excel value the engine must reproduce */
  rows: Map<string, {
    coefficients: Record<string, number>;
    pct: Record<string, number>;
    points: Record<string, number>;
    total: number; totalPct: number; grade: number;
    salaryMin: number; salaryMid: number; salaryMax: number;
  }>;
  groupPoints: Record<string, number>;
  gradeTable: { grade: number; values: Record<string, number> }[];
  budget: { unit: string; headcount: number; current: number; min: number; mid: number; max: number; growthMin: number; growthMid: number; growthMax: number }[];
  budgetTotal: { headcount: number; current: number; min: number; mid: number; max: number };
  distribution: { site: 'other' | 'split'; grade: number; category: string; count: number }[];
  splitUnit: string;
}

export interface LegacyWorkbook {
  model: ModelDefinition;
  positions: LegacyPosition[];
  expected: LegacyExpected;
}

const FIRST_ROW = 8;

export function toPositionInput(p: LegacyPosition): PositionInput {
  return {
    key: p.pcode,
    attributes: {
      unit1_name: p.unit1Name, unit1_type: p.unit1Type, unit2_name: p.unit2Name, unit2_type: p.unit2Type,
      unit3_name: p.unit3Name, unit3_type: p.unit3Type, category_l1: p.categoryL1, category_l2: p.categoryL2,
      position_category: p.positionCategory, job_family_group: p.jobFamilyGroup, job_family: p.jobFamily,
    },
    answers: p.answers,
    headcount: p.headcount,
    currentBudget: p.currentBudget,
  };
}

export async function readLegacyWorkbook(source: string | Buffer | ArrayBuffer): Promise<LegacyWorkbook> {
  const wb = new ExcelJS.Workbook();
  if (typeof source === 'string') await wb.xlsx.readFile(source);
  else await wb.xlsx.load(source as ArrayBuffer);
  const sheet = (name: string) => {
    const ws = wb.getWorksheet(name);
    if (!ws) throw new Error(`Sheet "${name}" not found — this is not the legacy grading workbook.`);
    return ws;
  };
  const ind = sheet('Indicators'), calc = sheet('Calculation'), rate = sheet('ToRate'), bud = sheet('Büdcə');

  // ---- model -------------------------------------------------------------------------------
  const factors: FactorDef[] = FACTOR_MAP.map((m, i) => {
    const options: OptionDef[] = [];
    if (m.indicator) {
      const [from, to] = m.indicator.options;
      for (let r = from; r <= to; r++) {
        const label = cellValue(ind, `B${r}`);
        if (label === null) continue;
        const desc = [cellValue(ind, `E${r}`), cellValue(ind, `F${r}`)].filter((x) => typeof x === 'string' && x.trim()).join(' — ');
        options.push({
          label: String(label),
          coefficient: num(ind, `${m.indicator.coefCol ?? 'C'}${r}`),
          group: m.indicator.groupCol ? text(cellValue(ind, `${m.indicator.groupCol}${r}`)) : null,
          description: m.indicator.groupCol || !desc ? null : desc,
          sortOrder: r - from + 1,
          active: true,
        });
      }
    }
    return {
      code: m.code,
      name: text(cellValue(ind, m.nameCell)).trim(),
      parentCode: m.parent,
      kind: m.indicator ? 'INDICATOR' : 'GROUP',
      weight: num(ind, m.weightCell),
      calcOrder: m.calcOrder,
      sortOrder: i + 1,
      active: true,
      sourceType: m.indicator?.source ?? null,
      attributeKey: m.indicator?.attributeKey ?? null,
      formula: m.indicator?.formula ?? null,
      description: null,
      options,
    };
  });

  const lastGradeRow = 26;
  const gradeCount = num(rate, 'C6');
  // the "30%" literal inside ToRate!H is not in a cell of its own; the top grade's step (H6) equals it
  const stepRate = num(rate, 'H6');
  // the site name is a literal inside the ToRate!AB6 COUNTIFS formula
  const splitFormula = String((rate.getCell('AB6').value as { formula?: string } | null)?.formula ?? '');
  const splitUnit = /"([^"]+)"\)\s*$/.exec(splitFormula)?.[1] ?? '';
  const parameters: ParameterDef[] = [
    { code: 'total_point', name: 'Total points', value: String(num(ind, 'I74')), type: 'number', usedBy: 'Factor tree (root points); total %', description: 'Indicators!I74 — maximum score of the model', active: true },
    { code: 'grade_count', name: 'Number of grades', value: String(gradeCount), type: 'integer', usedBy: 'Formulas: score_min', description: 'Typed as "20" inside ToRate!E — top grade number', active: true },
    { code: 'salary_step_rate', name: 'Salary step rate (top grade)', value: String(stepRate), type: 'percent', usedBy: 'Formulas: step_pct', description: 'Typed as "30%" inside ToRate!H — step between the two top grades; lower grades scale down proportionally', active: true },
    { code: 'inflation_rate', name: 'Inflation', value: String(num(rate, 'C2')), type: 'percent', usedBy: 'Formulas: increase_pct', description: 'ToRate!C2 — added to every grade step', active: true },
    { code: 'min_wage', name: 'Minimum wage', value: String(num(rate, 'G2')), type: 'number', usedBy: 'Formulas: salary_min', description: 'ToRate!G2 — salary of grade 0', active: true },
    { code: 'report_split_unit', name: 'Site split for the grade × category report', value: splitUnit, type: 'text', usedBy: 'Reports: grade × category', description: 'ToRate!O:AM — level-1 structure reported separately', active: true },
  ];

  const model: ModelDefinition = {
    name: 'Grading Model v1 (Excel Rev1)',
    gradeMethod: 'FORMULA',
    salaryMethod: 'FORMULA',
    factors,
    parameters,
    formulas: LEGACY_FORMULAS.map((f, i) => ({ ...f, sortOrder: i + 1 })),
    gradeBoundaries: [],
    salaryRanges: [],
  };

  // ---- positions and Excel's cached results --------------------------------------------------
  const positions: LegacyPosition[] = [];
  const rows: LegacyExpected['rows'] = new Map();
  const n = (addr: string) => {
    const v = cellValue(calc, addr);
    return typeof v === 'number' ? v : NaN;
  };
  for (let r = FIRST_ROW; r <= calc.rowCount; r++) {
    const pcode = cellValue(calc, `C${r}`);
    if (pcode === null || pcode === '') continue;
    const c = (col: string) => cellValue(calc, `${col}${r}`);
    const answers: Record<string, string | null> = {};
    const coefficients: Record<string, number> = {}, pct: Record<string, number> = {}, points: Record<string, number> = {};
    for (const m of FACTOR_MAP) {
      if (m.indicator) {
        coefficients[m.code] = n(`${m.indicator.coefResultCol}${r}`);
        if (m.indicator.answerCol) {
          const a = c(m.indicator.answerCol);
          answers[m.code] = a === null ? null : String(a);
        }
      } else {
        if (m.pctCol) pct[m.code] = n(`${m.pctCol}${r}`);
        if (m.pointsCol) points[m.code] = n(`${m.pointsCol}${r}`);
      }
    }
    const mMin = c('CP'), mMax = c('CR');
    positions.push({
      rowNo: Number(c('B')) || positions.length + 1,
      pcode: String(pcode),
      unit1Name: unitName(c('D')), unit1Type: text(c('E')), unit2Name: unitName(c('F')), unit2Type: text(c('G')),
      unit3Name: unitName(c('H')), unit3Type: text(c('I')),
      title: text(c('J')), titleDetail: text(c('K')),
      categoryL1: text(c('L')), categoryL2: text(c('M')), positionCategory: text(c('N')),
      jobFamilyGroup: text(c('O')), jobFamily: text(c('P')),
      answers,
      marketMin: typeof mMin === 'number' ? mMin : null,
      marketMax: typeof mMax === 'number' ? mMax : null,
      headcount: Number(c('CT')) || 0,
      currentBudget: Number(c('CU')) || 0,
    });
    rows.set(String(pcode), {
      coefficients, pct, points,
      total: n(`CI${r}`), totalPct: n(`CJ${r}`), grade: n(`CK${r}`),
      salaryMin: n(`CL${r}`), salaryMid: n(`CM${r}`), salaryMax: n(`CN${r}`),
    });
  }

  const groupPoints: Record<string, number> = {};
  const names = new Map<string, string>();
  for (const d of ((wb.definedNames as unknown as { model: { name: string; ranges: string[] }[] }).model ?? [])) names.set(d.name, d.ranges[0] ?? '');
  for (const m of FACTOR_MAP) {
    if (!m.pointsName) continue;
    const ref = names.get(m.pointsName);
    if (!ref) throw new Error(`Named range ${m.pointsName} not found`);
    groupPoints[m.code] = num(ind, ref.split('!')[1].replace(/\$/g, ''));
  }

  const colOf: Record<string, string> = { score_width: 'D', score_min: 'E', score_mid: 'F', score_max: 'G', step_pct: 'H', increase_pct: 'I', salary_gap: 'J', salary_min: 'K', salary_mid: 'L', salary_max: 'M' };
  const gradeTable: LegacyExpected['gradeTable'] = [];
  for (let r = 6; r <= lastGradeRow; r++) {
    const values: Record<string, number> = {};
    for (const [code, col] of Object.entries(colOf)) values[code] = num(rate, `${col}${r}`);
    gradeTable.push({ grade: num(rate, `C${r}`), values });
  }

  const distribution: LegacyExpected['distribution'] = [];
  const colLetter = (i: number) => rate.getColumn(i).letter;
  for (const [site, from, to] of [['other', 15, 26], ['split', 28, 39]] as const) {
    for (let ci = from; ci <= to; ci++) {
      const category = text(cellValue(rate, `${colLetter(ci)}5`));
      for (let r = 6; r <= lastGradeRow; r++) {
        distribution.push({ site, grade: num(rate, `C${r}`), category, count: num(rate, `${colLetter(ci)}${r}`) });
      }
    }
  }

  const budget: LegacyExpected['budget'] = [];
  let br = 6;
  for (; text(cellValue(bud, `B${br}`)) !== 'Cəmi' && br < 200; br++) {
    budget.push({
      unit: text(cellValue(bud, `B${br}`)), headcount: num(bud, `C${br}`), current: num(bud, `D${br}`),
      min: num(bud, `E${br}`), mid: num(bud, `F${br}`), max: num(bud, `G${br}`),
      growthMin: num(bud, `H${br}`), growthMid: num(bud, `I${br}`), growthMax: num(bud, `J${br}`),
    });
  }
  const budgetTotal = { headcount: num(bud, `C${br}`), current: num(bud, `D${br}`), min: num(bud, `E${br}`), mid: num(bud, `F${br}`), max: num(bud, `G${br}`) };

  return { model, positions, expected: { rows, groupPoints, gradeTable, budget, budgetTotal, distribution, splitUnit } };
}
