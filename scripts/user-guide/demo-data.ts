// Turns the guide's DATABASE COPY into a fictional company for documentation screenshots.
//
// Everything real is removed from the copy (positions, structures, evaluations, users, audit log,
// import history) and replaced by a small, repeatable demo dataset. The grading methodology
// (model versions, factors, options, parameters, formulas) is kept, so the screens work as in
// production. This script refuses to run on anything but the temporary copy made by run.ts.

import { ensureInitialPeriod } from '@/server/periods';
import os from 'node:os';
import path from 'node:path';
import { db, dec } from '@/server/db';
import { hashPassword } from '@/server/auth';
import { getActiveVersion, loadModel } from '@/server/model-repo';
import { resolveUnits } from '@/server/positions';
import { recalculate } from '@/server/evaluation';
import { abortTest } from '../target';

export const DEMO_USERS = {
  admin: { email: 'demo.admin@grading.local', name: 'Demo Administrator', role: 'ADMIN' },
  hr: { email: 'demo.hr@grading.local', name: 'Demo HR', role: 'HR' },
  viewer: { email: 'demo.viewer@grading.local', name: 'Demo Viewer', role: 'VIEWER' },
  structure: { email: 'demo.structure.manager@grading.local', name: 'Demo Struktur rəhbəri', role: 'STRUCTURE_MANAGER' },
} as const;

type Unit = [name: string, type: string];
const FIN: Unit = ['Maliyyə Departamenti', 'Departament'], HRD: Unit = ['İnsan Resursları Departamenti', 'Departament'];
const SALES: Unit = ['Satış Departamenti', 'Departament'], PROD: Unit = ['İstehsalat Departamenti', 'Departament'], TOP: Unit = ['Rəhbərlik', 'Rəhbərlik'];
const ACC: Unit = ['Mühasibatlıq şöbəsi', 'Şöbə'], TRE: Unit = ['Xəzinədarlıq şöbəsi', 'Şöbə'], REC: Unit = ['İşə qəbul şöbəsi', 'Şöbə'];
const REG: Unit = ['Regional satış şöbəsi', 'Şöbə'], SHOP: Unit = ['İstehsal sexi', 'Şöbə'], PACK: Unit = ['Qablaşdırma bölməsi', 'Bölmə'];

/** [pcode, title, units, position category, tier 1 (lowest) … 6 (top), headcount] — all fictional */
const POSITIONS: [string, string, Unit[], string, number, number][] = [
  ['DM-TOP-01', 'Baş direktor', [TOP], 'Strateji rəhbər', 6, 1],
  ['DM-TOP-02', 'Direktor köməkçisi', [TOP], 'Mütəxəssis', 3, 1],
  ['DM-FIN-01', 'Maliyyə direktoru', [FIN], 'Yuxarı xətt rəhbər', 6, 1],
  ['DM-FIN-02', 'Maliyyə analitiki', [FIN], 'Aparıcı mütəxəssis', 4, 2],
  ['DM-ACC-01', 'Baş mühasib', [FIN, ACC], 'Orta xətt rəhbər', 5, 1],
  ['DM-ACC-02', 'Aparıcı mühasib', [FIN, ACC], 'Aparıcı mütəxəssis', 4, 2],
  ['DM-ACC-03', 'Mühasib', [FIN, ACC], 'Mütəxəssis', 3, 4],
  ['DM-ACC-04', 'Kiçik mühasib', [FIN, ACC], 'Kiçik mütəxəssis', 2, 2],
  ['DM-TRE-01', 'Xəzinədarlıq şöbəsinin müdiri', [FIN, TRE], 'Orta xətt rəhbər', 5, 1],
  ['DM-TRE-02', 'Xəzinədar', [FIN, TRE], 'Mütəxəssis', 3, 2],
  ['DM-TRE-03', 'Kassir', [FIN, TRE], 'Texniki icraçı', 2, 3],
  ['DM-HR-01', 'İnsan resursları direktoru', [HRD], 'Yuxarı xətt rəhbər', 6, 1],
  ['DM-HR-02', 'HR mütəxəssisi', [HRD], 'Mütəxəssis', 3, 2],
  ['DM-REC-01', 'İşə qəbul şöbəsinin müdiri', [HRD, REC], 'Aşağı xətt rəhbər', 4, 1],
  ['DM-REC-02', 'İşə qəbul üzrə mütəxəssis', [HRD, REC], 'Mütəxəssis', 3, 2],
  ['DM-REC-03', 'Köməkçi', [HRD, REC], 'İxtisassız fəhlə', 1, 2],
  ['DM-SAL-01', 'Satış direktoru', [SALES], 'Yuxarı xətt rəhbər', 6, 1],
  ['DM-SAL-02', 'Satış üzrə baş mütəxəssis', [SALES], 'Baş mütəxəssis', 5, 2],
  ['DM-REG-01', 'Regional satış şöbəsinin müdiri', [SALES, REG], 'Orta xətt rəhbər', 5, 1],
  ['DM-REG-02', 'Satış nümayəndəsi', [SALES, REG], 'Mütəxəssis', 3, 8],
  ['DM-REG-03', 'Satış üzrə operator', [SALES, REG], 'Texniki icraçı', 2, 5],
  ['DM-PRD-01', 'İstehsalat direktoru', [PROD], 'Yuxarı xətt rəhbər', 6, 1],
  ['DM-PRD-02', 'Texnoloq', [PROD], 'Aparıcı mütəxəssis', 4, 2],
  ['DM-SHP-01', 'Sex rəisi', [PROD, SHOP], 'Orta xətt rəhbər', 5, 1],
  ['DM-SHP-02', 'Növbə ustası', [PROD, SHOP], 'Aşağı xətt rəhbər', 4, 3],
  ['DM-SHP-03', 'Operator', [PROD, SHOP], 'İxtisaslı fəhlə', 2, 12],
  ['DM-SHP-04', 'Köməkçi fəhlə', [PROD, SHOP], 'İxtisassız fəhlə', 1, 9],
  ['DM-PCK-01', 'Qablaşdırma bölməsinin rəhbəri', [PROD, SHOP, PACK], 'Aşağı xətt rəhbər', 4, 1],
  ['DM-PCK-02', 'Qablaşdırıcı', [PROD, SHOP, PACK], 'İxtisassız fəhlə', 1, 10],
  ['DM-PCK-03', 'Keyfiyyət nəzarətçisi', [PROD, SHOP, PACK], 'Texniki icraçı', 2, 2],
];

function guard(): string {
  const url = process.env.DATABASE_URL ?? '';
  const file = path.resolve(url.replace(/^file:/, ''));
  const inTemp = path.dirname(file).toLowerCase() === path.resolve(os.tmpdir()).toLowerCase();
  if (process.env.CHECK_ISOLATED !== '1' || !inTemp || !path.basename(file).startsWith('grading-guide-')) {
    abortTest(`demo data may only be written to the guide's temporary database copy, not to "${url}".`);
  }
  return file;
}

async function main() {
  const file = guard();
  const password = process.env.GUIDE_PASSWORD;
  if (!password || password.length < 12) abortTest('GUIDE_PASSWORD is not set (run.ts creates a random one for each run).');
  const version = await getActiveVersion();
  if (!version) throw new Error('The copy has no active model.');
  const model = await loadModel(version.id);
  const period = await db.$transaction((tx) => ensureInitialPeriod(tx, version.id, DEMO_USERS.hr.name));

  // 1. remove everything that came from the real system
  await db.auditLog.deleteMany();
  await db.importRun.deleteMany();
  await db.attachment.deleteMany();
  await db.entityRecord.deleteMany();
  await db.assessment.deleteMany(); // inputs and results go with it
  await db.position.deleteMany();
  await db.userStructureAccess.deleteMany();
  for (const level of [3, 2, 1]) await db.orgUnit.deleteMany({ where: { level } });
  await db.permissionGrant.deleteMany({ where: { subjectType: 'USER' } });
  await db.user.deleteMany();
  // one demo company, licensed for one account more than it uses
  const company = (await db.company.findFirstOrThrow({ orderBy: { id: 'asc' } })).id;
  await db.company.deleteMany({ where: { id: { not: company } } });
  await db.company.update({ where: { id: company }, data: { name: 'Demo Şirkət', plan: 'ENTERPRISE', licensedUsers: Object.keys(DEMO_USERS).length + 1, status: 'ACTIVE', startDate: new Date('2026-01-01T00:00:00Z'), expiryDate: new Date('2026-12-31T00:00:00Z') } });
  await db.systemSetting.deleteMany({ where: { key: { startsWith: 'import.mapping.' } } });
  await db.systemBranding.updateMany({ data: { updatedBy: DEMO_USERS.admin.name } });
  // a report setting that names a real site; in the copy it points at a demo unit instead
  await db.parameter.updateMany({ where: { code: 'report_split_unit' }, data: { value: PROD[0] } });

  // 2. demo users (one password, generated for this run and never written to the repository)
  const passwordHash = await hashPassword(password!);
  for (const u of Object.values(DEMO_USERS)) await db.user.create({ data: { email: u.email, name: u.name, role: u.role, passwordHash, locale: 'az', companyId: company } });

  // 3. demo structure and positions, answered by seniority tier
  const answerFactors = model.factors.filter((f) => f.kind === 'INDICATOR' && f.sourceType === 'ANSWER' && f.active);
  const families = (model.factors.find((f) => f.attributeKey === 'job_family')?.options ?? []).filter((o) => o.active).map((o) => o.label);
  const categories = new Set((model.factors.find((f) => f.attributeKey === 'position_category')?.options ?? []).map((o) => o.label));
  let n = 0;
  for (const [pcode, title, units, category, tier, headcount] of POSITIONS) {
    if (categories.size && !categories.has(category)) console.log(`  note: "${category}" is not a scoring category of the active model`);
    const [u1, u2, u3] = units;
    const ids = await resolveUnits(db, { unit1Name: u1[0], unit1Type: u1[1], unit2Name: u2?.[0] ?? '', unit2Type: u2?.[1] ?? '', unit3Name: u3?.[0] ?? '', unit3Type: u3?.[1] ?? '' });
    const salary = 420 + tier * tier * 185 + (n % 7) * 23; // fictional
    const position = await db.position.create({ data: {
      pcode, rowNo: ++n, title, titleDetail: title, categoryL1: tier >= 4 ? 'Rəhbər heyət' : 'Qulluqçu', categoryL2: category, positionCategory: category,
      jobFamilyGroup: 'Demo', jobFamily: families.length ? families[n % families.length] : '', headcount,
      currentBudget: dec(salary * headcount), marketMin: dec(Math.round(salary * 0.9)), marketMax: dec(Math.round(salary * 1.25)), ...ids,
    } });
    const inputs = answerFactors.map((f, i) => {
      const options = f.options.filter((o) => o.active).sort((a, b) => a.coefficient - b.coefficient);
      const at = Math.round(((tier - 1) / 5) * (options.length - 1) + (((n + i) % 3) - 1) * 0.6);
      return { factorCode: f.code, value: options[Math.min(options.length - 1, Math.max(0, at))]?.label ?? null };
    });
    await db.assessment.create({ data: { positionId: position.id, periodId: period.id, modelVersionId: version.id, createdBy: DEMO_USERS.hr.name, inputs: { create: inputs } } });
  }
  const calc = await recalculate(period);

  // 4. the demo structure manager sees the Finance department with its child units
  const finance = await db.orgUnit.findFirstOrThrow({ where: { name: FIN[0], level: 1 } });
  const sm = await db.user.findUniqueOrThrow({ where: { email: DEMO_USERS.structure.email } });
  await db.userStructureAccess.create({ data: { userId: sm.id, orgUnitId: finance.id, includeChildren: true } });

  console.log(`Demo data written to ${path.basename(file)}: ${POSITIONS.length} positions, ${await db.orgUnit.count()} units, ${Object.keys(DEMO_USERS).length} users; ${calc.positions} positions evaluated.`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
