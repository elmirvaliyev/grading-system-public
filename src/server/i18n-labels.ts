// Initial AZ/EN display labels for the migrated model, roles, and system roles.
// Applied by the seed and by scripts/apply-labels.ts. Only EMPTY display fields are filled, so
// labels an administrator has edited are never overwritten. Nothing here affects a calculation.

import { db } from './db';

export const SYSTEM_ROLES = [
  { code: 'ADMIN', nameAz: 'Administrator', nameEn: 'Administrator', permission: 'ADMIN', description: 'Full access, including rules, users and roles' },
  { code: 'HR', nameAz: 'HR istifadəçisi', nameEn: 'HR user', permission: 'HR', description: 'Positions, structures, evaluations, import' },
  { code: 'VIEWER', nameAz: 'Baxış hüququ', nameEn: 'Viewer', permission: 'VIEWER', description: 'Read only' },
  { code: 'STRUCTURE_MANAGER', nameAz: 'Struktur rəhbəri', nameEn: 'Structure Manager', permission: 'STRUCTURE', description: 'View only, limited to the assigned organisational unit(s)' },
];

/** English names of the factors (the canonical names are Azerbaijani, from the workbook). */
const FACTOR_EN: Record<string, string> = {
  total: 'Total score', responsibility: 'Responsibility', reporting: 'Reporting', reporting_type: 'Type of reporting',
  resp_list: 'Responsibilities of the position', resp_type: 'Type of responsibility', resp_obligation: 'Responsibility obligation',
  resp_effect: 'Effect of responsibility', qualification: 'Qualification requirements and competencies', functional: 'Functional competencies',
  autonomy: 'Independence of action', decision_making: 'Decision making', planning: 'Planning and organisation', skills: 'Skills',
  language: 'Foreign language skills', computer: 'Computer skills', functional_skill: 'Functional skills', edu_exp: 'Education and experience',
  education_level: 'Education level', education_direction: 'Field of education', certificate: 'Certificate / licence',
  experience: 'Experience in the field', leadership_experience: 'Leadership experience', conditions_hierarchy: 'Working conditions and hierarchy',
  hierarchy: 'Hierarchy factor', hierarchy_structure: 'Structure hierarchy level', position_category: 'Position category',
  job_family: 'Business impact (job family)', working_conditions: 'Working conditions', physical_work: 'Physical work',
  location: 'Work location', weight_lifting: 'Lifting weights', walking: 'Walking required',
};

const NOT_REQUIRED = { 'Tələb olunmur': 'Not required' };
const LEVELS = { 'Tələb olunmur': 'Not required', 'Məlumatlılıq': 'Awareness', 'Tətbiq': 'Application', 'Ustalıq': 'Mastery' };
const YEARS = { 'Tələb olunmur': 'Not required', '1 il': '1 year', '2 il': '2 years', '3 il': '3 years', '5 il': '5 years', '5 il və yuxarı': '5 years and more' };
const YES_NO = { 'Yoxdur': 'No', 'Var': 'Yes' };

/** English option labels per factor (the stored label stays the canonical Azerbaijani one). */
const OPTION_EN: Record<string, Record<string, string>> = {
  resp_type: { 'Yoxdur': 'None', 'Əmlak və digər maddi öhdəliklər': 'Property and other material liabilities', 'Maliyyə': 'Finance', 'Hüquq və qanunvericilik': 'Law and legislation', 'Strateji məsələlər': 'Strategic matters' },
  resp_obligation: { 'Birbaşa rəhbər / Daxili müştərilər': 'Direct manager / internal customers', 'Xarici Müştərilər və tərəfdaşlar': 'External customers and partners', 'Dövlət qurumları': 'Government bodies', 'İdarə Heyəti': 'Management Board' },
  resp_effect: { 'Qeyri-maddi': 'Non-material', 'Maddi ': 'Material' },
  reporting_type: { ...NOT_REQUIRED, 'Hesabat almaq': 'Receives reports', 'Koordinasiya etmək': 'Coordinates', 'Hesabat hazırlamaq': 'Prepares reports' },
  education_level: { 'Ümumi': 'General', 'Peşə': 'Vocational', 'Orta ixtisas': 'Secondary specialised', 'Ali': 'Higher' },
  education_direction: { ...NOT_REQUIRED, 'İstənilən': 'Any field', 'Müvafiq sahə üzrə': 'Relevant field' },
  certificate: { 'Tələb olunur': 'Required', ...NOT_REQUIRED },
  experience: YEARS, leadership_experience: YEARS,
  language: LEVELS, computer: LEVELS,
  physical_work: YES_NO, weight_lifting: YES_NO,
  location: { 'Qapalı': 'Indoor', 'Açıq': 'Outdoor' },
  walking: { 'Xeyr': 'No', 'Bəli': 'Yes' },
  hierarchy_structure: { 'Rəhbərlik': 'Top management', 'Departament': 'Department', 'Şöbə': 'Division', 'Bölmə': 'Section' },
  position_category: {
    'Strateji rəhbər': 'Strategic manager', 'Yuxarı xətt rəhbər': 'Senior manager', 'Orta xətt rəhbər': 'Middle manager', 'Aşağı xətt rəhbər': 'First-line manager',
    'Baş mütəxəssis': 'Chief specialist', 'Aparıcı mütəxəssis': 'Lead specialist', 'Mütəxəssis': 'Specialist', 'Kiçik mütəxəssis': 'Junior specialist',
    'Texniki icraçı': 'Technical officer', 'İxtisaslı fəhlə': 'Skilled worker', 'İxtisassız fəhlə': 'Unskilled worker',
  },
  job_family: {
    'Anbar': 'Warehouse', 'Audit': 'Audit', 'Avtomatika': 'Automation', 'Energetika': 'Energy', 'HR': 'HR', 'Hüquq': 'Legal', 'İnzibati': 'Administration',
    'İstehsalat': 'Production', 'İT': 'IT', 'Kənd təsərrüfatı': 'Agriculture', 'Keyfiyyətə nəzarət': 'Quality control', 'Logistika': 'Logistics', 'Maliyyə': 'Finance',
    'Marketinq': 'Marketing', 'Mexanika': 'Mechanics', 'Mühasibatlıq': 'Accounting', 'Rəhbərlik': 'Management', 'Risk': 'Risk', 'Satış': 'Sales', 'SƏTƏM': 'HSE',
    'Təchizat': 'Procurement', 'Təftiş': 'Inspection', 'Təhlükəsizlik': 'Security', 'Təsərrüfat': 'Facilities', 'Texniki': 'Technical',
    'Xüsusi olmayan': 'General (non-specific)', 'Xüsusi texnika': 'Special equipment',
  },
};

/** Azerbaijani names of the parameters and formulas (their canonical names are English). */
const PARAMETER_AZ: Record<string, string> = {
  total_point: 'Ümumi bal', grade_count: 'Dərəcələrin sayı', salary_step_rate: 'Əmək haqqı addım dərəcəsi (ən yuxarı dərəcə)',
  inflation_rate: 'İnflyasiya', min_wage: 'Minimum əmək haqqı', report_split_unit: 'Dərəcə × kateqoriya hesabatında ayrıca göstərilən struktur',
};
const FORMULA_AZ: Record<string, string> = {
  score_min: 'Bal — diapazonun minimumu', score_width: 'Bal — diapazonun eni', score_mid: 'Bal — diapazonun ortası', score_max: 'Bal — diapazonun maksimumu',
  step_pct: 'Dərəcələr arası artım %', increase_pct: 'İnflyasiya ilə birlikdə artım %', salary_min: 'Əmək haqqı — minimum',
  salary_gap: 'Aşağı dərəcə ilə əmək haqqı fərqi', salary_mid: 'Əmək haqqı — orta', salary_max: 'Əmək haqqı — maksimum',
};

export async function applyDefaultLabels(): Promise<number> {
  let filled = 0;
  for (const r of SYSTEM_ROLES) {
    const existing = await db.role.findUnique({ where: { code: r.code } });
    if (!existing) { await db.role.create({ data: { ...r, system: true } }); filled++; }
  }
  for (const f of await db.factor.findMany({ include: { options: true } })) {
    if (!f.nameEn && FACTOR_EN[f.code]) { await db.factor.update({ where: { id: f.id }, data: { nameEn: FACTOR_EN[f.code] } }); filled++; }
    for (const o of f.options) {
      const en = OPTION_EN[f.code]?.[o.label];
      if (!o.labelEn && en) { await db.factorOption.update({ where: { id: o.id }, data: { labelEn: en } }); filled++; }
    }
  }
  for (const p of await db.parameter.findMany()) {
    if (!p.nameAz && PARAMETER_AZ[p.code]) { await db.parameter.update({ where: { id: p.id }, data: { nameAz: PARAMETER_AZ[p.code] } }); filled++; }
  }
  for (const f of await db.formula.findMany()) {
    if (!f.nameAz && FORMULA_AZ[f.code]) { await db.formula.update({ where: { id: f.id }, data: { nameAz: FORMULA_AZ[f.code] } }); filled++; }
  }
  return filled;
}
