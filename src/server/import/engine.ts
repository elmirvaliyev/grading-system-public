// Controlled Excel import: read → map columns → validate → preview → confirm → save.
// One engine for every kind of master data. Dependencies are validated, never created on the fly:
// a position whose unit does not exist, or an employee whose position does not exist, is an error
// (import the units first, then the positions, then the employees).
//
// Excel is only a carrier of data here. Cell VALUES are read (for a formula cell, the value Excel
// last displayed); formulas themselves are never interpreted, and nothing that is imported can
// change the grading methodology: rules, weights, options and model versions are managed only in
// the Admin Panel. Scores, grades and salary ranges are always recalculated by the system.

import ExcelJS from 'exceljs';
import { db, dec, type Tx } from '../db';
import { plain } from '../excel/legacy-workbook';
import { getActiveVersion, loadModel, RuleError } from '../model-repo';
import { recalculateActive } from '../evaluation';
import { getActivePeriod } from '../periods';
import { audit, type AuditUser } from '../audit';
import { az } from '@/i18n/az';
import { jobRefProblem, lockJobRefs, lookupType, resolveLookup, SYSTEM_LOOKUPS } from '@/core/lookups';
import { fold } from '@/engine/expression';
import { attributeMatcher } from '@/core/model-match';
import { fullNameOf } from '@/core/employees';
import { loadRefs, matchRefText, refKey } from '@/core/reference-rules';
import { checkUnitChain } from '@/core/position-rules';
import { checkPlacement, lockStructure } from '@/core/structure-rules';
import { issuePcode, loadCodingContext, peekNext, prefixFor, problemText } from '@/core/position-codes';

type Client = Tx | typeof db;

export const IMPORT_TYPES = ['units', 'positions', 'headcount', 'assessments', 'employees', 'assignments', 'jobFamilies', 'jobCategories', 'lookups'] as const;
export type ImportType = (typeof IMPORT_TYPES)[number];
export const isImportType = (v: unknown): v is ImportType => (IMPORT_TYPES as readonly string[]).includes(String(v));
export const MODES = ['SKIP', 'UPDATE', 'UPDATE_ONLY', 'CREATE_ONLY'] as const;
export type ImportMode = (typeof MODES)[number];
export const isMode = (v: unknown): v is ImportMode => (MODES as readonly string[]).includes(String(v));
/** Permission resource of one import type; its parent module is "import". */
export const importRes = (type: string) => `import:${type}`;

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 5000;
const MAX_COLS = 200;

/** [name, description] — English texts, translated in the UI. */
export const TYPE_LABELS: Record<ImportType, [string, string]> = {
  positions: ['Positions', 'Position master data: structure, category, job family, headcount and budget'],
  units: ['Organisational units', 'Structure units with their type, level and parent unit'],
  headcount: ['Headcount, budget and market salary', 'Updates the headcount, current budget and market salary of existing positions'],
  assessments: ['Evaluation answers', 'Answers to the indicators of the active model; scores are always calculated by the system'],
  employees: ['Employees', 'Employee master data; the position (Pcode) must already exist — it becomes the current assignment'],
  assignments: ['Employee assignments', 'Employment history: employee number, position, start and end date'],
  jobFamilies: ['Job families', 'Job family master: grading key (fixed once created), Azerbaijani and English names, group, code'],
  jobCategories: ['Job categories', 'Position category master: grading key (fixed once created), Azerbaijani and English names, code'],
  lookups: ['Lookup values', 'Values of an existing reference list (gender, status, employment type …)'],
};
/** Types whose data is part of the grading calculation: confirming them recalculates the active model. */
export const GRADING_IMPORT_TYPES: ImportType[] = ['positions', 'units', 'headcount', 'assessments'];
/** File names of the downloadable templates. */
export const TEMPLATE_FILES: Record<ImportType, string> = {
  units: 'Structure_Import_Template.xlsx', positions: 'Position_Import_Template.xlsx', headcount: 'Headcount_Budget_Import_Template.xlsx',
  assessments: 'Grading_Answers_Import_Template.xlsx', employees: 'Employee_Import_Template.xlsx', assignments: 'Employee_Assignment_Import_Template.xlsx',
  jobFamilies: 'Job_Family_Import_Template.xlsx', jobCategories: 'Job_Category_Import_Template.xlsx', lookups: 'Lookup_Value_Import_Template.xlsx',
};
export const MODE_LABELS: Record<ImportMode, [string, string]> = {
  SKIP: ['Create new, skip existing', 'Records that already exist are left exactly as they are.'],
  UPDATE: ['Create new and update existing', 'Existing records are updated from the file; empty cells never erase a stored value.'],
  UPDATE_ONLY: ['Update existing only', 'Nothing new is created; rows without a matching record are skipped.'],
  CREATE_ONLY: ['Create only', 'Only new records are accepted; a row for a record that already exists is an error.'],
};

/** Machine-readable error codes of the validation report (ImportRowError.errorCode). */
export const ERROR_CODES: [prefix: string, code: string][] = [
  ['Required field', 'REQUIRED'], ['Must be a whole number', 'INVALID_NUMBER'], ['Must be a number', 'INVALID_NUMBER'], ['Not a valid date', 'INVALID_DATE'],
  ['Not a valid e-mail', 'INVALID_EMAIL'], ['Duplicate record in the file', 'DUPLICATE_IN_FILE'], ['Already exists', 'ALREADY_EXISTS'],
  ['Parent unit', 'PARENT_NOT_FOUND'], ['Organisational unit not found', 'UNIT_NOT_FOUND'], ['Organisational unit name is ambiguous', 'UNIT_AMBIGUOUS'],
  ['Organisational unit is inactive', 'UNIT_INACTIVE'], ['Organisational unit belongs to another company', 'UNIT_OTHER_COMPANY'], ['The structure levels do not form one chain', 'UNIT_CHAIN_INVALID'],
  // B4.2: grading keys of job families / categories
  ['The grading key of an existing entry cannot be changed', 'IMMUTABLE_KEY'], ['Another entry already has this grading key', 'DUPLICATE_KEY'], ['Another entry already uses this name or code', 'DUPLICATE_KEY'],
  ['The name matches more than one entry', 'VALUE_AMBIGUOUS'], ['Another row of the file already uses', 'DUPLICATE_IN_FILE'], ['No option in the active model', 'NOT_IN_MODEL'],
  // B4.1: existing lookup entries only (src/core/reference-rules.ts)
  ['Job family not found', 'JOB_FAMILY_NOT_FOUND'], ['Job category not found', 'JOB_CATEGORY_NOT_FOUND'], ['Organisational unit type not found', 'UNIT_TYPE_NOT_FOUND'],
  ['The job family text matches more than one', 'VALUE_AMBIGUOUS'], ['The job category text matches more than one', 'VALUE_AMBIGUOUS'], ['The organisational unit type text matches more than one', 'VALUE_AMBIGUOUS'],
  ['The job family is inactive', 'VALUE_INACTIVE'], ['The job category is inactive', 'VALUE_INACTIVE'], ['The organisational unit type is inactive', 'VALUE_INACTIVE'],
  // B3.1: moving a unit (src/core/structure-rules.ts)
  ['The parent unit or level cannot change: this unit or a unit below it is coded', 'UNIT_CODED'], ['The parent unit or level cannot change', 'UNIT_HAS_DEPENDANTS'], ['The parent unit cannot change', 'UNIT_ACCESS_CHANGE'], ['A unit cannot be placed below itself', 'UNIT_CIRCULAR'],
  ['The unit has sub-units on this level', 'UNIT_CHILD_LEVEL'], ['A unit can be moved only below a unit that already exists', 'PARENT_NOT_FOUND'], ['The parent must be a unit of a higher level', 'PARENT_LEVEL'],
  ['The parent unit belongs to another company', 'UNIT_OTHER_COMPANY'], ['The parent unit was not found', 'PARENT_NOT_FOUND'],
  // B4.5: automatic PCODE and the external key
  ['Automatic PCODE is not', 'PCODE_NOT_AVAILABLE'], ['No PCODE can be issued', 'PCODE_NOT_AVAILABLE'], ['The position numbers of the prefix', 'PCODE_LIMIT'], ['A new position gets its Pcode automatically', 'PCODE_NOT_ALLOWED'],
  ['Without an external key this row', 'ROW_AMBIGUOUS'], ['No external key', 'NO_EXTERNAL_KEY'], ['This external key', 'EXTERNAL_KEY_CONFLICT'], ['The external key', 'EXTERNAL_KEY_CONFLICT'],
  ['Position not found', 'POSITION_NOT_FOUND'], ['The position is inactive', 'POSITION_INACTIVE'], ['Employee not found', 'EMPLOYEE_NOT_FOUND'],
  ['Unknown value', 'LOOKUP_UNKNOWN'], ['Value is no longer in use', 'LOOKUP_INACTIVE'], ['Lookup list not found', 'LIST_NOT_FOUND'],
  ['Not one of the options', 'INVALID_OPTION'], ['Level must be', 'INVALID_VALUE'], ['Another entry already has this code', 'DUPLICATE_KEY'], ['The code of an existing entry cannot be changed', 'IMMUTABLE_CODE'],
];
export const errorCode = (reason: string, level: 'error' | 'warning') => ERROR_CODES.find(([p]) => reason.startsWith(p))?.[1] ?? (level === 'warning' ? 'WARNING' : 'INVALID_VALUE');

export interface FieldDef { key: string; label: string; required?: boolean; kind?: 'text' | 'int' | 'number' | 'date' | 'bool' | 'lookup'; lookup?: string; aliases?: string[]; scored?: boolean }

/** The code of an EXISTING position (headcount, evaluations): required. */
const PCODE_KEY: FieldDef = { key: 'pcode', label: 'Pcode (unique)', required: true, aliases: ['pcode', 'kod', 'vəzifə kodu', 'position code'] };
const POSITION_FIELDS: FieldDef[] = [
  // B4.5: a new position gets its Pcode automatically, so the column only finds existing positions;
  // the external key finds a position created by an earlier import of the same file
  { key: 'pcode', label: 'Pcode (existing positions)', aliases: ['pcode', 'kod', 'vəzifə kodu', 'position code', 'Pcode (unique)', az['Pcode (unique)'] ?? ''].filter(Boolean) },
  { key: 'externalRef', label: 'External key', aliases: ['external key', 'external id', 'external ref', 'xarici açar', 'xarici id', 'xarici istinad açarı'] },
  { key: 'title', label: 'Position title', required: true, aliases: ['position', 'position name', 'title', 'vəzifə', 'vəzifə adı'] },
  { key: 'titleDetail', label: 'Detailed title', aliases: ['position (detailed)'] },
  { key: 'titleEn', label: 'Position title (EN)', aliases: ['title (en)', 'name (en)'] },
  { key: 'approvedHeadcount', label: 'Approved headcount', kind: 'int', aliases: ['approved headcount', 'təsdiqlənmiş ştat'] },
  { key: 'unitCode', label: 'Organisational unit code', aliases: ['unit code', 'struktur kodu', 'organisational unit code', 'organizational unit code'] },
  { key: 'unit1Name', label: 'Structure 1 — name', aliases: ['unit 1', 'struktur', 'struktur 1', 'organisational unit', 'departament'] },
  { key: 'unit1Type', label: 'Structure 1 — type', scored: true, aliases: ['unit 1 type', 'struktur 1 növ'] },
  { key: 'unit2Name', label: 'Structure 2 — name', aliases: ['unit 2', 'struktur 2', 'şöbə'] },
  { key: 'unit2Type', label: 'Structure 2 — type', scored: true, aliases: ['unit 2 type', 'struktur 2 növ'] },
  { key: 'unit3Name', label: 'Structure 3 — name', aliases: ['unit 3', 'struktur 3', 'bölmə'] },
  { key: 'unit3Type', label: 'Structure 3 — type', scored: true, aliases: ['unit 3 type', 'struktur 3 növ'] },
  { key: 'categoryL1', label: 'Category — level 1', aliases: ['category 1'] },
  { key: 'categoryL2', label: 'Category — level 2', aliases: ['category 2'] },
  { key: 'positionCategory', label: 'Position category (scored)', scored: true, aliases: ['position category', 'vəzifə kateqoriyası', 'kateqoriya'] },
  { key: 'jobFamilyGroup', label: 'Job family group' },
  { key: 'jobFamily', label: 'Job family (scored)', scored: true, aliases: ['job family', 'iş ailəsi'] },
  { key: 'headcount', label: 'Headcount', kind: 'int', aliases: ['işçi sayı'] },
  { key: 'currentBudget', label: 'Current monthly budget (all employees)', kind: 'number', aliases: ['current budget', 'cari büdcə'] },
  { key: 'marketMin', label: 'Market salary — min', kind: 'number', aliases: ['market min'] },
  { key: 'marketMax', label: 'Market salary — max', kind: 'number', aliases: ['market max'] },
];
const UNIT_FIELDS: FieldDef[] = [
  { key: 'code', label: 'Unit code', aliases: ['code', 'kod', 'unit code', 'struktur kodu'] },
  { key: 'name', label: 'Name', required: true, aliases: ['unit', 'unit name', 'struktur vahidi', 'struktur'] },
  { key: 'type', label: 'Type', required: true, scored: true, aliases: ['unit type'] },
  { key: 'level', label: 'Level', required: true, kind: 'int' },
  { key: 'parentName', label: 'Parent unit', aliases: ['parent', 'parent name'] },
  { key: 'parentCode', label: 'Parent unit code', aliases: ['parent code', 'ana struktur kodu'] },
  { key: 'nameEn', label: 'Name (EN)', aliases: ['name en'] },
];
const HEADCOUNT_FIELDS: FieldDef[] = [PCODE_KEY, ...POSITION_FIELDS.filter((f) => ['headcount', 'currentBudget', 'marketMin', 'marketMax'].includes(f.key))];
const ANSWER = 'a:';
const EMPLOYEE_FIELDS: FieldDef[] = [
  { key: 'employeeNo', label: 'Employee number', required: true, aliases: ['employee no', 'employee id', 'tabel nömrəsi', 'işçi nömrəsi'] },
  { key: 'lastName', label: 'Last name', required: true, aliases: ['soyad', 'surname'] },
  { key: 'firstName', label: 'First name', required: true, aliases: ['ad', 'name'] },
  { key: 'middleName', label: 'Middle name', aliases: ['ata adı', 'patronymic'] },
  { key: 'birthDate', label: 'Birth date', kind: 'date', aliases: ['doğum tarixi', 'date of birth'] },
  { key: 'gender', label: 'Gender', kind: 'lookup', lookup: SYSTEM_LOOKUPS.GENDER, aliases: ['cins', 'cinsi'] },
  { key: 'email', label: 'E-mail', aliases: ['email', 'e-poçt'] },
  { key: 'phone', label: 'Phone', aliases: ['telefon'] },
  { key: 'status', label: 'Employee status', kind: 'lookup', lookup: SYSTEM_LOOKUPS.EMPLOYEE_STATUS, aliases: ['status'] },
  { key: 'hireDate', label: 'Hire date', kind: 'date', aliases: ['işə qəbul tarixi'] },
  { key: 'terminationDate', label: 'Termination date', kind: 'date', aliases: ['işdən çıxma tarixi'] },
  { key: 'terminationReason', label: 'Termination reason', kind: 'lookup', lookup: SYSTEM_LOOKUPS.TERMINATION_REASON },
  { key: 'pcode', label: 'Position code (Pcode)', aliases: ['pcode', 'vəzifə kodu', 'position code'] },
  { key: 'employmentType', label: 'Employment type', kind: 'lookup', lookup: SYSTEM_LOOKUPS.EMPLOYMENT_TYPE },
  { key: 'assignmentStart', label: 'Assignment start date', kind: 'date' },
];
const ASSIGNMENT_FIELDS: FieldDef[] = [
  EMPLOYEE_FIELDS[0],
  { key: 'pcode', label: 'Position code (Pcode)', required: true, aliases: ['pcode', 'vəzifə kodu', 'position code'] },
  { key: 'startDate', label: 'Start date', required: true, kind: 'date', aliases: ['başlama tarixi'] },
  { key: 'endDate', label: 'End date', kind: 'date', aliases: ['bitmə tarixi'] },
  { key: 'employmentType', label: 'Employment type', kind: 'lookup', lookup: SYSTEM_LOOKUPS.EMPLOYMENT_TYPE },
  { key: 'isPrimary', label: 'Primary assignment', kind: 'bool', aliases: ['primary', 'əsas'] },
];
// B4.2: the grading key is its own column (optional; a new entry without it takes the AZ name);
// the earlier column titles still map to the AZ name, so existing files keep working
const JOB_FAMILY_FIELDS: FieldDef[] = [
  { key: 'nameAz', label: 'Name (AZ)', required: true, aliases: ['job family (az, scored text)', 'job family', 'iş ailəsi', 'name (az)', 'ad (az)'] },
  { key: 'gradingKey', label: 'Grading key', aliases: ['grading key', 'hesablama açarı'] },
  { key: 'code', label: 'Code', aliases: ['code', 'kod'] },
  { key: 'nameEn', label: 'Name (EN)', aliases: ['name en', 'ad (en)'] },
  { key: 'groupName', label: 'Job family group', aliases: ['group', 'iş ailəsi qrupu'] },
  { key: 'active', label: 'Active', kind: 'bool', aliases: ['aktiv'] },
];
const JOB_CATEGORY_FIELDS: FieldDef[] = [
  { key: 'nameAz', label: 'Name (AZ)', required: true, aliases: ['position category (az, scored text)', 'position category', 'vəzifə kateqoriyası', 'name (az)', 'ad (az)'] },
  { key: 'gradingKey', label: 'Grading key', aliases: ['grading key', 'hesablama açarı'] },
  { key: 'code', label: 'Code', aliases: ['code', 'kod'] },
  { key: 'nameEn', label: 'Name (EN)', aliases: ['name en', 'ad (en)'] },
  { key: 'active', label: 'Active', kind: 'bool', aliases: ['aktiv'] },
];
const LOOKUP_FIELDS: FieldDef[] = [
  { key: 'listCode', label: 'List code', required: true, aliases: ['list', 'siyahı kodu'] },
  { key: 'code', label: 'Value code', required: true, aliases: ['code', 'kod'] },
  { key: 'labelAz', label: 'Label (AZ)', required: true, aliases: ['az', 'ad (az)'] },
  { key: 'labelEn', label: 'Label (EN)', required: true, aliases: ['en', 'ad (en)'] },
  { key: 'sortOrder', label: 'Order', kind: 'int', aliases: ['sort order', 'sıra'] },
  { key: 'active', label: 'Active', kind: 'bool', aliases: ['aktiv'] },
  { key: 'parentCode', label: 'Parent value code', aliases: ['parent', 'parent code'] },
];

/** The system fields of an import type. Evaluation answers follow the indicators of the active model. */
export async function fieldsFor(type: ImportType, tx: Client = db): Promise<FieldDef[]> {
  if (type === 'positions') return POSITION_FIELDS;
  if (type === 'units') return UNIT_FIELDS;
  if (type === 'headcount') return HEADCOUNT_FIELDS;
  if (type === 'employees') return EMPLOYEE_FIELDS;
  if (type === 'assignments') return ASSIGNMENT_FIELDS;
  if (type === 'lookups') return LOOKUP_FIELDS;
  if (type === 'jobFamilies') return JOB_FAMILY_FIELDS;
  if (type === 'jobCategories') return JOB_CATEGORY_FIELDS;
  const version = await getActivePeriod(tx).then((p) => (p?.modelVersionId ? { id: p.modelVersionId } : null));
  if (!version) throw new RuleError('There is no active evaluation period to import answers into. An administrator starts one on the Evaluation periods page.');
  const model = await loadModel(version.id, tx);
  return [PCODE_KEY, ...model.factors.filter((f) => f.kind === 'INDICATOR' && f.sourceType === 'ANSWER' && f.active).map((f) => ({ key: ANSWER + f.code, label: f.name, aliases: [f.code] }))];
}

// ---------------------------------------------------------------- reading the file

export interface Sheet { headers: string[]; rows: { n: number; c: string[] }[] }
const cellText = (v: ExcelJS.CellValue): string => {
  const p = plain(v);
  return p === null || p === undefined ? '' : String(p).replace(/\u00a0/g, ' ').trim();
};

/** First worksheet (or "Assessments" when present): row 1 is the header, the rest are data. */
export async function readSheet(data: ArrayBuffer): Promise<Sheet> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(data); } catch { throw new RuleError('The file could not be read. Save it as an Excel workbook (.xlsx) and try again.'); }
  const ws = wb.getWorksheet('Assessments') ?? wb.worksheets[0];
  if (!ws) throw new RuleError('The file has no worksheets.');
  const headers: string[] = [];
  ws.getRow(1).eachCell({ includeEmpty: true }, (c, col) => { if (col <= MAX_COLS) headers[col - 1] = cellText(c.value); });
  for (let i = 0; i < headers.length; i++) headers[i] = headers[i] ?? '';
  while (headers.length && !headers[headers.length - 1]) headers.pop();
  if (!headers.some(Boolean)) throw new RuleError('The first row of the sheet must contain the column titles.');
  const rows: Sheet['rows'] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const c = headers.map((_, i) => cellText(row.getCell(i + 1).value));
    if (c.some(Boolean)) rows.push({ n: r, c });
    if (rows.length > MAX_ROWS) throw new RuleError('The file has more than 5000 data rows. Split it into smaller files.');
  }
  if (!rows.length) throw new RuleError('The file has no data rows.');
  return { headers, rows };
}

const norm = (s: string) => s.toLowerCase().replace(/[\s\-—–_:()./]+/g, ' ').trim();

/** Maps system fields to columns by their titles (English, Azerbaijani, aliases, or a mapping saved earlier). */
export function autoMap(headers: string[], fields: FieldDef[], saved: Record<string, string> = {}): Record<string, number> {
  const index = new Map<string, number>();
  headers.forEach((h, i) => { if (h && !index.has(norm(h))) index.set(norm(h), i); });
  const taken = new Set<number>();
  const mapping: Record<string, number> = {};
  for (const f of fields) {
    const names = [saved[f.key], f.label, az[f.label], f.key.replace(ANSWER, ''), ...(f.aliases ?? [])].filter((x): x is string => !!x);
    for (const name of names) {
      const col = index.get(norm(name));
      if (col !== undefined && !taken.has(col)) { mapping[f.key] = col; taken.add(col); break; }
    }
  }
  return mapping;
}

// ---------------------------------------------------------------- validation

export interface Issue { row: number; field: string; value: string; reason: string; level: 'error' | 'warning'; code?: string }
export interface PlanItem { row: number; key: string; action: 'create' | 'update' | 'skip' | 'error'; values: Record<string, string>; note?: string; ref?: unknown }
export interface Plan {
  fields: FieldDef[];
  items: PlanItem[];
  issues: Issue[];
  counts: { read: number; create: number; update: number; skip: number; error: number };
  /** columns of the file that are not used */
  unmatched: string[];
  /** required system fields without a column */
  missing: FieldDef[];
  versionId: number | null;
  /** the active evaluation period the answers of the import belong to */
  periodId: number | null;
}
export interface PlanInput { type: ImportType; mode: ImportMode; allowScored: boolean; mapping: Record<string, number>; sheet: Sheet; companyId?: number }

/** 2026-03-01, 01.03.2026 or an Excel date cell (read as an ISO timestamp). */
export function parseDate(s: string): Date | null {
  const t = s.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(T.*)?$/.exec(t);
  const iso = m ? `${m[1]}-${m[2]}-${m[3]}` : (m = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(t)) ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? null : d;
}
const parseBool = (s: string): boolean | null => {
  const t = s.trim().toLocaleLowerCase('az');
  if (['1', 'yes', 'true', 'bəli', 'hə', 'aktiv', 'active', 'x'].includes(t)) return true;
  if (['0', 'no', 'false', 'xeyr', 'yox', 'passiv', 'inactive'].includes(t)) return false;
  return null;
};
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function parseNum(s: string): number | null {
  let t = s.replace(/\s/g, '');
  if (t.includes(',') && t.includes('.')) t = t.replace(/,/g, '');
  else t = t.replace(',', '.');
  const n = Number(t);
  return t !== '' && Number.isFinite(n) ? n : null;
}

/** Works out what would happen to every row. Nothing is written. */
export async function buildPlan(input: PlanInput, tx: Client = db): Promise<Plan> {
  const { type, mode, allowScored, mapping, sheet } = input;
  const companyId = input.companyId ?? 1;
  const fields = await fieldsFor(type, tx);
  // answers and the scoring hints follow the ACTIVE evaluation period and its methodology version
  const period = await getActivePeriod(tx, companyId);
  const version = period?.modelVersionId ? { id: period.modelVersionId } : null;
  const issues: Issue[] = [];
  const items: PlanItem[] = [];
  const used = new Set(Object.values(mapping));
  const plan: Plan = {
    fields, items, issues, versionId: version?.id ?? null, periodId: period?.id ?? null,
    counts: { read: sheet.rows.length, create: 0, update: 0, skip: 0, error: 0 },
    unmatched: sheet.headers.filter((h, i) => h && !used.has(i)),
    missing: fields.filter((f) => f.required && mapping[f.key] === undefined),
  };
  if (plan.missing.length) return plan;

  const label = (key: string) => fields.find((f) => f.key === key)?.label ?? key;
  const seen = new Set<string>();

  // look-ups, loaded once
  const positions = type === 'units' || type === 'lookups' ? [] : await tx.position.findMany({ include: { unit1: true, unit2: true, unit3: true, _count: { select: { assessments: true } } } });
  const byPcode = new Map(positions.map((p) => [p.pcode, p]));
  const byExternal = new Map(positions.filter((p) => p.companyId === companyId && p.externalRef).map((p) => [p.externalRef!, p]));
  // B4.5: the PCODE preview of new rows — per full prefix, in the order of the rows in the file; reserves nothing
  const coding = type === 'positions' ? await loadCodingContext(tx, companyId) : null;
  const nextInPrefix = new Map<string, { code: string } | { reason: string }>();
  const keylessInFile = new Map<string, number>();
  const model = version && (type === 'positions' || type === 'assessments') ? await loadModel(version.id, tx) : null;
  // how the active model scores a value: the engine's own index and comparison (src/core/model-match.ts)
  const matchers = { position_category: attributeMatcher(type === 'positions' ? model : null, 'position_category'), job_family: attributeMatcher(type === 'positions' ? model : null, 'job_family') } as Record<string, (v: string) => { kind: string }>;
  const ATTRIBUTE_OF: Record<string, string> = { positionCategory: 'position_category', jobFamily: 'job_family' };
  const answered = type === 'assessments' && version
    ? new Set((await tx.assessment.findMany({ where: { periodId: period!.id, inputs: { some: {} } }, select: { positionId: true } })).map((a) => a.positionId)) : new Set<number>();
  // units are needed to check the structure of positions — they are never created by a position import
  const allUnits = type === 'positions' ? await tx.orgUnit.findMany({ where: { companyId, deletedAt: null } }) : [];
  const unitByCode = new Map(allUnits.filter((u) => u.code).map((u) => [u.code!.toLowerCase(), u]));
  const unitMap = new Map(allUnits.map((u) => [u.id, u]));
  // job families, categories and unit types: matched to the company's EXISTING entries only (B4.1,
  // src/core/reference-rules.ts); they are created on the Lookups page or by their own import types
  const familyRows = type === 'positions' ? await loadRefs(tx, 'family', companyId) : [];
  const categoryRows = type === 'positions' ? await loadRefs(tx, 'category', companyId) : [];
  const unitTypeRows = type === 'units' ? await loadRefs(tx, 'unitType', companyId) : [];
  const jobRefs = type === 'jobFamilies' ? await tx.jobFamily.findMany({ where: { companyId } }) : type === 'jobCategories' ? await tx.jobCategory.findMany({ where: { companyId } }) : [];
  const findUnit = (name: string, unitType: string, level: number, parentId: number | null): { id: number } | 'missing' | 'ambiguous' => {
    const hit = allUnits.filter((u) => u.level === level && u.parentId === parentId && u.name === name && (!unitType || u.type === unitType));
    return hit.length === 1 ? hit[0] : hit.length ? 'ambiguous' : 'missing';
  };
  const employees = type === 'employees' || type === 'assignments'
    ? await tx.employee.findMany({ where: { companyId, deletedAt: null }, include: { assignments: { where: { status: 'ACTIVE', isPrimary: true } } } }) : [];
  const byEmployeeNo = new Map(employees.map((e) => [e.employeeNo, e]));
  const existingAssignments = type === 'assignments' ? await tx.employeeAssignment.findMany({ where: { companyId }, select: { employeeId: true, positionId: true, startDate: true } }) : [];
  const lookupList = type === 'lookups' && mapping.listCode !== undefined ? new Map<string, Awaited<ReturnType<typeof lookupType>>>() : null;
  const primaryInFile = new Set<number>();
  const jobNamesInFile = new Set<string>(); // B4.2: names and new keys of the job family/category rows so far
  // only the company's own units: a parent code of another company is "not found", never linked
  const units = type === 'units' ? await tx.orgUnit.findMany({ where: { companyId, deletedAt: null }, include: { _count: { select: { positions1: true, positions2: true, positions3: true } } } }) : [];
  type UnitRef = { id: number | null; temp: string | null; name: string; level: number; parent: string | null; code: string | null };
  const unitKey = (level: number, parent: string | null, name: string) => `${level}|${parent ?? ''}|${name}`;
  const unitRefs: UnitRef[] = [];
  const refOf = new Map<number, string>();
  for (const level of [1, 2, 3]) for (const u of units.filter((x) => x.level === level)) {
    const parent = u.parentId ? refOf.get(u.parentId) ?? null : null;
    const k = unitKey(u.level, parent, u.name);
    refOf.set(u.id, k);
    unitRefs.push({ id: u.id, temp: k, name: u.name, level: u.level, parent, code: u.code });
  }

  for (const { n, c } of sheet.rows) {
    const values: Record<string, string> = {};
    for (const f of fields) if (mapping[f.key] !== undefined) values[f.key] = c[mapping[f.key]] ?? '';
    const rowIssues: Issue[] = [];
    const lookupIds: Record<string, number> = {};
    const err = (field: string, reason: string) => rowIssues.push({ row: n, field: label(field), value: values[field] ?? '', reason, level: 'error' });
    const warn = (field: string, reason: string) => rowIssues.push({ row: n, field: label(field), value: values[field] ?? '', reason, level: 'warning' });

    for (const f of fields) {
      const v = values[f.key];
      if (f.required && !v) err(f.key, 'Required field');
      if (v && f.kind === 'int' && !(Number.isInteger(parseNum(v)) && parseNum(v)! >= 0)) err(f.key, 'Must be a whole number, 0 or more');
      if (v && f.kind === 'number' && !(parseNum(v) !== null && parseNum(v)! >= 0)) err(f.key, 'Must be a number, 0 or more');
      if (v && f.kind === 'date' && !parseDate(v)) err(f.key, 'Not a valid date (use YYYY-MM-DD or DD.MM.YYYY)');
      if (v && f.kind === 'bool' && parseBool(v) === null) err(f.key, 'Must be Yes or No');
      if (v && f.kind === 'lookup' && f.lookup) {
        const hit = await resolveLookup(companyId, f.lookup, v, tx);
        if ('error' in hit) err(f.key, hit.error === 'inactive' ? 'Value is no longer in use' : 'Unknown value — not in the reference list');
        else lookupIds[f.key] = hit.id;
      }
    }
    const item: PlanItem = { row: n, key: '', action: 'error', values };
    const skip = (field: string, reason: string) => { item.action = 'skip'; item.note = reason; warn(field, reason); };

    if (type === 'units') {
      const level = parseNum(values.level ?? '') ?? 0;
      if (values.level && ![1, 2, 3].includes(level)) err('level', 'Level must be 1, 2 or 3');
      let parent: string | null = null;
      if (level === 1 && (values.parentName || values.parentCode)) err(values.parentCode ? 'parentCode' : 'parentName', 'A level 1 unit has no parent');
      if (level > 1 && !values.parentName && !values.parentCode) err('parentName', 'Parent unit is required for level 2 and 3');
      if (values.code && !/^[A-Za-z0-9][A-Za-z0-9_.\-]{0,39}$/.test(values.code)) err('code', 'Must start with a letter or digit and contain only letters, digits, ".", "-" and "_"');
      if (level > 1 && values.parentCode) {
        const hit = unitRefs.find((u) => u.code?.toLowerCase() === values.parentCode.toLowerCase());
        if (!hit) err('parentCode', 'Parent unit not found — import or create it first');
        else if (hit.level >= level) err('parentCode', 'Parent unit must be on a higher level');
        else parent = hit.temp;
      } else if (level > 1 && values.parentName) {
        const lower = unitRefs.filter((u) => u.name === values.parentName && u.level < level);
        const best = lower.filter((u) => u.level === level - 1);
        const hit = best.length ? best : lower;
        if (!hit.length) err('parentName', 'Parent unit not found');
        else if (hit.length > 1) err('parentName', 'Parent unit name is ambiguous');
        else parent = hit[0].temp;
      }
      item.key = unitKey(level, parent, values.name ?? '');
      const seenKey = values.code ? `code|${values.code.toLowerCase()}` : item.key;
      if (!rowIssues.length) {
        if (seen.has(seenKey)) err(values.code ? 'code' : 'name', 'Duplicate record in the file');
        seen.add(seenKey);
      }
      if (!rowIssues.some((i) => i.level === 'error')) {
        // a unit with a code is identified by its code, otherwise by its place in the hierarchy
        const byCode = values.code ? unitRefs.find((u) => u.id !== null && u.code?.toLowerCase() === values.code.toLowerCase()) : undefined;
        const existing = byCode ?? (values.code ? undefined : unitRefs.find((u) => u.temp === item.key && u.id !== null));
        const row = existing ? units.find((u) => u.id === existing.id)! : null;
        // the type: an existing entry (code, AZ or EN name); its code is what the grading reads
        const typeHit = matchRefText('unitType', values.type ?? '', unitTypeRows, row?.unitTypeId ?? null);
        let unitTypeId: number | null = null;
        if (!typeHit.ok) err('type', typeHit.reason);
        else if (typeHit.row) { values.type = typeHit.row.code; unitTypeId = typeHit.row.id; }
        if (rowIssues.some((i) => i.level === 'error')) { /* reported */ }
        else if (!values.code && !row && unitRefs.some((u) => u.temp === item.key)) err('name', 'Duplicate record in the file');
        else if (!row) {
          if (mode === 'UPDATE_ONLY') skip('name', 'Not found — skipped (update-only mode)');
          else { item.action = 'create'; item.ref = { parent, level, code: values.code || null, unitTypeId }; unitRefs.push({ id: null, temp: item.key, name: values.name, level, parent, code: values.code || null }); }
        } else if (mode === 'CREATE_ONLY') err(values.code ? 'code' : 'name', 'Already exists (create-only mode)');
        else if (mode === 'SKIP') skip('name', 'Already exists — skipped');
        else {
          const typeChange = row.type !== values.type, nameChange = !!byCode && row.name !== values.name, enChange = !!values.nameEn && row.nameEn !== values.nameEn;
          const scored = row._count.positions1 + row._count.positions2 + row._count.positions3 > 0;
          // a unit found by its code on another level or below another parent is a move (B3.1): the same
          // rule as the structure page (src/core/structure-rules.ts), checked again when it is written
          const parentId = parent === null ? null : unitRefs.find((u) => u.temp === parent)?.id ?? undefined;
          const moveChange = !!byCode && (row.level !== level || (parentId !== undefined && row.parentId !== parentId));
          let move: { level: number; parentId: number | null } | null = null;
          if (moveChange) {
            if (parentId === undefined) err(values.parentCode ? 'parentCode' : 'parentName', 'A unit can be moved only below a unit that already exists — import the new parent unit first');
            else {
              const placement = await checkPlacement(tx as Tx, { companyId, unitId: row.id, level, parentId });
              if (!placement.ok) err(placement.problem === 'LEVEL_RANGE' ? 'level' : placement.problem.startsWith('PARENT') || placement.problem === 'CIRCULAR' ? (values.parentCode ? 'parentCode' : 'parentName') : 'level', placement.reason);
              else move = { level, parentId };
            }
          }
          if (rowIssues.some((i) => i.level === 'error')) { /* reported */ }
          else if (!typeChange && !nameChange && !enChange && !move) skip('name', 'No change');
          else if ((typeChange || nameChange) && scored && !allowScored) skip('type', 'Positions belong to this unit and its type is scored — skipped (allow it explicitly)');
          else { item.action = 'update'; item.ref = { id: row.id, rename: nameChange, move, unitTypeId }; }
        }
      }
    } else if (type === 'employees' || type === 'assignments') {
      const no = values.employeeNo ?? '';
      const employee = byEmployeeNo.get(no);
      const position = values.pcode ? byPcode.get(values.pcode) : undefined;
      if (values.pcode && !rowIssues.some((i) => i.field === label('pcode'))) {
        if (!position) err('pcode', `Position not found: ${values.pcode} — import or create the position first`);
        else if (!position.active) err('pcode', 'The position is inactive');
      }
      if (values.email && !EMAIL.test(values.email)) err('email', 'Not a valid e-mail address');
      if (type === 'employees') {
        item.key = no;
        if (no) { if (seen.has(no.toLowerCase())) err('employeeNo', 'Duplicate record in the file'); seen.add(no.toLowerCase()); }
        const hire = values.hireDate ? parseDate(values.hireDate) : employee?.hireDate ?? null;
        const end = values.terminationDate ? parseDate(values.terminationDate) : null;
        if (hire && end && end < hire) err('terminationDate', 'The termination date is before the hire date');
        const start = values.assignmentStart ? parseDate(values.assignmentStart) : hire;
        const current = employee?.assignments[0];
        let assign: { positionId: number; start: Date } | null = null;
        if (position && (!current || current.positionId !== position.id)) {
          if (!start) err('assignmentStart', 'Required field — the assignment start date or the hire date');
          else if (current && current.startDate >= start) err('assignmentStart', 'Must be after the start of the current assignment');
          else assign = { positionId: position.id, start };
        }
        if (!rowIssues.some((i) => i.level === 'error')) {
          if (!employee) {
            if (mode === 'UPDATE_ONLY') skip('employeeNo', 'Not found — skipped (update-only mode)');
            else { item.action = 'create'; item.ref = { lookups: lookupIds, assign }; }
          } else if (mode === 'CREATE_ONLY') err('employeeNo', 'Already exists (create-only mode)');
          else if (mode === 'SKIP') skip('employeeNo', 'Already exists — skipped');
          else { item.action = 'update'; item.ref = { id: employee.id, lookups: lookupIds, assign }; }
        }
      } else {
        const start = parseDate(values.startDate ?? ''), end = values.endDate ? parseDate(values.endDate) : null;
        item.key = `${no}|${values.pcode}|${values.startDate}`;
        if (!employee && no) err('employeeNo', 'Employee not found — import the employee first');
        if (start && end && end < start) err('endDate', 'The end date is before the start date');
        const primary = values.isPrimary ? parseBool(values.isPrimary) !== false : true;
        if (!rowIssues.some((i) => i.level === 'error') && employee && position && start) {
          if (seen.has(item.key)) err('pcode', 'Duplicate record in the file');
          seen.add(item.key);
          const exists = existingAssignments.some((a) => a.employeeId === employee.id && a.positionId === position.id && a.startDate.getTime() === start.getTime());
          const current = employee.assignments[0];
          if (exists) { if (mode === 'CREATE_ONLY') err('pcode', 'Already exists (create-only mode)'); else skip('pcode', 'Already exists — skipped'); }
          else if (mode === 'UPDATE_ONLY') skip('pcode', 'Not found — skipped (update-only mode)');
          else if (primary && !end && primaryInFile.has(employee.id)) err('isPrimary', 'Only one current primary assignment per employee in a file');
          else if (primary && !end && current && current.startDate >= start) err('startDate', 'Must be after the start of the current assignment');
          else {
            if (primary && !end) primaryInFile.add(employee.id);
            item.action = 'create';
            item.ref = { employeeId: employee.id, positionId: position.id, orgUnitId: position.orgUnitId ?? position.unit3Id ?? position.unit2Id ?? position.unit1Id, start, end, primary, employmentTypeId: lookupIds.employmentType ?? null };
          }
        }
      }
    } else if (type === 'jobFamilies' || type === 'jobCategories') {
      // B4.2: an entry is found by its code, else by its grading key, else by the AZ name (as key or name;
      // more than one hit is refused). Its grading key is never changed by an import; the names may be.
      const kind = type === 'jobFamilies' ? 'family' : 'category';
      const nameAz = (values.nameAz ?? '').trim(), gKey = (values.gradingKey ?? '').trim();
      item.key = values.code || gKey || nameAz;
      const fileKey = fold(item.key);
      if (item.key) { if (seen.has(fileKey)) err(values.code ? 'code' : gKey ? 'gradingKey' : 'nameAz', 'Duplicate record in the file'); seen.add(fileKey); }
      const sameText = (a: string, b: string) => !!a && !!b && (a.toLocaleLowerCase('az') === b.toLocaleLowerCase('az') || a.toLowerCase() === b.toLowerCase());
      let existing: (typeof jobRefs)[number] | undefined;
      if (values.code) existing = jobRefs.find((r) => r.code.toLowerCase() === values.code.toLowerCase());
      else if (gKey) existing = jobRefs.find((r) => fold(r.gradingKey) === fold(gKey));
      else {
        const hits = jobRefs.filter((r) => fold(r.gradingKey) === fold(nameAz) || sameText(r.nameAz, nameAz));
        if (hits.length > 1) err('nameAz', 'The name matches more than one entry — give its code or grading key');
        existing = hits.length === 1 ? hits[0] : undefined;
      }
      if (existing && values.code && existing.code !== values.code) err('code', 'The code of an existing entry cannot be changed');
      if (existing && gKey && existing.gradingKey !== gKey) err('gradingKey', 'The grading key of an existing entry cannot be changed');
      // names (and a new key) must stay unambiguous against the other entries, also those earlier in this file
      if (!rowIssues.some((i) => i.level === 'error')) {
        const newNames = [nameAz !== existing?.nameAz ? nameAz : '', values.nameEn && values.nameEn !== existing?.nameEn ? values.nameEn : ''].filter(Boolean);
        const problem = existing
          ? (newNames.length ? await jobRefProblem(tx, kind, companyId, { names: newNames }, existing.id) : null)
          : await jobRefProblem(tx, kind, companyId, { names: [nameAz, values.nameEn ?? ''], key: gKey || nameAz }, null);
        const inFile = [...newNames, existing ? '' : gKey || nameAz].filter(Boolean).some((n) => jobNamesInFile.has(fold(n)));
        if (problem) err(problem.startsWith('Another entry already has this grading key') ? 'gradingKey' : 'nameAz', problem);
        else if (inFile) err('nameAz', 'Another row of the file already uses this name or grading key');
        for (const n of [...newNames, existing ? '' : gKey || nameAz]) if (n) jobNamesInFile.add(fold(n));
      }
      if (!rowIssues.some((i) => i.level === 'error')) {
        if (!existing) {
          if (mode === 'UPDATE_ONLY') skip('nameAz', 'Not found — skipped (update-only mode)');
          else { item.action = 'create'; item.ref = { active: values.active ? parseBool(values.active) : null, gradingKey: gKey || nameAz }; }
        } else if (mode === 'CREATE_ONLY') err('nameAz', 'Already exists (create-only mode)');
        else if (mode === 'SKIP') skip('nameAz', 'Already exists — skipped');
        else { item.action = 'update'; item.ref = { id: existing.id, active: values.active ? parseBool(values.active) : null }; }
      }
    } else if (type === 'lookups') {
      const list = values.listCode ? (lookupList!.has(values.listCode) ? lookupList!.get(values.listCode)! : await lookupType(companyId, values.listCode.trim().toUpperCase(), tx)) : null;
      if (values.listCode) lookupList!.set(values.listCode, list);
      const code = (values.code ?? '').trim().toUpperCase();
      item.key = `${values.listCode}|${code}`;
      if (values.listCode && !list) err('listCode', 'Lookup list not found — create the list in the Admin Panel first');
      if (values.code && !/^[A-Z][A-Z0-9_]{0,39}$/.test(code)) err('code', 'Must start with a letter and contain only letters, digits and "_"');
      if (!rowIssues.some((i) => i.level === 'error')) {
        if (seen.has(item.key)) err('code', 'Duplicate record in the file');
        seen.add(item.key);
      }
      if (list && !rowIssues.some((i) => i.level === 'error')) {
        const existing = await tx.lookupValue.findUnique({ where: { typeId_code: { typeId: list.id, code } } });
        let parentValueId: number | null = null;
        if (values.parentCode) {
          const parent = list.parentTypeId ? await tx.lookupValue.findUnique({ where: { typeId_code: { typeId: list.parentTypeId, code: values.parentCode.trim().toUpperCase() } } }) : null;
          if (!parent) err('parentCode', 'Parent value not found in the parent list');
          else parentValueId = parent.id;
        }
        const active = values.active ? parseBool(values.active) : null;
        if (existing?.isSystem && active === false) err('active', 'The application relies on this value; it cannot be deactivated');
        if (!rowIssues.some((i) => i.level === 'error')) {
          if (!existing) {
            if (mode === 'UPDATE_ONLY') skip('code', 'Not found — skipped (update-only mode)');
            else { item.action = 'create'; item.ref = { typeId: list.id, code, parentValueId, active }; }
          } else if (mode === 'CREATE_ONLY') err('code', 'Already exists (create-only mode)');
          else if (mode === 'SKIP') skip('code', 'Already exists — skipped');
          else { item.action = 'update'; item.ref = { id: existing.id, parentValueId, active }; }
        }
      }
    } else {
      const pcode = values.pcode ?? '';
      const ext = type === 'positions' ? values.externalRef ?? '' : '';
      item.key = pcode || (ext ? `ext|${ext}` : `row|${n}`);
      if (pcode) {
        if (seen.has(pcode.toLowerCase())) err('pcode', 'Duplicate record in the file');
        seen.add(pcode.toLowerCase());
      }
      if (ext) {
        if (ext.length > 100) err('externalRef', 'The external key may have up to 100 characters.');
        if (seen.has(`ext|${ext}`)) err('externalRef', 'Duplicate record in the file');
        seen.add(`ext|${ext}`);
      }
      // a position is found by its Pcode, else by the external key — never by its title
      const existing = pcode ? byPcode.get(pcode) : ext ? byExternal.get(ext) : undefined;
      if (type === 'positions' && pcode && !existing) err('pcode', `A new position gets its Pcode automatically — no position has the Pcode ${pcode}; leave the cell empty for a new position`);
      if (type === 'positions' && pcode && existing && ext) {
        const other = byExternal.get(ext);
        if (other && other.id !== existing.id) err('externalRef', `This external key belongs to another position: ${other.pcode}`);
        else if (existing.externalRef && existing.externalRef !== ext) err('externalRef', `The external key of this position is ${existing.externalRef}; it is not changed by an import`);
      }
      if (!rowIssues.some((i) => i.level === 'error')) {
        if (type === 'positions') {
          // the structure path must exist already (empty cells keep the position's current units)
          const path = {
            unit1Name: values.unit1Name || existing?.unit1?.name || '', unit1Type: values.unit1Type || (values.unit1Name ? '' : existing?.unit1?.type ?? ''),
            unit2Name: values.unit2Name || existing?.unit2?.name || '', unit2Type: values.unit2Type || (values.unit2Name ? '' : existing?.unit2?.type ?? ''),
            unit3Name: values.unit3Name || existing?.unit3?.name || '', unit3Type: values.unit3Type || (values.unit3Name ? '' : existing?.unit3?.type ?? ''),
          };
          const ids: (number | null)[] = [null, null, null];
          // only for a row that will be written: a skipped row does not need its structure
          const writes = existing ? mode === 'UPDATE' : mode !== 'UPDATE_ONLY';
          const byCode = values.unitCode ? unitByCode.get(values.unitCode.toLowerCase()) : undefined;
          if (writes && values.unitCode && !byCode) err('unitCode', `Organisational unit not found: ${values.unitCode} — import or create the unit first`);
          if (writes && !existing && !values.unitCode && !values.unit1Name) err('unit1Name', 'Required field — Structure 1 or the organisational unit code');
          if (byCode) {
            // the unit given by code and its parents fill the structure levels
            let u: (typeof allUnits)[number] | undefined = byCode;
            while (u) { ids[u.level - 1] = u.id; u = u.parentId ? allUnits.find((x) => x.id === u!.parentId) : undefined; }
          }
          for (const level of writes && !byCode && !values.unitCode ? [1, 2, 3] : []) {
            const name = path[`unit${level}Name` as keyof typeof path], unitType = path[`unit${level}Type` as keyof typeof path];
            if (!name && !unitType) continue;
            const parent = level === 1 ? null : level === 2 ? ids[0] : ids[1] ?? ids[0];
            const hit = findUnit(name, unitType, level, parent);
            if (hit === 'missing') err(`unit${level}Name`, 'Organisational unit not found — import or create the unit first');
            else if (hit === 'ambiguous') err(`unit${level}Type`, 'Organisational unit name is ambiguous — give its type');
            else ids[level - 1] = hit.id;
          }
          // the same structure rule as the position form (B2): company, levels, chain, active units
          if (writes && !rowIssues.some((i) => i.level === 'error')) {
            const checked = checkUnitChain({ unit1Id: ids[0], unit2Id: ids[1], unit3Id: ids[2] }, unitMap, companyId, existing ? { unit1Id: existing.unit1Id, unit2Id: existing.unit2Id, unit3Id: existing.unit3Id } : null);
            if (!checked.ok) err(values.unitCode ? 'unitCode' : checked.field === 'unit1Id' ? 'unit1Name' : checked.field === 'unit2Id' ? 'unit2Name' : 'unit3Name', checked.reason);
          }
          // job family and category: existing entries only, the same rule as the position form (B4.1);
          // an empty cell keeps the position's current value
          const refIds: { jobFamilyId?: number; jobCategoryId?: number } = {};
          if (writes) {
            for (const [key, kind, rows, current, idKey] of [
              ['jobFamily', 'family', familyRows, existing?.jobFamilyId ?? null, 'jobFamilyId'],
              ['positionCategory', 'category', categoryRows, existing?.jobCategoryId ?? null, 'jobCategoryId'],
            ] as const) {
              if (!values[key]) continue;
              const r = matchRefText(kind, values[key], [...rows], current);
              if (!r.ok) err(key, r.reason);
              // the KEY goes into the scored text column, not the display name it may have been found by (B4.2)
              else if (r.row) { values[key] = refKey(kind, r.row); refIds[idKey] = r.row.id; }
            }
          }
          if (rowIssues.some((i) => i.level === 'error')) { /* reported */ }
          else {
          for (const [key, attribute] of Object.entries(ATTRIBUTE_OF)) {
            // the engine's own matching (case-folded) on the key that will be written (B4.2)
            if (values[key] && matchers[attribute](values[key]).kind === 'NO_OPTION') warn(key, 'No option in the active model for this value — the engine scores this indicator 0');
          }
          const unitIds = { unit1Id: ids[0], unit2Id: ids[1], unit3Id: ids[2] };
          const home = ids[2] ?? ids[1] ?? ids[0];
          let previewPcode: string | null = null;
          if (!existing && mode !== 'UPDATE_ONLY') {
            // a row without a key cannot be told apart from a position with the same title in the same unit
            if (!ext) {
              const title = (values.title ?? '').trim(), sameKey = `${home}|${title.toLocaleLowerCase('az')}`;
              const twin = positions.find((x) => x.companyId === companyId && x.deletedAt === null && x.orgUnitId === home && (x.titleDetail || x.title).trim().toLocaleLowerCase('az') === title.toLocaleLowerCase('az'));
              if (twin) err('externalRef', `Without an external key this row cannot be told apart from the existing position ${twin.pcode} (same title, same unit). Give the row an external key, or its Pcode to update that position`);
              else if (keylessInFile.has(sameKey)) err('externalRef', `Without an external key this row cannot be told apart from row ${keylessInFile.get(sameKey)} (same title, same unit). Give both rows an external key`);
              else warn('externalRef', 'No external key: importing this file again would create the position again');
              keylessInFile.set(sameKey, n);
            }
            const r = prefixFor(coding!, home);
            if (!r.ok) err(values.unitCode ? 'unitCode' : 'unit1Name', problemText(r.problem));
            else {
              if (!nextInPrefix.has(r.prefix)) { const peek = await peekNext(tx, coding!, r.prefix); nextInPrefix.set(r.prefix, peek.ok ? { code: peek.code } : { reason: peek.reason }); }
              const next = nextInPrefix.get(r.prefix)!;
              if ('reason' in next) err(values.unitCode ? 'unitCode' : 'unit1Name', next.reason);
              else if (!rowIssues.some((i) => i.level === 'error')) {
                previewPcode = next.code;
                const w = coding!.scheme!.sequenceWidth, seq = Number(next.code.slice(r.prefix.length)) + 1;
                nextInPrefix.set(r.prefix, seq > 10 ** w - 1 ? { reason: `The position numbers of the prefix are used up (${10 ** w - 1}) by the rows above.` } : { code: r.prefix + String(seq).padStart(w, '0') });
              }
            }
          }
          if (rowIssues.some((i) => i.level === 'error')) { /* reported */ }
          else if (!existing) {
            if (mode === 'UPDATE_ONLY') skip('pcode', 'Not found — skipped (update-only mode)');
            else { item.action = 'create'; item.ref = { units: unitIds, refIds, home, previewPcode }; item.note = previewPcode ?? undefined; }
          } else if (mode === 'CREATE_ONLY') err('pcode', 'Already exists (create-only mode)');
          else if (mode === 'SKIP') skip('pcode', 'Already exists — skipped');
          else {
            const now: Record<string, string> = {
              unit1Type: existing.unit1?.type ?? '', unit2Type: existing.unit2?.type ?? '', unit3Type: existing.unit3?.type ?? '',
              positionCategory: existing.positionCategory, jobFamily: existing.jobFamily,
            };
            const scoredChange = Object.keys(now).some((k) => values[k] && values[k] !== now[k]);
            if (scoredChange && existing._count.assessments > 0 && !allowScored) skip('pcode', 'Has evaluations and a scored field would change — skipped (allow it explicitly)');
            else { item.action = 'update'; item.ref = { id: existing.id, units: unitIds, refIds }; item.note = existing.pcode; }
          }
          }
        } else if (type === 'headcount') {
          if (!existing) err('pcode', 'Position not found');
          else if (!['headcount', 'currentBudget', 'marketMin', 'marketMax'].some((k) => values[k])) skip('pcode', 'Nothing to update in this row');
          else { item.action = 'update'; item.ref = { id: existing.id }; }
        } else {
          if (!existing) err('pcode', 'Position not found');
          else if (!existing.active) err('pcode', 'The position is inactive');
          else {
            const answers: Record<string, string> = {};
            for (const f of fields.filter((x) => x.key.startsWith(ANSWER))) {
              const v = values[f.key];
              if (!v) continue;
              const factor = model!.factors.find((x) => x.code === f.key.slice(ANSWER.length))!;
              const option = factor.options.find((o) => o.active && o.label.trim().toLowerCase() === v.toLowerCase());
              if (!option) err(f.key, 'Not one of the options of this indicator');
              else answers[factor.code] = option.label;
            }
            if (!rowIssues.some((i) => i.level === 'error')) {
              const has = answered.has(existing.id);
              if (!Object.keys(answers).length) skip('pcode', 'No answers in this row');
              else if (has && mode === 'SKIP') skip('pcode', 'Already evaluated — skipped');
              else if (has && mode === 'CREATE_ONLY') err('pcode', 'Already exists — the position is evaluated (create-only mode)');
              else if (!has && mode === 'UPDATE_ONLY') skip('pcode', 'Not evaluated yet — skipped (update-only mode)');
              else { item.action = has ? 'update' : 'create'; item.ref = { id: existing.id, answers }; }
            }
          }
        }
      }
    }
    if (rowIssues.some((i) => i.level === 'error')) item.action = 'error';
    plan.counts[item.action]++;
    issues.push(...rowIssues.map((i) => ({ ...i, code: i.code ?? errorCode(i.reason, i.level) })));
    items.push(item);
  }
  return plan;
}

// ---------------------------------------------------------------- saving

const text = (v: string | undefined, old: string) => (v ? v : old);
const numText = (v: string | undefined, old: string | null) => (v ? dec(parseNum(v)!) : old);

/** Writes the valid rows of a plan. Runs inside the caller's transaction. */
async function applyPlan(type: ImportType, plan: Plan, user: AuditUser, companyId: number, tx: Tx, runId: number): Promise<{ created: number; updated: number; codes?: { row: number; pcode: string; externalRef: string | null; title: string }[] }> {
  const userName = user.name;
  let created = 0, updated = 0;
  if (type === 'employees') {
    const day = (v: string | undefined, old: Date | null) => (v ? parseDate(v) : old);
    for (const it of plan.items) {
      if (it.action !== 'create' && it.action !== 'update') continue;
      const v = it.values;
      const { id, lookups, assign } = it.ref as { id?: number; lookups: Record<string, number>; assign: { positionId: number; start: Date } | null };
      const old = id ? await tx.employee.findUniqueOrThrow({ where: { id } }) : null;
      const names = { firstName: text(v.firstName, old?.firstName ?? ''), lastName: text(v.lastName, old?.lastName ?? ''), middleName: v.middleName || old?.middleName || null };
      const data = {
        ...names, fullName: fullNameOf(names), birthDate: day(v.birthDate, old?.birthDate ?? null), email: v.email || old?.email || null, phone: v.phone || old?.phone || null,
        genderId: lookups.gender ?? old?.genderId ?? null, statusId: lookups.status ?? old?.statusId ?? null, terminationReasonId: lookups.terminationReason ?? old?.terminationReasonId ?? null,
        hireDate: day(v.hireDate, old?.hireDate ?? null), terminationDate: day(v.terminationDate, old?.terminationDate ?? null),
      };
      const e = old ? await tx.employee.update({ where: { id: old.id }, data }) : await tx.employee.create({ data: { ...data, companyId, employeeNo: v.employeeNo } });
      if (old) updated++; else created++;
      // entity audit: the record, never the cell contents
      await audit(user, { action: old ? 'IMPORT_UPDATE' : 'IMPORT_CREATE', entity: 'Employee', entityLabel: e.employeeNo, entityId: String(e.id), companyId }, tx);
      if (assign) {
        const position = await tx.position.findUniqueOrThrow({ where: { id: assign.positionId } });
        for (const a of await tx.employeeAssignment.findMany({ where: { employeeId: e.id, isPrimary: true, status: 'ACTIVE' } })) {
          await tx.employeeAssignment.update({ where: { id: a.id }, data: { status: 'ENDED', endDate: new Date(assign.start.getTime() - 86_400_000) } });
        }
        const a = await tx.employeeAssignment.create({ data: { companyId, employeeId: e.id, positionId: position.id, orgUnitId: position.orgUnitId ?? position.unit3Id ?? position.unit2Id ?? position.unit1Id!, employmentTypeId: lookups.employmentType ?? null, startDate: assign.start, isPrimary: true, createdBy: userName } });
        await audit(user, { action: 'IMPORT_CREATE', entity: 'Assignment', entityLabel: `${e.employeeNo} → ${position.pcode}`, entityId: String(a.id), companyId }, tx);
      }
    }
    return { created, updated };
  }
  if (type === 'assignments') {
    for (const it of plan.items) {
      if (it.action !== 'create') continue;
      const r = it.ref as { employeeId: number; positionId: number; orgUnitId: number; start: Date; end: Date | null; primary: boolean; employmentTypeId: number | null };
      if (r.primary && !r.end) {
        for (const a of await tx.employeeAssignment.findMany({ where: { employeeId: r.employeeId, isPrimary: true, status: 'ACTIVE' } })) {
          await tx.employeeAssignment.update({ where: { id: a.id }, data: { status: 'ENDED', endDate: new Date(r.start.getTime() - 86_400_000) } });
        }
      }
      const a = await tx.employeeAssignment.create({ data: { companyId, employeeId: r.employeeId, positionId: r.positionId, orgUnitId: r.orgUnitId, employmentTypeId: r.employmentTypeId, startDate: r.start, endDate: r.end, status: r.end ? 'ENDED' : 'ACTIVE', isPrimary: r.primary, createdBy: userName } });
      await audit(user, { action: 'IMPORT_CREATE', entity: 'Assignment', entityLabel: it.values.employeeNo, entityId: String(a.id), companyId }, tx);
      created++;
    }
    return { created, updated };
  }
  if (type === 'jobFamilies' || type === 'jobCategories') {
    const family = type === 'jobFamilies';
    const repo = (family ? tx.jobFamily : tx.jobCategory) as typeof tx.jobFamily;
    for (const it of plan.items) {
      const v = it.values;
      if (it.action === 'create') {
        const n = (await repo.count({ where: { companyId } })) + 1;
        const code = v.code || `${family ? 'JF' : 'JC'}${String(n).padStart(4, '0')}`;
        const { gradingKey } = it.ref as { active: boolean | null; gradingKey: string };
        const last = (await repo.aggregate({ where: { companyId }, _max: { sortOrder: true } }))._max.sortOrder ?? 0;
        const row = await repo.create({ data: { companyId, code, gradingKey, sortOrder: last + 1, nameAz: v.nameAz, nameEn: v.nameEn || null, ...(family ? { groupName: v.groupName ?? '' } : {}), active: (it.ref as { active: boolean | null }).active ?? true } });
        await audit(user, { action: 'IMPORT_CREATE', entity: family ? 'Job family' : 'Job category', entityLabel: code, entityId: String(row.id), moduleCode: 'import', companyId }, tx);
        created++;
      } else if (it.action === 'update') {
        const r = it.ref as { id: number; active: boolean | null };
        // display names may be renamed; the grading key is never part of an update (B4.2)
        await repo.update({ where: { id: r.id }, data: { ...(v.nameAz ? { nameAz: v.nameAz } : {}), ...(v.nameEn ? { nameEn: v.nameEn } : {}), ...(family && v.groupName ? { groupName: v.groupName } : {}), ...(r.active !== null ? { active: r.active } : {}) } });
        await audit(user, { action: 'IMPORT_UPDATE', entity: family ? 'Job family' : 'Job category', entityLabel: v.nameAz, entityId: String(r.id), moduleCode: 'import', companyId }, tx);
        updated++;
      }
    }
    return { created, updated };
  }
  if (type === 'lookups') {
    for (const it of plan.items) {
      const v = it.values;
      if (it.action === 'create') {
        const r = it.ref as { typeId: number; code: string; parentValueId: number | null; active: boolean | null };
        const last = (await tx.lookupValue.aggregate({ where: { typeId: r.typeId }, _max: { sortOrder: true } }))._max.sortOrder ?? 0;
        const row = await tx.lookupValue.create({ data: { typeId: r.typeId, code: r.code, labelAz: v.labelAz, labelEn: v.labelEn, sortOrder: v.sortOrder ? parseNum(v.sortOrder)! : last + 1, active: r.active ?? true, parentValueId: r.parentValueId } });
        await audit(user, { action: 'IMPORT_CREATE', entity: 'Lookup value', entityLabel: `${v.listCode}.${r.code}`, entityId: String(row.id), companyId }, tx);
        created++;
      } else if (it.action === 'update') {
        const r = it.ref as { id: number; parentValueId: number | null; active: boolean | null };
        const old = await tx.lookupValue.findUniqueOrThrow({ where: { id: r.id } });
        await tx.lookupValue.update({ where: { id: r.id }, data: { labelAz: v.labelAz, labelEn: v.labelEn, sortOrder: v.sortOrder ? parseNum(v.sortOrder)! : old.sortOrder, active: r.active ?? old.active, parentValueId: r.parentValueId ?? old.parentValueId } });
        await audit(user, { action: 'IMPORT_UPDATE', entity: 'Lookup value', entityLabel: `${v.listCode}.${old.code}`, entityId: String(r.id), companyId }, tx);
        updated++;
      }
    }
    return { created, updated };
  }
  if (type === 'units') {
    const ids = new Map<string, number>();
    const all = await tx.orgUnit.findMany();
    const key = new Map<number, string>();
    for (const level of [1, 2, 3]) for (const u of all.filter((x) => x.level === level)) {
      const k = `${u.level}|${u.parentId ? key.get(u.parentId) ?? '' : ''}|${u.name}`;
      key.set(u.id, k); ids.set(k, u.id);
    }
    for (const it of plan.items) {
      if (it.action === 'create') {
        // the type was matched to an existing entry in the plan (B4.1): text and reference together
        const { parent, level, code, unitTypeId } = it.ref as { parent: string | null; level: number; code: string | null; unitTypeId: number | null };
        const row = await tx.orgUnit.create({ data: { companyId, name: it.values.name, nameAz: it.values.name, nameEn: it.values.nameEn || null, type: it.values.type, unitTypeId, level, parentId: parent ? ids.get(parent) ?? null : null, code } });
        if (!code) await tx.orgUnit.update({ where: { id: row.id }, data: { code: `OU${String(row.id).padStart(4, '0')}` } });
        await audit(user, { action: 'IMPORT_CREATE', entity: 'Organisational unit', entityLabel: code ?? `OU${String(row.id).padStart(4, '0')}`, entityId: String(row.id), orgUnitId: row.id, moduleCode: 'import', companyId }, tx);
        ids.set(it.key, row.id); created++;
      } else if (it.action === 'update') {
        const { id, rename, move, unitTypeId } = it.ref as { id: number; rename: boolean; move: { level: number; parentId: number | null } | null; unitTypeId: number | null };
        if (move) {
          // checked again now, after the rows before it in this file were written; a refusal undoes the whole import
          const placement = await checkPlacement(tx, { companyId, unitId: id, ...move });
          if (!placement.ok) throw new RuleError(`Row ${it.row}: ${placement.reason}`);
          const before = await tx.orgUnit.findUniqueOrThrow({ where: { id } });
          await tx.orgUnit.update({ where: { id }, data: move });
          await audit(user, (['level', 'parentId'] as const).filter((k) => before[k] !== move[k]).map((k) => ({ action: 'IMPORT_UPDATE', entity: 'Organisational unit', entityLabel: it.values.code || it.values.name, entityId: String(id), orgUnitId: id, moduleCode: 'import', field: k, oldValue: before[k], newValue: move[k], companyId })), tx);
        }
        await tx.orgUnit.update({ where: { id }, data: { type: it.values.type, unitTypeId, ...(rename ? { name: it.values.name, nameAz: it.values.name } : {}), ...(it.values.nameEn ? { nameEn: it.values.nameEn } : {}) } }); updated++;
        await audit(user, { action: 'IMPORT_UPDATE', entity: 'Organisational unit', entityLabel: it.values.code || it.values.name, entityId: String(id), orgUnitId: id, moduleCode: 'import', companyId }, tx);
      }
    }
    return { created, updated };
  }
  if (type === 'positions') {
    let nextRow = ((await tx.position.aggregate({ _max: { rowNo: true } }))._max.rowNo ?? 0) + 1;
    // new positions get their codes in the order of the rows in the file (B4.5); the structure was locked
    // and validated again before, so a refusal here (numbers used up meanwhile) undoes the whole import
    const coding = await loadCodingContext(tx, companyId);
    const codes: { row: number; pcode: string; externalRef: string | null; title: string }[] = [];
    for (const it of plan.items) {
      if (it.action !== 'create' && it.action !== 'update') continue;
      const v = it.values;
      const ref = it.ref as { id?: number; home?: number | null; units: { unit1Id: number | null; unit2Id: number | null; unit3Id: number | null }; refIds: { jobFamilyId?: number; jobCategoryId?: number } };
      const old = it.action === 'update' ? await tx.position.findUniqueOrThrow({ where: { id: ref.id! } }) : null;
      const units = ref.units;
      const data = {
        title: text(v.title, old?.title ?? ''), titleDetail: text(v.titleDetail, old?.titleDetail ?? ''),
        categoryL1: text(v.categoryL1, old?.categoryL1 ?? ''), categoryL2: text(v.categoryL2, old?.categoryL2 ?? ''),
        titleEn: v.titleEn || old?.titleEn || null, approvedHeadcount: v.approvedHeadcount ? parseNum(v.approvedHeadcount)! : old?.approvedHeadcount ?? null,
        positionCategory: text(v.positionCategory, old?.positionCategory ?? ''), jobFamilyGroup: text(v.jobFamilyGroup, old?.jobFamilyGroup ?? ''), jobFamily: text(v.jobFamily, old?.jobFamily ?? ''),
        headcount: v.headcount ? parseNum(v.headcount)! : old?.headcount ?? 0,
        currentBudget: numText(v.currentBudget, old?.currentBudget ?? '0')!, marketMin: numText(v.marketMin, old?.marketMin ?? null), marketMax: numText(v.marketMax, old?.marketMax ?? null),
        ...units, orgUnitId: units.unit3Id ?? units.unit2Id ?? units.unit1Id,
        // the matched entries (an empty cell kept the current text, and so its reference)
        ...ref.refIds,
      };
      if (old) {
        // an external key is added to a position that has none; an existing one is never replaced
        await tx.position.update({ where: { id: old.id }, data: { ...data, ...(v.externalRef && !old.externalRef ? { externalRef: v.externalRef } : {}) } });
        updated++;
        continue;
      }
      const rowNo = nextRow++;
      const r = await issuePcode(tx, { companyId, orgUnitId: ref.home ?? data.orgUnitId, source: 'IMPORT', importRunId: runId }, user, (pcode) => tx.position.create({ data: { companyId, pcode, rowNo, externalRef: v.externalRef || null, ...data } }), coding)
        .catch((e: Error) => { throw new RuleError(`Row ${it.row}: ${e.message}`); });
      codes.push({ row: it.row, pcode: r.code, externalRef: v.externalRef || null, title: data.title });
      await audit(user, { action: 'IMPORT_CREATE', entity: 'Position', entityLabel: r.code, entityId: String(r.positionId), field: 'pcode', newValue: `row ${it.row}`, moduleCode: 'import', companyId }, tx);
      created++;
    }
    return { created, updated, codes };
  }
  if (type === 'headcount') {
    for (const it of plan.items) {
      if (it.action !== 'update') continue;
      const v = it.values;
      const old = await tx.position.findUniqueOrThrow({ where: { id: (it.ref as { id: number }).id } });
      await tx.position.update({ where: { id: old.id }, data: {
        headcount: v.headcount ? parseNum(v.headcount)! : old.headcount,
        currentBudget: numText(v.currentBudget, old.currentBudget)!, marketMin: numText(v.marketMin, old.marketMin), marketMax: numText(v.marketMax, old.marketMax),
      } });
      updated++;
    }
    return { created, updated };
  }
  for (const it of plan.items) {
    if (it.action !== 'create' && it.action !== 'update') continue;
    const { id, answers } = it.ref as { id: number; answers: Record<string, string> };
    const assessment = await tx.assessment.upsert({
      where: { periodId_positionId: { periodId: plan.periodId!, positionId: id } },
      create: { positionId: id, periodId: plan.periodId!, modelVersionId: plan.versionId!, createdBy: userName, status: 'COMPLETED' }, update: { status: 'COMPLETED' },
    });
    // only the indicators present in the file are replaced; the other answers stay
    for (const [factorCode, value] of Object.entries(answers)) {
      await tx.assessmentInput.upsert({ where: { assessmentId_factorCode: { assessmentId: assessment.id, factorCode } }, create: { assessmentId: assessment.id, factorCode, value }, update: { value } });
    }
    if (it.action === 'create') created++; else updated++;
  }
  return { created, updated };
}

export interface RunView {
  id: number; type: ImportType; fileName: string; status: string; mode: ImportMode; allowScored: boolean; atomic: boolean;
  headers: string[]; mapping: Record<string, number>; sheet: Sheet | null;
}
export function viewRun(run: { id: number; type: string; fileName: string; status: string; mode: string; allowScored: boolean; atomic: boolean; headers: string; mapping: string; staged: string | null }): RunView {
  const headers = JSON.parse(run.headers) as string[];
  return {
    id: run.id, type: run.type as ImportType, fileName: run.fileName, status: run.status, mode: run.mode as ImportMode, allowScored: run.allowScored, atomic: run.atomic,
    headers, mapping: JSON.parse(run.mapping), sheet: run.staged ? { headers, rows: JSON.parse(run.staged) } : null,
  };
}

const settingKey = (type: string) => `import.mapping.${type}`;
/** The column mapping remembered for this company and import type (older installations kept it as a setting). */
export async function savedMapping(type: ImportType, companyId = 1): Promise<Record<string, string>> {
  const mapped = await db.importMapping.findUnique({ where: { companyId_importType: { companyId, importType: type } } });
  const row = mapped ? { value: mapped.mappingJson } : await db.systemSetting.findUnique({ where: { key: settingKey(type) } });
  try { return row ? JSON.parse(row.value) : {}; } catch { return {}; }
}

/** A position import that creates positions: their codes are issued automatically, so it is all-or-nothing. */
export const autoCoded = (type: ImportType, plan: Plan) => type === 'positions' && plan.items.some((i) => i.action === 'create' || (i.action === 'error' && !i.values.pcode && !(i.ref as { id?: number } | undefined)?.id));

/**
 * Saves the valid rows of a previewed import, recalculates the active model, writes one audit
 * entry and keeps the counts and the validation report as history. The staged rows are removed.
 */
export async function commitImport(runId: number, user: AuditUser, check: (plan: Plan) => Promise<void>) {
  return db.$transaction(async (tx) => {
    const row = await tx.importRun.findUniqueOrThrow({ where: { id: runId } });
    const run = viewRun(row);
    if (run.status !== 'PREVIEW' || !run.sheet) throw new RuleError('This import is no longer waiting for confirmation.');
    // validated again at this moment, against the data as it is now
    const companyId = user.companyId ?? 1;
    // the structure stays as validated until the end (B3.1): units may move in a unit import (FOR UPDATE);
    // positions and assignments are placed on units (FOR SHARE, so no unit moves meanwhile)
    if (run.type === 'units') await lockStructure(tx, companyId, 'UPDATE');
    else if (run.type === 'positions' || run.type === 'assignments') await lockStructure(tx, companyId, 'SHARE');
    // keys and names of a job family/category list are checked and written under its lock (B4.2)
    if (run.type === 'jobFamilies' || run.type === 'jobCategories') await lockJobRefs(tx, run.type === 'jobFamilies' ? 'family' : 'category', companyId);
    const plan = await buildPlan({ type: run.type, mode: run.mode, allowScored: run.allowScored, mapping: run.mapping, sheet: run.sheet, companyId }, tx);
    if (plan.missing.length) throw new RuleError('A required field has no column. Map the columns first.');
    const rowErrors = plan.issues.slice(0, MAX_ROWS).map((i) => ({ importRunId: runId, rowNumber: i.row, fieldName: i.field, sourceValue: i.value.slice(0, 500), errorCode: i.code ?? errorCode(i.reason, i.level), errorMessage: i.reason, level: i.level }));
    // all-or-nothing: one invalid row and nothing is saved; the report is kept. New positions get automatic
    // codes, so such an import is always all-or-nothing: never a file coded in part (B4.5)
    if ((run.atomic || autoCoded(run.type, plan)) && plan.counts.error > 0) {
      const counts = { rowsRead: plan.counts.read, rowsCreated: 0, rowsUpdated: 0, rowsSkipped: plan.counts.skip, rowsFailed: plan.counts.error };
      await tx.importRowError.createMany({ data: rowErrors });
      await tx.importRun.update({ where: { id: runId }, data: { ...counts, status: 'FAILED', staged: null, report: JSON.stringify(plan.issues.slice(0, MAX_ROWS)), finishedAt: new Date() } });
      await audit(user, { action: 'IMPORT', entity: 'Excel import', entityLabel: run.fileName, entityId: String(runId), field: run.type, newValue: `rejected (all-or-nothing): read ${counts.rowsRead}, failed ${counts.rowsFailed}` }, tx);
      return { ...counts, recalculated: 0, rejected: true };
    }
    await check(plan);
    const { created, updated, codes } = await applyPlan(run.type, plan, user, companyId, tx, runId);
    const grading = GRADING_IMPORT_TYPES.includes(run.type);
    const calc = grading && created + updated > 0 ? await recalculateActive(tx) : null;
    const counts = { rowsRead: plan.counts.read, rowsCreated: created, rowsUpdated: updated, rowsSkipped: plan.counts.skip, rowsFailed: plan.counts.error };
    await tx.importRun.update({ where: { id: runId }, data: { ...counts, status: 'COMPLETED', staged: null, report: JSON.stringify(plan.issues.slice(0, MAX_ROWS)), result: codes ? JSON.stringify({ codes }) : null, modelVersionId: plan.versionId, finishedAt: new Date() } });
    await tx.importRowError.createMany({ data: rowErrors });
    // the mapping is remembered by column title for the next file of this type
    const titles = Object.fromEntries(Object.entries(run.mapping).map(([k, col]) => [k, run.headers[col]]).filter(([, h]) => h));
    await tx.importMapping.upsert({ where: { companyId_importType: { companyId, importType: run.type } }, create: { companyId, importType: run.type, mappingJson: JSON.stringify(titles), updatedBy: user.name }, update: { mappingJson: JSON.stringify(titles), updatedBy: user.name } });
    // counts only: no cell content of the file goes into the audit log
    await audit(user, {
      action: 'IMPORT', entity: 'Excel import', entityLabel: run.fileName, entityId: String(runId), field: run.type,
      newValue: `read ${counts.rowsRead}, created ${created}, updated ${updated}, skipped ${counts.rowsSkipped}, failed ${counts.rowsFailed}`,
      modelVersionId: plan.versionId,
    }, tx);
    return { ...counts, recalculated: calc?.positions ?? 0, rejected: false };
  }, { timeout: 300000, maxWait: 20000 });
}

/** Sample rows of the templates (sheet "Example"); they show the expected formats and dependencies. */
const EXAMPLES: Partial<Record<ImportType, Record<string, string | number>[]>> = {
  units: [
    { code: 'FIN', name: 'Maliyyə departamenti', nameEn: 'Finance Department', type: 'Departament', level: 1 },
    { code: 'FIN-ACC', name: 'Mühasibatlıq şöbəsi', nameEn: 'Accounting Division', type: 'Şöbə', level: 2, parentCode: 'FIN' },
  ],
  positions: [{ pcode: '', externalRef: 'V-0001', title: 'Baş mühasib', titleEn: 'Chief Accountant', unitCode: 'FIN-ACC', positionCategory: 'Mütəxəssis', jobFamily: 'Maliyyə', headcount: 1, approvedHeadcount: 1, currentBudget: 2500 }],
  headcount: [{ pcode: 'FIN100', headcount: 2, currentBudget: 5000, marketMin: 2200, marketMax: 3000 }],
  employees: [{ employeeNo: '1001', lastName: 'Məmmədova', firstName: 'Aysel', middleName: 'Rəşid qızı', birthDate: '1990-04-15', gender: 'F', email: 'aysel@example.com', status: 'ACTIVE', hireDate: '2024-03-01', pcode: 'FIN100', employmentType: 'PERMANENT' }],
  assignments: [{ employeeNo: '1001', pcode: 'FIN100', startDate: '2024-03-01', endDate: '', employmentType: 'PERMANENT', isPrimary: 'Yes' }],
  jobFamilies: [{ nameAz: 'Maliyyə', code: 'JF-FIN', nameEn: 'Finance', groupName: 'Dəstək funksiyaları', active: 'Yes' }],
  jobCategories: [{ nameAz: 'Mütəxəssis', code: 'JC-SPEC', nameEn: 'Specialist', active: 'Yes' }],
  lookups: [{ listCode: 'EMPLOYMENT_TYPE', code: 'CONSULTANT', labelAz: 'Məsləhətçi', labelEn: 'Consultant', sortOrder: 5, active: 'Yes' }],
};

/** A template workbook: the header row of the system fields, an example sheet and a sheet of notes. */
export async function templateWorkbook(type: ImportType, t: (key: string) => string): Promise<ExcelJS.Workbook> {
  const fields = await fieldsFor(type);
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Import');
  ws.addRow(fields.map((f) => (f.key.startsWith(ANSWER) ? f.label : t(f.label))));
  ws.getRow(1).font = { bold: true };
  // required columns stand out; the Notes sheet says it in words
  fields.forEach((f, i) => { if (f.required) ws.getRow(1).getCell(i + 1).font = { bold: true, color: { argb: 'FFB91C1C' } }; });
  ws.columns.forEach((c) => { c.width = 24; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  // sample values on their own sheet, so they can never be imported by accident
  const examples = EXAMPLES[type];
  if (examples?.length) {
    const ex = wb.addWorksheet(t('Example'));
    ex.addRow(fields.map((f) => (f.key.startsWith(ANSWER) ? f.label : t(f.label)))).font = { bold: true };
    for (const sample of examples) ex.addRow(fields.map((f) => sample[f.key] ?? ''));
    ex.columns.forEach((c) => { c.width = 24; });
  }
  const info = wb.addWorksheet(t('Notes'));
  info.columns = [{ width: 44 }, { width: 14 }, { width: 80 }];
  info.addRow([t('Column'), t('Required'), t('Notes')]).font = { bold: true };
  if (type === 'assessments') {
    const version = await getActiveVersion();
    const model = await loadModel(version!.id);
    for (const f of fields) {
      const factor = model.factors.find((x) => x.code === f.key.slice(ANSWER.length));
      info.addRow([f.key.startsWith(ANSWER) ? f.label : t(f.label), f.required ? t('Yes') : '', factor ? factor.options.filter((o) => o.active).map((o) => o.label).join(' | ') : '']);
    }
  } else {
    for (const f of fields) info.addRow([t(f.label), f.required ? t('Yes') : '', f.kind === 'int' ? t('Whole number') : f.kind === 'number' ? t('Number') : f.kind === 'date' ? t('Date: YYYY-MM-DD or DD.MM.YYYY') : f.kind === 'bool' ? t('Yes / No') : f.kind === 'lookup' ? `${t('Reference list')}: ${f.lookup}` : f.key === 'pcode' && type === 'positions' ? t('Only for existing positions — a new position gets its Pcode automatically') : f.key === 'externalRef' ? t('Stable key from the source (e.g. the Visio shape ID); importing the file again updates instead of creating') : f.key === 'pcode' || f.key === 'unitCode' || f.key === 'parentCode' ? t('Must already exist') : f.scored ? t('Affects the score') : '']);
  }
  return wb;
}
