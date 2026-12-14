// Licensing over HTTP, on the isolated database copy ("npm run check:license"):
// a Company Administrator cannot create users — not from the screen and not by posting the
// provisioning form directly; the Platform Owner can, within the licence; deactivation frees a seat;
// suspension locks a company out, whatever the dates; the expiry day itself is valid, the day after it is not;
// the Platform Owner sees no company data.

import { db } from '@/server/db';
import { createPlatformOwner, installationCompanyId, LIMIT_REACHED, usageOf } from '@/server/licensing';
import { addDays, businessDay, dateOfDay } from '@/core/business-day';
import { assertTarget, BASE, check, finish, get, signIn, status, submit } from './http-harness';

const OWNER = { email: 'owner.check@grading.local', password: 'Owner#Check-2026x' };
const redirected = async (page: string, cookie: string) => { const res = await fetch(BASE + page, { headers: { cookie }, redirect: 'manual' }); return res.status === 307 ? res.headers.get('location') ?? '' : `(${res.status})`; };

async function main() {
  await assertTarget();
  await db.user.updateMany({ data: { locale: 'en' } });
  await createPlatformOwner(OWNER.email, 'Check Owner', OWNER.password);
  const companyId = (await installationCompanyId())!;
  const company = await db.company.findUniqueOrThrow({ where: { id: companyId } });
  // earlier checks of the same run put accounts straight into this copy; start from a full licence
  await db.company.update({ where: { id: companyId }, data: { licensedUsers: await db.user.count({ where: { companyId, platformOwner: false, active: true } }) } });
  const start = await usageOf(companyId);
  const before = (await db.user.findMany({ where: { platformOwner: false }, orderBy: { id: 'asc' } })).map((u) => `${u.email}|${u.role}|${u.active}`).join('\n');

  const admin = await signIn('admin@grading.local', 'Admin#2026'), hr = await signIn('hr@grading.local', 'HrUser#2026'), owner = await signIn(OWNER.email, OWNER.password);
  check(admin.length > 40 && hr.length > 40 && owner.length > 40, 'Company Administrator, HR user and Platform Owner sign in');
  check(start.licensed >= start.active && start.active > 0, `existing users are licensed: ${start.active} / ${start.licensed}`);
  const page = `/platform/companies/${companyId}`;

  // --- the Platform Owner area is closed to company roles, and the company screens to the owner -----
  for (const p of ['/platform', page, '/platform/users', '/platform/audit', '/platform/account']) {
    check((await status(p, owner)) === 200, `Platform Owner opens ${p}`);
    check((await redirected(p, admin)).includes('denied'), `Company Administrator is refused ${p}`);
  }
  check((await redirected('/positions', owner)).endsWith('/platform') && (await redirected('/admin/users', owner)).endsWith('/platform') && (await redirected('/', owner)).endsWith('/platform'), 'the Platform Owner is kept out of company screens (sent to the platform area)');
  check((await fetch(`${BASE}/api/export?type=grading`, { headers: { cookie: owner } })).status === 403, 'the Platform Owner cannot export company data');

  // --- 1, 2: the Company Administrator cannot create users ----------------------------------------
  // React separates adjacent texts with empty comments
  const usersPage = (await get('/admin/users', admin)).replace(/<!-- -->/g, '');
  check(!usersPage.includes('name="email"') && !usersPage.includes('Add user') && !usersPage.includes('Provision user'), '1 · the Users & Access screen has no Add / Create / Invite user');
  check(usersPage.includes('Licensed users') && usersPage.includes(`${start.active} / ${start.licensed}`) && usersPage.includes('contact the system provider'), 'the screen shows the read-only license indicator');
  check(!usersPage.includes('Platform Owner') && !usersPage.includes(OWNER.email) && !(await get('/admin/access', admin)).includes('Check Owner'), 'Platform Owner accounts and the platform role do not appear in the company screens');
  // raise the licence by two seats, as the owner, through the real form
  await submit(page, ['name="licensedUsers"', 'Save license'], { plan: 'ENTERPRISE', licensedUsers: String(start.active + 1) }, { cookie: owner });
  check((await usageOf(companyId)).licensed === start.active + 1, 'Platform Owner changes the license count');
  const replay = await submit(page, ['name="email"', 'name="password"'], { email: 'sneaky@grading.local', name: 'Sneaky', role: 'VIEWER', password: 'Sneaky#12345' }, { cookie: admin, htmlCookie: owner });
  check(replay.body.includes('Only the Platform Owner can do this') && !(await db.user.findUnique({ where: { email: 'sneaky@grading.local' } })), '2 · a Company Administrator posting the provisioning form directly is refused');
  const hrRow = await db.user.findUniqueOrThrow({ where: { email: 'hr@grading.local' } });
  const adminRow = await db.user.findUniqueOrThrow({ where: { email: 'admin@grading.local' } });
  const oldPath = await submit('/admin/users', [`name="id" value="${hrRow.id}"`, 'name="role"'], { email: 'sneaky2@grading.local', name: 'Sneaky 2', password: 'Sneaky#12345' }, { cookie: admin, omit: ['id'] });
  check(oldPath.body.includes('provisioned by the system provider') && !(await db.user.findUnique({ where: { email: 'sneaky2@grading.local' } })), '2 · the old "save user" action no longer creates accounts');
  const licenseReplay = await submit(page, ['name="licensedUsers"', 'Save license'], { licensedUsers: '500' }, { cookie: admin, htmlCookie: owner });
  check(licenseReplay.body.includes('Only the Platform Owner') && (await usageOf(companyId)).licensed === start.active + 1, 'a Company Administrator cannot raise the license count');

  // --- 3, 4: the Platform Owner provisions, within the licence -------------------------------------
  const a = { email: 'seat.a@grading.local', name: 'Seat A', role: 'VIEWER', password: 'SeatA#12345' };
  await submit(page, ['name="email"', 'name="password"'], a, { cookie: owner });
  const userA = await db.user.findUnique({ where: { email: a.email } });
  check(!!userA && userA.companyId === companyId && userA.active && !userA.platformOwner, '3 · Platform Owner provisions a licensed user');
  check((await signIn(a.email, a.password)).length > 40, 'the provisioned user can sign in');
  const full = await submit(page, ['name="email"', 'name="password"'], { email: 'seat.b@grading.local', name: 'Seat B', role: 'VIEWER', password: 'SeatB#12345' }, { cookie: owner });
  check(full.body.includes(LIMIT_REACHED) && !(await db.user.findUnique({ where: { email: 'seat.b@grading.local' } })), `4 · at ${start.active + 1} / ${start.active + 1} a further user is refused on the server`);
  const lower = await submit(page, ['name="licensedUsers"', 'Save license'], { plan: 'ENTERPRISE', licensedUsers: String(start.active) }, { cookie: owner });
  check(lower.body.includes('cannot be lower than the number of active users'), 'the license cannot be set below the active users');

  // --- 5: deactivation releases the seat ---------------------------------------------------------------
  await submit('/admin/users', [`value="${userA!.id}"`, 'Deactivate'], {}, { cookie: admin });
  check(!(await db.user.findUniqueOrThrow({ where: { id: userA!.id } })).active && (await usageOf(companyId)).free === 1, '5 · the Company Administrator deactivates a user and a seat becomes free');
  await submit(page, ['name="email"', 'name="password"'], { email: 'seat.b@grading.local', name: 'Seat B', role: 'VIEWER', password: 'SeatB#12345' }, { cookie: owner });
  check(!!(await db.user.findUnique({ where: { email: 'seat.b@grading.local' } })), '5 · the Platform Owner provisions a replacement');
  const back = await submit('/admin/users', [`value="${userA!.id}"`, 'Activate'], {}, { cookie: admin });
  check(back.body.includes(LIMIT_REACHED) && !(await db.user.findUniqueOrThrow({ where: { id: userA!.id } })).active, 'reactivating the old account is refused while the license is full');

  // --- 6: existing access keeps working -----------------------------------------------------------
  const now = (await db.user.findMany({ where: { platformOwner: false, email: { endsWith: '@grading.local' }, NOT: { email: { startsWith: 'seat.' } } }, orderBy: { id: 'asc' } })).map((u) => `${u.email}|${u.role}|${u.active}`).join('\n');
  check(now === before, '6 · the existing users kept their roles and status');
  check((await status('/positions', hr)) === 200 && (await status('/import', hr)) === 200 && (await status('/admin', hr)) === 307 && (await status('/admin/users', admin)) === 200, '6 · existing roles open and are refused the same pages as before');
  await submit('/admin/users', [`name="id" value="${hrRow.id}"`, 'name="role"'], { name: 'HR User (edited)' }, { cookie: admin });
  check((await db.user.findUniqueOrThrow({ where: { id: hrRow.id } })).name === 'HR User (edited)', 'the Company Administrator still edits provisioned users');

  // --- the expiry day is valid in full (docs/13-business-day.md §3) ------------------------------------
  // the day is the company's business day from the database, as the server decides it (the real clock: only the
  // relation of the expiry to today matters, so the hour of the run does not)
  const today = await businessDay(db, companyId), yesterday = addDays(dateOfDay(today), -1).toISOString().slice(0, 10);
  // the start date of this copy may be today: it is set aside for the scenario (an expiry before the start is refused) and put back afterwards
  const startDay = (await db.company.findUniqueOrThrow({ where: { id: companyId } })).startDate?.toISOString().slice(0, 10) ?? '';
  await db.company.update({ where: { id: companyId }, data: { licensedUsers: { increment: 1 } } });
  const saved = await submit(page, ['name="licensedUsers"', 'Save license'], { plan: 'ENTERPRISE', licensedUsers: String((await usageOf(companyId)).licensed), startDate: '', expiryDate: today }, { cookie: owner });
  check(saved.res.status < 400 && (await db.company.findUniqueOrThrow({ where: { id: companyId } })).expiryDate?.toISOString() === `${today}T00:00:00.000Z`, `the Platform Owner sets the expiry date to today (${today}); it is kept as the day`);
  const onDay = (await get(page, owner)).replace(/<!-- -->/g, '');
  check(!onDay.includes('has expired') && onDay.includes('Valid through the whole of this day'), 'on the expiry day the license is valid; the form says the expiry day is included');
  check(!(await get('/platform', owner)).replace(/<!-- -->/g, '').includes('expired</span>'), 'the companies list does not mark it expired on its last day');
  const usersOnDay = (await get('/admin/users', admin)).replace(/<!-- -->/g, '');
  check(usersOnDay.includes(`valid through ${today} (inclusive)`) && !usersOnDay.includes('— expired'), 'the Company Administrator sees "valid through <day> (inclusive)", not expired');
  await submit(page, ['name="email"', 'name="password"'], { email: 'seat.c@grading.local', name: 'Seat C', role: 'VIEWER', password: 'SeatC#12345' }, { cookie: owner });
  check(!!(await db.user.findUnique({ where: { email: 'seat.c@grading.local' } })), 'on the expiry day the Platform Owner still provisions a user');
  await submit(page, ['name="licensedUsers"', 'Save license'], { plan: 'ENTERPRISE', licensedUsers: String((await usageOf(companyId)).licensed + 1), startDate: '', expiryDate: yesterday }, { cookie: owner });
  const after = (await get(page, owner)).replace(/<!-- -->/g, '');
  check(after.includes(`valid through ${yesterday} (inclusive) and has expired`) && (await get('/platform', owner)).includes('expired</span>'), `the day after the expiry day (${yesterday}) the license has expired, on the company page and in the list`);
  const late = await submit(page, ['name="email"', 'name="password"'], { email: 'seat.d@grading.local', name: 'Seat D', role: 'VIEWER', password: 'SeatD#12345' }, { cookie: owner });
  check(late.body.includes('has expired; extend it') && !(await db.user.findUnique({ where: { email: 'seat.d@grading.local' } })), 'after the expiry day provisioning is refused on the server');
  check((await signIn('hr@grading.local', 'HrUser#2026')).length > 40 && (await status('/positions', admin)) === 200 && (await get('/admin/users', admin)).replace(/<!-- -->/g, '').includes('— expired'), 'as before, an expired license does not lock out sign-in or open sessions (only suspension does)');
  await submit(page, ['name="licensedUsers"', 'Save license'], { plan: 'ENTERPRISE', licensedUsers: String((await usageOf(companyId)).licensed), startDate: startDay, expiryDate: '2099-12-31' }, { cookie: owner });
  check(((await db.company.findUniqueOrThrow({ where: { id: companyId } })).startDate?.toISOString().slice(0, 10) ?? '') === startDay, 'the start date is back as it was');

  await submit(page, ['name="suspend"', 'Suspend company'], {}, { cookie: owner });
  check((await db.company.findUniqueOrThrow({ where: { id: companyId } })).status === 'SUSPENDED', 'Platform Owner suspends the company');
  check((await redirected('/', admin)).includes('/login'), 'a signed-in user of a suspended company is signed out at once');
  const refused = await submit('/login', 'name="email"', { email: 'admin@grading.local', password: 'Admin#2026' });
  check((await db.company.findUniqueOrThrow({ where: { id: companyId } })).expiryDate!.getTime() > Date.now() && refused.body.includes('Access for your company is suspended') && !/grading_session=ey/.test(refused.res.headers.get('set-cookie') ?? ''), 'users of a suspended company cannot sign in, although the license is valid by date');
  check((await status('/platform', owner)) === 200, 'the Platform Owner is not affected');
  await submit(page, ['name="suspend"', 'Reactivate company'], {}, { cookie: owner });
  check((await signIn('admin@grading.local', 'Admin#2026')).length > 40, 'after reactivation the company users sign in again');
  await submit(page, ['name="licensedUsers"', 'Save license'], { plan: 'ENTERPRISE', licensedUsers: String((await usageOf(companyId)).licensed), expiryDate: '' }, { cookie: owner });
  check((await db.company.findUniqueOrThrow({ where: { id: companyId } })).expiryDate === null, 'without an expiry date the license does not expire (as before)');

  // --- another company: registered with its licence, but no users until data isolation exists -------
  await submit('/platform', ['name="plan"', 'Create company'], { name: 'Baku Steel Company', plan: 'STARTER' }, { cookie: owner });
  const other = await db.company.findFirst({ where: { name: 'Baku Steel Company' } });
  check(!!other && other.licensedUsers === 10 && other.plan === 'STARTER', 'Platform Owner registers a company on the Starter plan (10 users)');
  const list = await get('/platform', owner);
  check(list.includes('Baku Steel Company') && list.includes(company.name), 'the companies list shows plan, licensed and active users');
  const foreign = await submit(`/platform/companies/${other!.id}`, ['name="licensedUsers"', 'Save license'], { plan: 'BUSINESS' }, { cookie: owner });
  check(foreign.res.status < 400 && (await db.company.findUniqueOrThrow({ where: { id: other!.id } })).licensedUsers === 50, 'its plan can be changed (Business: 50 users)');
  check(!(await get(`/platform/companies/${other!.id}`, owner)).includes('name="password"'), 'users cannot be provisioned for a company whose data is not isolated yet');

  // --- 11: audit -----------------------------------------------------------------------------------
  const log = await db.auditLog.findMany({ where: { userName: 'Check Owner (Platform Owner)' } });
  const has = (entity: string, field: string, label?: string) => log.some((r) => r.entity === entity && r.field === field && (!label || r.entityLabel === label));
  check(has('License', 'licensedUsers', company.name) && has('User', 'license seat', a.email) && has('Company', 'status', company.name) && has('License', 'plan', 'Baku Steel Company'), '11 · license changes, provisioning and suspension are audited with the Platform Owner and the company');
  check((await db.auditLog.count({ where: { entity: 'User', entityLabel: a.email, field: 'active', userName: adminRow.name } })) === 1, '11 · the deactivation by the Company Administrator is audited');
  const trail = await get('/platform/audit', owner);
  check(trail.includes(a.email) && trail.includes('Check Owner (Platform Owner)'), 'the license log shows the events');

  await finish('license');
}

main().catch(async (e) => { console.error(e); await db.$disconnect(); process.exit(1); });
