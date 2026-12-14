// System / bootstrap seed. Idempotent: every part is created only when it is missing, so running it
// twice changes nothing. It never creates customer master data (units, positions, employees);
// those are imported by the customer.
//
//   • system roles and the display labels of built-in items       (applyDefaultLabels)
//   • default settings
//   • the company of this installation and its licence            (SETUP_COMPANY_NAME, SETUP_LICENSED_USERS)
//   • modules, menu, default role permissions, system lookups, sample module configuration
//   • the default grading methodology (validated against Grading Rev1.xlsx), when no model exists
//   • the first Platform Owner and, optionally, the first Company Administrator (provisioned within the licence)

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { db } from '@/server/db';
import { applyDefaultLabels } from '@/server/i18n-labels';
import { ensurePlatformDefaults } from '@/platform/defaults';
import { createVersionFromDefinition } from '@/server/model-repo';
import { CURRENT_MODEL_NAME } from '@/server/excel/hidden-model';
import { audit } from '@/server/audit';
import { ensureStructureVersion } from '@/core/structure-versions';
import { createPlatformOwner, provisionUser } from '@/server/licensing';
import type { ModelDefinition } from '@/engine/types';

export const DEFAULT_MODEL_FILE = path.resolve(process.cwd(), 'prisma/seed-data/grading-model-default.json');
const SYSTEM = { name: 'System (setup)' };

export interface SeedReport { done: string[]; credentials: string[] }

const randomPassword = () => `${crypto.randomBytes(9).toString('base64url')}#${crypto.randomInt(10, 99)}`;

export async function seedSystem(env: NodeJS.ProcessEnv = process.env): Promise<SeedReport> {
  const done: string[] = [];
  const credentials: string[] = [];

  // the company of this installation first: every company-owned row (roles, modules …) refers to it
  if (!(await db.company.count())) {
    const name = env.SETUP_COMPANY_NAME || 'Company';
    const seats = Math.max(1, Number(env.SETUP_LICENSED_USERS) || 10);
    const company = await db.company.create({ data: { name, plan: 'ENTERPRISE', licensedUsers: seats, startDate: new Date() } });
    await audit(SYSTEM, { action: 'CREATE', entity: 'Company', entityLabel: name, entityId: String(company.id), moduleCode: 'platform', newValue: `ENTERPRISE, ${seats} licensed users`, companyId: company.id });
    done.push(`company "${name}" (${seats} licensed users)`);
  }
  // structure versions (docs/11, step A): every company has one active version — its live structure
  for (const c of await db.company.findMany({ select: { id: true }, orderBy: { id: 'asc' } })) {
    if ((await ensureStructureVersion(c.id, SYSTEM)).created) done.push('structure version 1');
  }
  await applyDefaultLabels();
  for (const [key, value] of [['organisation', env.SETUP_COMPANY_NAME || 'Company'], ['currency', 'AZN']]) {
    if (!(await db.systemSetting.findUnique({ where: { key } }))) { await db.systemSetting.create({ data: { key, value } }); done.push(`setting ${key}`); }
  }

  done.push(...(await ensurePlatformDefaults()));

  // default grading methodology (rules only — no positions, no assessments)
  if (!(await db.modelVersion.count())) {
    const { model } = JSON.parse(fs.readFileSync(DEFAULT_MODEL_FILE, 'utf8')) as { model: ModelDefinition };
    const id = await db.$transaction((tx) => createVersionFromDefinition(model, {
      name: CURRENT_MODEL_NAME, status: 'ACTIVE', effectiveFrom: new Date(), createdBy: SYSTEM.name,
      notes: 'Default methodology (prisma/seed-data/grading-model-default.json), validated bit-identical to Grading Rev1.xlsx.',
    }, tx), { timeout: 120000 });
    await audit(SYSTEM, { action: 'MODEL_CREATE', entity: 'Model version', entityLabel: CURRENT_MODEL_NAME, entityId: String(id), moduleCode: 'grading', modelVersionId: id, newValue: 'default methodology, ACTIVE' });
    await applyDefaultLabels();
    done.push(`grading model "${CURRENT_MODEL_NAME}"`);
  }

  // first Platform Owner (only one is created here; more are added with npm run platform:owner)
  if (!(await db.user.count({ where: { platformOwner: true } }))) {
    const email = env.SETUP_OWNER_EMAIL;
    if (email) {
      const password = env.SETUP_OWNER_PASSWORD || randomPassword();
      await createPlatformOwner(email, 'Platform Owner', password);
      done.push(`Platform Owner ${email}`);
      if (!env.SETUP_OWNER_PASSWORD) credentials.push(`Platform Owner  ${email}  /  ${password}   (shown once — change it after the first sign-in)`);
    }
  }
  // optional first Company Administrator, provisioned like any licensed account
  const adminEmail = env.SETUP_ADMIN_EMAIL;
  if (adminEmail && !(await db.user.findUnique({ where: { email: adminEmail.toLowerCase() } })) && !(await db.user.findUnique({ where: { email: adminEmail } }))) {
    const company = await db.company.findFirstOrThrow({ orderBy: { id: 'asc' } });
    const password = env.SETUP_ADMIN_PASSWORD || randomPassword();
    await provisionUser({ companyId: company.id, email: adminEmail, name: 'Company Administrator', role: 'ADMIN', password }, SYSTEM);
    done.push(`Company Administrator ${adminEmail}`);
    if (!env.SETUP_ADMIN_PASSWORD) credentials.push(`Company Admin   ${adminEmail}  /  ${password}   (shown once — change it after the first sign-in)`);
  }
  return { done, credentials };
}
