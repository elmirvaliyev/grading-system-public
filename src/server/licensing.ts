// Companies (tenants), licences and the provisioning of licensed user accounts.
//
// Rules, all enforced here on the server:
//   • a licensed account is created only by a Platform Owner (provisionUser) — never by a company;
//   • only ACTIVE users count against the licence: deactivating a user releases the seat, and
//     activating (or provisioning) one needs a free seat: active users < licensed users;
//   • a suspended company cannot sign in (auth.ts) and gets no new accounts;
//   • an expired licence (business day after the expiry day) gets no new accounts; sign-in is not affected.
// Nothing here touches the grading calculation.

import { db, type Tx } from './db';
import { audit, type AuditUser } from './audit';
import bcrypt from 'bcryptjs';
import { RuleError } from './model-repo';
import { businessDay } from '@/core/business-day';

type Client = Tx | typeof db;
const hashPassword = (plain: string) => bcrypt.hash(plain, 10);

/** Commercial plans. `seats: null` = agreed individually. Payment is not part of the system. */
export const PLANS = {
  STARTER: { name: 'Starter', seats: 10 },
  BUSINESS: { name: 'Business', seats: 50 },
  ENTERPRISE: { name: 'Enterprise', seats: null },
} as const;
export type PlanCode = keyof typeof PLANS;
export const isPlan = (v: unknown): v is PlanCode => typeof v === 'string' && v in PLANS;

export const LIMIT_REACHED = 'The licensed user limit has been reached. Additional licenses are required.';

/** Licensed accounts of a company: every user of it that is not a Platform Owner. */
const seatWhere = (companyId: number) => ({ companyId, platformOwner: false });

export interface Usage { licensed: number; active: number; inactive: number; free: number; percent: number }
export async function usageOf(companyId: number, tx: Client = db): Promise<Usage> {
  const [company, active, total] = await Promise.all([
    tx.company.findUnique({ where: { id: companyId } }),
    tx.user.count({ where: { ...seatWhere(companyId), active: true } }),
    tx.user.count({ where: seatWhere(companyId) }),
  ]);
  const licensed = company?.licensedUsers ?? 0;
  return { licensed, active, inactive: total - active, free: Math.max(0, licensed - active), percent: licensed ? Math.round((active / licensed) * 100) : 0 };
}

/**
 * The licence expiry (docs/13-business-day.md §3). The expiry date is a calendar day (the form keeps it as UTC midnight)
 * and "valid until D" means valid for the whole of D in the company's time zone: the licence has expired only when the
 * company's business day is after D. No instant comparison, no fixed offset, no end-of-day time.
 */
export const expiryDay = (company: { expiryDate: Date | null }) => (company.expiryDate ? company.expiryDate.toISOString().slice(0, 10) : null);
export const isExpiredOn = (company: { expiryDate: Date | null }, day: string) => { const last = expiryDay(company); return !!last && day > last; };
/** Has the licence expired on the company's business day? Pass the transaction client when it decides a write. */
export async function isExpired(company: { id: number; expiryDate: Date | null }, client: Client = db) {
  return !!company.expiryDate && isExpiredOn(company, await businessDay(client, company.id));
}

/** Throws unless the company may take one more ACTIVE user. Call inside the transaction that adds the user. */
export async function assertFreeSeat(companyId: number, tx: Client = db) {
  const u = await usageOf(companyId, tx);
  if (u.active >= u.licensed) throw new RuleError(LIMIT_REACHED);
}

/**
 * The company whose data this installation holds. The business tables are not yet filtered by
 * company, so accounts can be provisioned only for this company; other companies can be registered
 * with their licence, but stay without users until data isolation is switched on.
 */
export async function installationCompanyId(tx: Client = db): Promise<number | null> {
  return (await tx.company.findFirst({ orderBy: { id: 'asc' }, select: { id: true } }))?.id ?? null;
}

/**
 * Brings a database that predates licensing up to date, without changing any account:
 * one company for the installation, licensed for exactly the users that are active today.
 * Idempotent; nothing existing is overwritten.
 */
export async function ensureLicensing(): Promise<string[]> {
  const done: string[] = [];
  if (!(await db.company.count())) {
    const name = (await db.systemSetting.findUnique({ where: { key: 'organisation' } }))?.value || 'Company';
    const active = await db.user.count({ where: { platformOwner: false, active: true } });
    const company = await db.company.create({ data: { name, plan: 'ENTERPRISE', licensedUsers: active, startDate: new Date() } });
    await db.user.updateMany({ where: { platformOwner: false }, data: { companyId: company.id } });
    await audit({ name: 'System', companyId: company.id }, { action: 'CREATE', entity: 'Company', entityLabel: name, newValue: `ENTERPRISE, ${active} licensed users (the accounts that existed when licensing was introduced)` });
    done.push(`company "${name}" with ${active} licensed users`);
  }
  // clearer names for the company-level administrator, only where the original names are still in place
  const adminRole = await db.role.findUnique({ where: { code: 'ADMIN' } });
  if (adminRole && adminRole.nameEn === 'Administrator' && adminRole.nameAz === 'Administrator') {
    await db.role.update({ where: { code: 'ADMIN' }, data: { nameEn: 'Company Administrator', nameAz: 'Şirkət administratoru' } });
    done.push('role name: Company Administrator');
  }
  const menu = await db.menuItem.findFirst({ where: { route: '/admin/users', titleEn: 'Users & Roles' } });
  if (menu) { await db.menuItem.update({ where: { id: menu.id }, data: { titleEn: 'Users & Access', titleAz: 'İstifadəçilər və giriş' } }); done.push('menu: Users & Access'); }
  return done;
}

const owner = (user: AuditUser): AuditUser => ({ ...user, name: `${user.name} (Platform Owner)` });

export interface CompanyInput { name: string; plan: string; licensedUsers: number; startDate: Date | null; expiryDate: Date | null; notes: string | null }
function checkCompany(input: CompanyInput): CompanyInput & { plan: PlanCode } {
  if (!input.name.trim()) throw new RuleError('Company name is required.');
  if (!isPlan(input.plan)) throw new RuleError('Unknown license plan.');
  const fixed = PLANS[input.plan].seats;
  const licensedUsers = fixed ?? input.licensedUsers;
  if (!Number.isInteger(licensedUsers) || licensedUsers < 0 || licensedUsers > 100000) throw new RuleError('The number of licensed users must be a whole number, 0 or more.');
  if (input.startDate && input.expiryDate && input.expiryDate < input.startDate) throw new RuleError('The expiry date is before the start date.');
  return { ...input, name: input.name.trim(), plan: input.plan, licensedUsers };
}

export async function createCompany(input: CompanyInput, user: AuditUser) {
  const data = checkCompany(input);
  if (await db.company.findFirst({ where: { name: data.name } })) throw new RuleError('A company with this name already exists.');
  const company = await db.company.create({ data });
  await audit(owner(user), { action: 'CREATE', entity: 'Company', entityLabel: company.name, newValue: `${data.plan}, ${data.licensedUsers} licensed users`, companyId: company.id });
  return company;
}

/** Name, plan, seats, dates. The licence can never be set below the number of active users. */
export async function updateCompany(id: number, input: CompanyInput, user: AuditUser) {
  const data = checkCompany(input);
  return db.$transaction(async (tx) => {
    const before = await tx.company.findUnique({ where: { id } });
    if (!before) throw new RuleError('Company not found.');
    const { active } = await usageOf(id, tx);
    if (data.licensedUsers < active) throw new RuleError('The license cannot be lower than the number of active users. Deactivate users first.');
    const company = await tx.company.update({ where: { id }, data });
    const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
    const entries = [
      before.licensedUsers !== data.licensedUsers ? { action: 'UPDATE', entity: 'License', entityLabel: company.name, field: 'licensedUsers', oldValue: before.licensedUsers, newValue: data.licensedUsers } : null,
      before.plan !== data.plan ? { action: 'UPDATE', entity: 'License', entityLabel: company.name, field: 'plan', oldValue: before.plan, newValue: data.plan } : null,
      day(before.expiryDate) !== day(data.expiryDate) ? { action: 'UPDATE', entity: 'License', entityLabel: company.name, field: 'expiryDate', oldValue: day(before.expiryDate), newValue: day(data.expiryDate) } : null,
      day(before.startDate) !== day(data.startDate) ? { action: 'UPDATE', entity: 'License', entityLabel: company.name, field: 'startDate', oldValue: day(before.startDate), newValue: day(data.startDate) } : null,
      before.name !== data.name ? { action: 'UPDATE', entity: 'Company', entityLabel: company.name, field: 'name', oldValue: before.name, newValue: data.name } : null,
    ].filter((e): e is NonNullable<typeof e> => !!e).map((e) => ({ ...e, companyId: id }));
    await audit(owner(user), entries, tx);
    return company;
  });
}

export async function setCompanyStatus(id: number, status: 'ACTIVE' | 'SUSPENDED', user: AuditUser) {
  const before = await db.company.findUnique({ where: { id } });
  if (!before) throw new RuleError('Company not found.');
  if (before.status === status) return before;
  const company = await db.company.update({ where: { id }, data: { status } });
  await audit(owner(user), { action: 'UPDATE', entity: 'Company', entityLabel: company.name, field: 'status', oldValue: before.status, newValue: status, companyId: id });
  return company;
}

export interface ProvisionInput { companyId: number; email: string; name: string; role: string; password: string }

/** Creates one licensed account. The caller must already have proved to be a Platform Owner. */
export async function provisionUser(input: ProvisionInput, user: AuditUser) {
  const email = input.email.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new RuleError('Enter a valid e-mail address.');
  if (!input.name.trim()) throw new RuleError('Name is required.');
  if (input.password.length < 8) throw new RuleError('Password must have at least 8 characters.');
  const passwordHash = await hashPassword(input.password);
  return db.$transaction(async (tx) => {
    const company = await tx.company.findUnique({ where: { id: input.companyId } });
    if (!company) throw new RuleError('Company not found.');
    if (company.status !== 'ACTIVE') throw new RuleError('The company is suspended; reactivate it before adding users.');
    if (await isExpired(company, tx)) throw new RuleError('The license of this company has expired; extend it before adding users.');
    if (company.id !== (await installationCompanyId(tx))) throw new RuleError('This installation holds the data of one company. Users of another company can be provisioned once data isolation between companies is enabled.');
    const role = await tx.role.findUnique({ where: { code: input.role } });
    if (!role || !role.active) throw new RuleError('Unknown role.');
    if (role.permission === 'STRUCTURE') throw new RuleError('A Structure Manager needs an organisational unit. Provision the account with another role; the Company Administrator then assigns the role and the unit.');
    if (await tx.user.findUnique({ where: { email } })) throw new RuleError('A user with this e-mail already exists.');
    // the seat check and the insert share one transaction
    await assertFreeSeat(company.id, tx);
    const created = await tx.user.create({ data: { email, name: input.name.trim(), role: role.code, passwordHash, companyId: company.id, active: true } });
    const usage = await usageOf(company.id, tx);
    await audit(owner(user), { action: 'CREATE', entity: 'User', entityLabel: email, field: 'license seat', oldValue: `${usage.active - 1} / ${usage.licensed}`, newValue: `${usage.active} / ${usage.licensed} · ${role.code} · ${company.name}`, companyId: company.id }, tx);
    return created;
  });
}

/**
 * Activates or deactivates a licensed account. Deactivation releases the seat; activation needs a
 * free one. Used by the Platform Owner and, for its own users, by the Company Administrator.
 */
export async function setUserActive(userId: number, active: boolean, actor: AuditUser & { platform?: boolean }) {
  return db.$transaction(async (tx) => {
    const u = await tx.user.findUnique({ where: { id: userId } });
    if (!u || u.platformOwner || !u.companyId) throw new RuleError('User not found.');
    if (u.active === active) return u;
    if (active) await assertFreeSeat(u.companyId, tx);
    const updated = await tx.user.update({ where: { id: u.id }, data: { active } });
    const usage = await usageOf(u.companyId, tx);
    await audit(actor.platform ? owner(actor) : actor, { action: 'UPDATE', entity: 'User', entityLabel: u.email, field: 'active', oldValue: u.active, newValue: `${active} (${usage.active} / ${usage.licensed} seats in use)`, companyId: u.companyId }, tx);
    return updated;
  });
}

/** Creates a Platform Owner account (command line only: scripts/create-platform-owner.ts). */
export async function createPlatformOwner(email: string, name: string, password: string) {
  const address = email.trim().toLowerCase();
  if (await db.user.findUnique({ where: { email: address } })) throw new RuleError('A user with this e-mail already exists.');
  if (password.length < 12) throw new RuleError('A Platform Owner password must have at least 12 characters.');
  const user = await db.user.create({ data: { email: address, name, role: 'PLATFORM_OWNER', platformOwner: true, companyId: null, passwordHash: await hashPassword(password), active: true } });
  await audit({ name: 'System' }, { action: 'CREATE', entity: 'User', entityLabel: address, newValue: 'Platform Owner' });
  return user;
}
