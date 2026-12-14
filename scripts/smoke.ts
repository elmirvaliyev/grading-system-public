// Smoke test (read-only requests). Run with "npm run check:pages", which serves a copy of the database:
// signs in as each role and requests every page and export, checking status codes and access rules.

import fs from 'node:fs';
import path from 'node:path';
import { SignJWT } from 'jose';
import { db } from '@/server/db';

import { assertTarget } from './target';

let BASE = '';

async function cookieFor(email: string) {
  const env = fs.readFileSync(path.resolve(__dirname, '../.env'), 'utf8');
  const secret = /AUTH_SECRET="([^"]+)"/.exec(env)![1];
  const user = await db.user.findUniqueOrThrow({ where: { email } });
  const token = await new SignJWT({ uid: user.id }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('10m').sign(new TextEncoder().encode(secret));
  return `grading_session=${token}`;
}

async function main() {
  BASE = await assertTarget();
  const admin = await cookieFor('admin@grading.local'), viewer = await cookieFor('viewer@grading.local');
  const a = await db.assessment.findFirstOrThrow({ orderBy: { id: 'asc' } });
  const v = await db.modelVersion.findFirstOrThrow({ orderBy: { id: 'asc' } });
  const pages = ['/', '/positions', `/positions/${a.positionId}`, '/positions/new', '/evaluation', `/evaluation/${a.positionId}`, '/grading', `/grading/${a.id}`,
    '/grade-structure', '/salary-structure', '/budget', '/reports', '/what-if', '/admin', '/audit', '/settings',
    ...(await db.modelVersion.findMany()).flatMap((x) => [`/admin/models/${x.id}?tab=factors`, `/what-if?s=${x.id}`]),
    '/what-if/compare', '/structures', '/import', '/import/history', '/api/import/template?type=positions', '/api/identity', '/admin/users', '/admin/branding', '/admin/modules', '/admin/menu', '/admin/pages', '/admin/entities', '/admin/workflows', '/admin/access',
    ...(await db.page.findMany({ where: { status: 'PUBLISHED' } })).map((x) => `/p/${x.slug}`), ...(await db.page.findMany()).map((x) => `/admin/pages/${x.id}`),
    // an inactive entity has no record screens (only its configuration page)
    ...(await db.entity.findMany()).flatMap((x) => (x.active ? [`/e/${x.code}`, `/admin/entities/${x.id}`, `/api/records/export?entity=${x.code}`] : [`/admin/entities/${x.id}`])),
    '/core/employees', '/core/employees/new', '/core/data-quality', '/admin/lookups', '/admin/lookups?tab=unit-types', '/api/core/export?kind=employees', '/api/core/export?kind=assignments', '/api/core/export?kind=units', '/api/core/export?kind=lookups',
    ...(await db.factor.findMany({ where: { code: 'leadership_experience' } })).map((f) => `/api/export?type=answers-template&v=${f.modelVersionId}&indicator=${f.code}`),
    ...['overview', 'factors', 'options', 'parameters', 'formulas', 'grades', 'salary'].map((t) => `/admin/models/${v.id}?tab=${t}`),
    ...['assessments', 'grading', 'positions', 'structure', 'budget', 'breakdowns', 'matrix'].map((t) => `/api/export?type=${t}&v=${v.id}`), `/api/export?type=breakdown&assessment=${a.id}`];
  let failed = 0;
  const check = (ok: boolean, msg: string) => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); };

  for (const p of pages) {
    const res = await fetch(BASE + p, { headers: { cookie: admin }, redirect: 'manual' });
    const body = p.startsWith('/api') ? '' : await res.text();
    const size = p.startsWith('/api') ? (await res.arrayBuffer()).byteLength : body.length;
    check(res.status === 200 && !/Application error|Internal Server Error/.test(body) && size > (p === '/api/identity' ? 20 : 500), `admin ${res.status} ${p} (${size} bytes)`);
  }
  // access control
  for (const p of ['/admin', '/audit', `/admin/models/${v.id}`, '/admin/users', '/admin/branding']) {
    const res = await fetch(BASE + p, { headers: { cookie: viewer }, redirect: 'manual' });
    const html = await res.text();
    // Next streams the redirect either as a 307 or inside the RSC payload
    check(res.status === 307 || html.includes('NEXT_REDIRECT') || html.includes('/?denied=1'), `viewer is refused ${p} (${res.status})`);
  }
  // every link a role sees in the sidebar must open for that role (no item that leads to a refusal)
  const unit = await db.orgUnit.findFirstOrThrow({ where: { level: 1 } });
  await db.user.upsert({ where: { email: 'menu.sm@grading.local' }, update: {}, create: { email: 'menu.sm@grading.local', name: 'Menu SM', role: 'STRUCTURE_MANAGER', passwordHash: 'x', structureAccess: { create: { orgUnitId: unit.id } } } });
  await db.user.updateMany({ data: { prefs: '{}' } }); // all menu sections open
  for (const [role, email] of [['admin', 'admin@grading.local'], ['hr', 'hr@grading.local'], ['viewer', 'viewer@grading.local'], ['structure manager', 'menu.sm@grading.local']]) {
    const cookie = await cookieFor(email);
    const home = await (await fetch(BASE + '/', { headers: { cookie } })).text();
    const links = [...new Set([...home.matchAll(/<a [^>]*data-nav-link[^>]*>/g)].map((m) => /href="([^"]+)"/.exec(m[0])?.[1]).filter((h): h is string => !!h))];
    const refused: string[] = [];
    for (const href of links) {
      const res = await fetch(BASE + href, { headers: { cookie }, redirect: 'manual' });
      const html = await res.text();
      if (res.status !== 200 || html.includes('/?denied=1')) refused.push(`${href} (${res.status})`);
    }
    check(links.length > 3 && refused.length === 0, `${role}: all ${links.length} menu links open${refused.length ? ` — refused: ${refused.join(', ')}` : ''}`);
    if (role === 'structure manager') check(!links.includes('/what-if') && !links.includes('/import') && !links.some((l) => l.startsWith('/admin')), 'structure manager does not see What-If, Import or the Admin Panel in the menu');
    if (role === 'structure manager') for (const p of ['/what-if', '/import', '/admin', '/audit']) {
      const res = await fetch(BASE + p, { headers: { cookie }, redirect: 'manual' });
      check(res.status === 307 || (await res.text()).includes('/?denied=1'), `structure manager is still refused ${p} by direct address (${res.status})`);
    }
    if (role === 'viewer') check(!links.includes('/import'), 'viewer does not see Import in the menu');
    if (role === 'hr') check(links.includes('/import'), 'HR user sees Import in the menu');
  }
  for (const p of ['/', '/grading', '/api/export?type=grading']) {
    const res = await fetch(BASE + p, { redirect: 'manual' });
    const html = await res.text();
    check(res.status === 307 || res.status === 401 || html.includes('/login'), `anonymous is refused ${p} (${res.status})`);
  }
  console.log(failed ? `\n${failed} check(s) failed` : '\nAll smoke checks passed');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
