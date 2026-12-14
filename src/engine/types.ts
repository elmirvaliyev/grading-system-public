export type SourceType = 'ANSWER' | 'ATTRIBUTE' | 'FORMULA';
export type GradeMethod = 'FORMULA' | 'FIXED';
export type SalaryMethod = 'FORMULA' | 'MANUAL';

export interface OptionDef {
  label: string;
  coefficient: number;
  group?: string | null;
  description?: string | null;
  sortOrder: number;
  active: boolean;
}

export interface FactorDef {
  code: string;
  name: string;
  parentCode: string | null;
  kind: 'GROUP' | 'INDICATOR';
  weight: number;
  /** order in which siblings are added up (reproduces Excel operand order) */
  calcOrder: number;
  /** display order */
  sortOrder: number;
  active: boolean;
  sourceType?: SourceType | null;
  /** position attribute read by ATTRIBUTE indicators */
  attributeKey?: string | null;
  /** expression used by FORMULA indicators */
  formula?: string | null;
  description?: string | null;
  options: OptionDef[];
}

export interface ParameterDef {
  code: string;
  name: string;
  value: string;
  type: 'number' | 'percent' | 'integer' | 'text';
  usedBy?: string | null;
  description?: string | null;
  active: boolean;
}

export interface FormulaDef {
  code: string;
  name: string;
  expression: string;
  sortOrder: number;
  description?: string | null;
}

export interface ModelDefinition {
  id?: number;
  name: string;
  gradeMethod: GradeMethod;
  salaryMethod: SalaryMethod;
  factors: FactorDef[];
  parameters: ParameterDef[];
  formulas: FormulaDef[];
  gradeBoundaries: { grade: number; minScore: number }[];
  salaryRanges: { grade: number; min: number; mid: number; max: number }[];
}

/** Position attributes the rules may read (ATTRIBUTE indicators and FORMULA expressions). */
export const POSITION_ATTRIBUTES = [
  'unit1_name', 'unit1_type', 'unit2_name', 'unit2_type', 'unit3_name', 'unit3_type',
  'category_l1', 'category_l2', 'position_category', 'job_family_group', 'job_family',
] as const;
export type PositionAttribute = (typeof POSITION_ATTRIBUTES)[number];

export interface PositionInput {
  key: string;
  attributes: Record<PositionAttribute, string>;
  answers: Record<string, string | null | undefined>;
  headcount: number;
  currentBudget: number;
}

export interface BreakdownNode {
  code: string;
  name: string;
  kind: 'GROUP' | 'INDICATOR';
  weight: number;
  /** maximum points of the node = parent points x weight */
  maxPoints: number;
  /** achieved share 0..1 */
  pct: number;
  points: number;
  children?: BreakdownNode[];
  // indicators only
  source?: SourceType;
  value?: string | null;
  coefficient?: number;
  /** false when the value was not found in the option list (scores 0, like Excel IFNA) */
  matched?: boolean;
  note?: string;
}

export interface GradeRow {
  grade: number;
  /** every formula column, by code */
  values: Record<string, number | null>;
  scoreMin: number | null;
  salaryMin: number | null;
  salaryMid: number | null;
  salaryMax: number | null;
}

export interface PositionResult {
  key: string;
  total: number;
  pct: number;
  grade: number | null;
  salaryMin: number | null;
  salaryMid: number | null;
  salaryMax: number | null;
  breakdown: BreakdownNode;
  warnings: string[];
}

export interface PopulationResult {
  maxScore: number;
  gradeTable: GradeRow[];
  results: PositionResult[];
  errors: string[];
}

export interface BudgetRow {
  unit: string;
  positions: number;
  headcount: number;
  current: number;
  min: number;
  mid: number;
  max: number;
  growthMin: number | null;
  growthMid: number | null;
  growthMax: number | null;
}
