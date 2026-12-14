// Branding: colours and logo are stored in the database, audited, resettable, and have no effect
// on any calculation. Runs against a throw-away copy of the database.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { contrast, contrastWarnings, DEFAULT_COLORS, readableOn, themeVariables } from '@/lib/color';

let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let B: typeof import('@/server/branding');
const admin = { name: 'Test admin' };

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 7)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 9)]);
const SVG = Buffer.from('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#a22a2c"/></svg>');
const results = async () => (await db.assessmentResult.findMany({ orderBy: { id: 'asc' } })).map((r) => `${r.totalScore}|${r.grade}|${r.salaryMin}|${r.salaryMid}|${r.salaryMax}|${r.breakdown}`).join('\n');
let before: string;

beforeAll(async () => {
  testDb = await useTestDatabase('branding');
  db = (await import('@/server/db')).db;
  B = await import('@/server/branding');
  await db.systemBranding.deleteMany();
  before = await results();
});
afterAll(async () => {
  await db?.$disconnect();
  await testDb?.drop();
});

describe('branding', () => {
  it('starts with the default theme', async () => {
    const b = await B.getBranding();
    expect(b.isDefault).toBe(true);
    expect(b.colors).toEqual(DEFAULT_COLORS);
    expect(b.logo).toBeNull();
    expect(B.themeCss(b.colors)).toContain('--color-primary:#2a5bd0');
  });

  it('11 · an administrator can save colours; each change is audited with old and new value', async () => {
    const b = await B.saveBranding({ colors: { primaryColor: '#A22A2C', sidebarColor: '#3b0d0e' } }, admin);
    expect(b.colors.primaryColor).toBe('#a22a2c');
    expect(b.colors.sidebarColor).toBe('#3b0d0e');
    expect(b.colors.accentColor).toBe(DEFAULT_COLORS.accentColor);
    expect(b.isDefault).toBe(false);
    expect(B.themeCss(b.colors)).toContain('--color-primary:#a22a2c');
    const log = await db.auditLog.findMany({ where: { entity: 'Branding', userName: admin.name } });
    expect(log.find((l) => l.field === 'primaryColor')).toMatchObject({ oldValue: '#2a5bd0', newValue: '#a22a2c', action: 'BRANDING_CHANGE', moduleCode: 'admin' });
    expect(log.find((l) => l.field === 'sidebarColor')).toMatchObject({ oldValue: '#172a5c', newValue: '#3b0d0e' });
    expect(log.length).toBe(2); // unchanged colours are not logged
  });

  it('rejects anything that is not a #RRGGBB colour', async () => {
    for (const bad of ['red', '#12', '#gggggg', 'url(javascript:alert(1))', '#a22a2c;}body{display:none']) {
      await expect(B.saveBranding({ colors: { primaryColor: bad } }, admin)).rejects.toThrow(/not a valid color/);
    }
    expect((await B.getBranding()).colors.primaryColor).toBe('#a22a2c');
  });

  it('12 · the branding persists: a new database connection reads the saved values', async () => {
    await db.$disconnect();
    const fresh = new PrismaClient({ datasources: { db: { url: testDb.url } } });
    const row = await fresh.systemBranding.findUniqueOrThrow({ where: { id: 1 } });
    expect(row.primaryColor).toBe('#a22a2c');
    expect(row.updatedBy).toBe(admin.name);
    await fresh.$disconnect();
    expect((await B.getBranding()).colors.primaryColor).toBe('#a22a2c');
  });

  it('13 · logo upload, replacement and removal', async () => {
    let b = await B.saveBranding({ colors: {}, logo: { name: 'logo.png', bytes: PNG } }, admin);
    expect(b.logo).toMatchObject({ name: 'logo.png', mime: 'image/png' });
    expect((await B.getLogoFile())!.bytes.equals(PNG)).toBe(true);
    const firstUrl = b.logo!.url;

    await new Promise((r) => setTimeout(r, 15));
    b = await B.saveBranding({ colors: {}, logo: { name: 'new logo.jpg', bytes: JPG } }, admin);
    expect(b.logo).toMatchObject({ name: 'new logo.jpg', mime: 'image/jpeg' });
    expect(b.logo!.url).not.toBe(firstUrl); // browsers fetch the replacement
    expect((await B.getLogoFile())!.bytes.equals(JPG)).toBe(true);

    b = await B.saveBranding({ colors: {}, logo: { name: 'mark.svg', bytes: SVG } }, admin);
    expect(b.logo!.mime).toBe('image/svg+xml');

    b = await B.saveBranding({ colors: {}, removeLogo: true }, admin);
    expect(b.logo).toBeNull();
    expect(await B.getLogoFile()).toBeNull();
    expect(b.colors.primaryColor).toBe('#a22a2c'); // removing the logo keeps the colours
  });

  it('refuses unsafe, oversized and unsupported logo files; the type comes from the content, not the name', async () => {
    const svg = (inner: string) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg">${inner}</svg>`);
    for (const bad of [svg('<script>alert(1)</script>'), svg('<rect onload="alert(1)"/>'), svg('<a href="javascript:alert(1)"><rect/></a>'),
      svg('<image href="https://example.com/x.png"/>'), svg('<foreignObject><body/></foreignObject>'), svg('<style>@import url(http://x)</style>')]) {
      expect(() => B.validateLogo('x.svg', bad)).toThrow(/cannot be used as a logo/);
    }
    expect(() => B.validateLogo('big.png', Buffer.concat([PNG, Buffer.alloc(B.MAX_LOGO_BYTES)]))).toThrow(/larger than/);
    expect(() => B.validateLogo('logo.png', Buffer.from('<html><script>alert(1)</script></html>'))).toThrow(/Unsupported/);
    expect(() => B.validateLogo('logo.png', Buffer.from('MZ\x90\x00 executable'))).toThrow(/Unsupported/);
    expect(() => B.validateLogo('empty.png', Buffer.alloc(0))).toThrow(/empty/);
    expect(B.validateLogo('renamed.txt', PNG).mime).toBe('image/png');
    await expect(B.saveBranding({ colors: {}, logo: { name: 'x.svg', bytes: svg('<script/>') } }, admin)).rejects.toThrow();
    expect((await B.getBranding()).logo).toBeNull();
  });

  it('the audit log records logo changes without the image data', async () => {
    // only this test's entries: the copied database may already hold earlier branding history
    const log = await db.auditLog.findMany({ where: { entity: 'Branding', field: 'logo', userName: admin.name }, orderBy: { id: 'asc' } });
    // every branding event is a BRANDING_CHANGE; what happened to the logo is kept in the description
    expect(log.map((l) => l.action)).toEqual(['BRANDING_CHANGE', 'BRANDING_CHANGE', 'BRANDING_CHANGE', 'BRANDING_CHANGE']);
    expect(log.map((l) => l.description?.split(' ')[0])).toEqual(['CREATE', 'UPDATE', 'UPDATE', 'DELETE']);
    expect(log[0].newValue).toMatch(/^logo\.png \(1 KB, image\/png\)$/);
    expect(log[1]).toMatchObject({ oldValue: 'logo.png' });
    for (const l of log) {
      expect((l.newValue ?? '').length).toBeLessThan(200);
      expect(l.newValue ?? '').not.toContain(PNG.toString('base64').slice(0, 40));
      expect(l.userName).toBe(admin.name);
      expect(l.createdAt).toBeInstanceOf(Date);
    }
  });

  it('15 · reset to default restores the original colours and removes the logo', async () => {
    await B.saveBranding({ colors: { buttonColor: '#008800' }, logo: { name: 'logo.png', bytes: PNG } }, admin);
    const b = await B.resetBranding(admin);
    expect(b.isDefault).toBe(true);
    expect(b.colors).toEqual(DEFAULT_COLORS);
    expect(b.logo).toBeNull();
    expect(B.themeCss(b.colors)).toContain('--color-primary:#2a5bd0');
  });

  it('16 · branding changes do not touch any calculation result', async () => {
    expect(await results()).toBe(before);
  });

  it('readability: text colours are chosen automatically and poor combinations are reported', () => {
    expect(readableOn('#ffffff')).toBe('#0f172a');
    expect(readableOn('#172a5c')).toBe('#ffffff');
    expect(readableOn('#ffe600')).toBe('#0f172a');
    for (const bg of ['#ffffff', '#000000', '#a22a2c', '#ffe600', '#7f7f7f', '#2a5bd0']) expect(contrast(bg, readableOn(bg)), bg).toBeGreaterThanOrEqual(4.5);
    const vars = themeVariables({ ...DEFAULT_COLORS, sidebarColor: '#f5f5f5', buttonColor: '#ffe600' });
    expect(vars['--on-sidebar']).toBe('#0f172a');
    expect(vars['--on-button']).toBe('#0f172a');
    expect(contrastWarnings(DEFAULT_COLORS)).toEqual([]);
    expect(contrastWarnings({ ...DEFAULT_COLORS, primaryColor: '#ffe600' }).map((w) => w.key)).toContain('primaryColor');
    expect(contrastWarnings({ ...DEFAULT_COLORS, backgroundColor: '#101010' }).map((w) => w.key)).toContain('backgroundColor');
  });
});
