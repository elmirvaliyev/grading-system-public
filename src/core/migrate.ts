// Brings an existing database onto the core master-data model WITHOUT changing anything that exists:
// every step only fills empty new columns or adds missing rows, and it is safe to run again.
//
//   • organisational unit types are created from the type texts already used by the units
//     (the text stays the grading input; the new row only gives it names and an order);
//   • each unit gets a business code (OU0001 …) and its display name, keeping its id;
//   • each position gets its home unit (the deepest of unit1..unit3), keeping its id;
//   • the shared system reference lists are created with sensible starting values;
//   • job families and job categories are created from the scored texts of the positions;
//   • the company gets a business code.
// Grading tables are never written here.

import { db } from '@/server/db';
import { SYSTEM_LOOKUPS } from './lookups';
import { jobCategoryIdFor, jobFamilyIdFor, TYPE_EN, TYPE_ORDER } from './units';


type Seed = [code: string, az: string, en: string, system?: boolean][];
const LISTS: [code: string, az: string, en: string, values: Seed][] = [
  [SYSTEM_LOOKUPS.GENDER, 'Cins', 'Gender', [['M', 'Kişi', 'Male'], ['F', 'Qadın', 'Female']]],
  [SYSTEM_LOOKUPS.EMPLOYEE_STATUS, 'İşçinin statusu', 'Employee status', [['ACTIVE', 'Aktiv', 'Active', true], ['LEAVE', 'Uzunmüddətli məzuniyyətdə', 'On long-term leave'], ['TERMINATED', 'İşdən çıxıb', 'Terminated', true]]],
  [SYSTEM_LOOKUPS.EMPLOYMENT_TYPE, 'Məşğulluq növü', 'Employment type', [['PERMANENT', 'Müddətsiz', 'Permanent'], ['FIXED_TERM', 'Müddətli', 'Fixed-term'], ['PART_TIME', 'Natamam iş günü', 'Part-time'], ['INTERN', 'Təcrübəçi', 'Intern']]],
  [SYSTEM_LOOKUPS.TERMINATION_REASON, 'İşdən çıxma səbəbi', 'Termination reason', [['RESIGNATION', 'Öz istəyi ilə', 'Resignation'], ['DISMISSAL', 'İşəgötürənin təşəbbüsü ilə', 'Dismissal'], ['CONTRACT_END', 'Müqavilənin bitməsi', 'End of contract'], ['RETIREMENT', 'Pensiyaya çıxma', 'Retirement']]],
  [SYSTEM_LOOKUPS.EDUCATION_LEVEL, 'Təhsil səviyyəsi', 'Education level', [['SECONDARY', 'Orta', 'Secondary'], ['VOCATIONAL', 'Peşə', 'Vocational'], ['BACHELOR', 'Bakalavr', 'Bachelor'], ['MASTER', 'Magistr', 'Master'], ['DOCTORATE', 'Doktorantura', 'Doctorate']]],
  [SYSTEM_LOOKUPS.TRAINING_TYPE, 'Təlim növü', 'Training type', [['INTERNAL', 'Daxili', 'Internal'], ['EXTERNAL', 'Xarici', 'External'], ['ONLINE', 'Onlayn', 'Online']]],
  [SYSTEM_LOOKUPS.COMPETENCY_CATEGORY, 'Səriştə kateqoriyası', 'Competency category', [['CORE', 'Əsas', 'Core'], ['LEADERSHIP', 'Liderlik', 'Leadership'], ['FUNCTIONAL', 'Funksional', 'Functional']]],
];

export async function ensureCore(): Promise<string[]> {
  const done: string[] = [];

  // company business code
  for (const c of await db.company.findMany({ where: { code: null } })) {
    const base = c.name.normalize('NFD').replace(/[^\w]+/g, '').toUpperCase().slice(0, 20) || 'COMPANY';
    const taken = await db.company.findFirst({ where: { code: base } });
    await db.company.update({ where: { id: c.id }, data: { code: taken ? `${base}${c.id}` : base } });
    done.push(`company code for "${c.name}"`);
  }

  // unit types from the type texts in use
  const used = await db.orgUnit.groupBy({ by: ['companyId', 'type'] });
  for (const u of used) {
    if (await db.organisationalUnitType.findUnique({ where: { companyId_code: { companyId: u.companyId, code: u.type } } })) continue;
    await db.organisationalUnitType.create({ data: { companyId: u.companyId, code: u.type, nameAz: u.type || '—', nameEn: TYPE_EN[u.type] ?? (u.type || '—'), sortOrder: TYPE_ORDER[u.type] ?? 10 } });
    done.push(`unit type "${u.type}"`);
  }
  const types = await db.organisationalUnitType.findMany();
  let typed = 0, coded = 0;
  for (const unit of await db.orgUnit.findMany({ where: { OR: [{ unitTypeId: null }, { code: null }, { nameAz: null }] } })) {
    const type = types.find((t) => t.companyId === unit.companyId && t.code === unit.type);
    await db.orgUnit.update({ where: { id: unit.id }, data: {
      unitTypeId: unit.unitTypeId ?? type?.id ?? null,
      code: unit.code ?? `OU${String(unit.id).padStart(4, '0')}`,
      nameAz: unit.nameAz ?? unit.name,
    } });
    if (!unit.unitTypeId) typed++;
    if (!unit.code) coded++;
  }
  if (typed || coded) done.push(`units: ${typed} typed, ${coded} coded`);

  // home unit of each position
  const homeless = await db.position.findMany({ where: { orgUnitId: null, OR: [{ unit1Id: { not: null } }, { unit2Id: { not: null } }, { unit3Id: { not: null } }] }, select: { id: true, unit1Id: true, unit2Id: true, unit3Id: true } });
  for (const p of homeless) await db.position.update({ where: { id: p.id }, data: { orgUnitId: p.unit3Id ?? p.unit2Id ?? p.unit1Id } });
  if (homeless.length) done.push(`home unit for ${homeless.length} positions`);

  // job families and job categories from the scored texts of the positions
  const unlinked = await db.position.findMany({ where: { OR: [{ jobFamilyId: null, jobFamily: { not: '' } }, { jobCategoryId: null, positionCategory: { not: '' } }] } });
  let linked = 0;
  for (const p of unlinked) {
    const data = {
      jobFamilyId: p.jobFamilyId ?? (p.jobFamily.trim() ? await jobFamilyIdFor(db, p.companyId, p.jobFamily, p.jobFamilyGroup) : null),
      jobCategoryId: p.jobCategoryId ?? (p.positionCategory.trim() ? await jobCategoryIdFor(db, p.companyId, p.positionCategory) : null),
    };
    if (data.jobFamilyId === p.jobFamilyId && data.jobCategoryId === p.jobCategoryId) continue;
    await db.position.update({ where: { id: p.id }, data });
    linked++;
  }
  if (linked) done.push(`job family / category for ${linked} positions`);

  // shared system reference lists
  for (const [code, az, en, values] of LISTS) {
    if (await db.lookupType.findFirst({ where: { code, companyId: null } })) continue;
    await db.lookupType.create({ data: { code, nameAz: az, nameEn: en, isSystem: true, companyId: null,
      values: { create: values.map(([c, a, e, system], i) => ({ code: c, labelAz: a, labelEn: e, sortOrder: i + 1, isSystem: !!system })) } } });
    done.push(`lookup list ${code}`);
  }
  return done;
}
