// Competencies, stage G1 (docs/12-position-competencies-plan.md) on an isolated test database: the system scale and the
// rights set up idempotently, one competency on several positions with different required levels, a new scale and an
// invalid level, a used scale version locked (a change = a new version), profile versions with dates (no overlap, the
// version in force on a day), duplicates, another company, the structure scope, a stale plan, a PCODE change and a
// deactivated position keeping the profile, a new position not inheriting by name, the employee → assignment →
// profile resolution prepared for G2 — and grading results and period snapshots untouched throughout.

import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';

const user = { name: 'Competency test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let C: typeof import('@/core/competencies');

const d = (s: string) => new Date(`${s}T00:00:00Z`);
const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
/** What the competency stage must never touch: grading results, assessments, periods and their snapshots. */
const grading = async () => hash([
  await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' } }), await db.assessment.findMany({ orderBy: { id: 'asc' } }),
  await db.periodSnapshot.findMany({ orderBy: { id: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }), await db.evaluationPeriod.findMany({ orderBy: { id: 'asc' } }),
]);

describe('competency library, scales and position profiles (isolated test database)', () => {
  let g0: string;
  let std: NonNullable<Awaited<ReturnType<typeof import('@/core/competencies').currentScaleVersion>>>;
  let positions: { id: number; pcode: string; title: string }[];
  let comm: { id: number; code: string };
  const level = (score: string) => std.levels.find((l) => l.score === score)!;
  const plan = (competencyId: number, ids: number[], levelId: number, weight: string | null = null, scope: import('@/server/scope').Scope = null) => C.planLinks(db, 1, scope, competencyId, ids, levelId, weight);
  const link = async (competencyId: number, ids: number[], levelId: number, weight: string | null = null) => {
    const p = await plan(competencyId, ids, levelId, weight);
    return C.applyLinks(1, null, competencyId, ids, levelId, weight, p.stamp, user);
  };
  const draftOf = (positionId: number) => db.positionCompetencyProfile.findFirst({ where: { positionId, status: 'DRAFT' }, include: { items: { include: { requiredLevel: true } } } });

  beforeAll(async () => {
    testDb = await useTestDatabase('competencies');
    db = (await import('@/server/db')).db;
    C = await import('@/core/competencies');
    g0 = await grading();
    positions = await db.position.findMany({ where: { companyId: 1, active: true }, orderBy: { id: 'asc' }, take: 6, select: { id: true, pcode: true, title: true } });
  }, 120000);
  afterAll(async () => {
    await db?.$disconnect();
    await testDb?.drop();
  });

  it('setup: the system scale 1–5 (active, unlocked, explanations to edit), HR rights and the menu — idempotent', async () => {
    const s = await db.competencyScale.findUniqueOrThrow({ where: { companyId_code: { companyId: 1, code: C.SYSTEM_SCALE_CODE } } });
    expect(s.isSystem).toBe(true);
    std = (await C.currentScaleVersion(db, s.id))!;
    expect([std.no, std.status, std.lockedAt]).toEqual([1, 'ACTIVE', null]);
    expect(std.levels.map((l) => l.score)).toEqual(['1', '2', '3', '4', '5']);
    expect(std.levels.every((l) => l.nameAz && l.nameEn && l.descriptionAz && l.descriptionEn)).toBe(true);
    const grants = await db.permissionGrant.findMany({ where: { subjectType: 'ROLE', subjectKey: 'HR', resource: 'module:competency' } });
    expect(grants.map((g) => g.action).sort()).toEqual(['APPROVE', 'CREATE', 'EDIT', 'VIEW']);
    expect(await db.permissionGrant.count({ where: { subjectType: 'ROLE', subjectKey: { in: ['VIEWER', 'STRUCTURE_MANAGER'] }, resource: { startsWith: 'module:competency' } } })).toBe(0);
    expect(await db.menuItem.count({ where: { route: { in: ['/competencies', '/competencies/scales', '/competencies/profiles'] } } })).toBe(3);
    // decision 8: the sample module is out of the menu, its data and pages stay
    const perf = await db.module.findUniqueOrThrow({ where: { code: 'performance' } });
    expect(await db.menuItem.count({ where: { moduleId: perf.id, parentId: null, visible: true } })).toBe(0);
    expect(await db.entity.count({ where: { moduleId: perf.id } })).toBeGreaterThan(0);
    const { ensurePlatformDefaults } = await import('@/platform/defaults');
    const before = hash([await db.competencyScale.findMany(), await db.permissionGrant.findMany({ orderBy: { id: 'asc' } }), await db.menuItem.findMany({ orderBy: { id: 'asc' } })]);
    expect((await ensurePlatformDefaults()).filter((x) => /competenc|Performance/.test(x))).toEqual([]);
    expect(hash([await db.competencyScale.findMany(), await db.permissionGrant.findMany({ orderBy: { id: 'asc' } }), await db.menuItem.findMany({ orderBy: { id: 'asc' } })])).toBe(before);
  });

  it('library: an automatic fixed code, a category of the competency category list, an active scale', async () => {
    const cat = await db.lookupValue.findFirstOrThrow({ where: { type: { code: 'COMPETENCY_CATEGORY' }, code: 'CORE' } });
    comm = await C.saveCompetency(1, null, { nameAz: 'Ünsiyyət', nameEn: 'Communication', descriptionAz: null, descriptionEn: null, categoryId: cat.id, scaleId: std.scaleId, active: true }, user);
    expect(comm.code).toBe('SR000001'); // issued by the server, the first of the company
    const gender = await db.lookupValue.findFirstOrThrow({ where: { type: { code: 'GENDER' } } });
    await expect(C.saveCompetency(1, null, { nameAz: 'x', nameEn: 'x', descriptionAz: null, descriptionEn: null, categoryId: gender.id, scaleId: std.scaleId, active: true }, user)).rejects.toThrow('competency category');
    await expect(db.competency.create({ data: { companyId: 1, code: 'X2', nameAz: 'x', nameEn: 'x', categoryId: gender.id, scaleId: std.scaleId, createdBy: 't' } })).rejects.toThrow('competency category list');
    await expect(db.competency.update({ where: { id: comm.id }, data: { code: 'OTHER' } })).rejects.toThrow('keeps its code');
    expect(await db.auditLog.count({ where: { entity: 'Competency', entityLabel: comm.code, action: 'CREATE' } })).toBe(1);
  });

  it('one competency, several positions, different required levels; the plan says what happens per position', async () => {
    const [a, b, c] = positions;
    const p = await plan(comm.id, [a.id, b.id], level('3').id);
    expect(p.rows.map((r) => r.state)).toEqual(['NEW_PROFILE', 'NEW_PROFILE']);
    expect(p.rows[0].pcode).toBe(a.pcode);
    expect(await db.positionCompetencyProfile.count()).toBe(0); // a plan writes nothing
    expect(await C.applyLinks(1, null, comm.id, [a.id, b.id], level('3').id, null, p.stamp, user)).toBe(2);
    expect(await link(comm.id, [c.id], level('5').id)).toBe(1);
    const lines = await db.positionCompetencyItem.findMany({ where: { competencyId: comm.id }, include: { requiredLevel: true, profile: true } });
    expect(lines.map((l) => [l.profile.positionId, l.requiredLevel.score, l.profile.status, l.profile.no]).sort()).toEqual([[a.id, '3', 'DRAFT', 1], [b.id, '3', 'DRAFT', 1], [c.id, '5', 'DRAFT', 1]].sort());
    // the scale version is in use now: locked
    expect((await db.competencyScaleVersion.findUniqueOrThrow({ where: { id: std.id } })).lockedAt).not.toBeNull();
  });

  it('no duplicate: the same competency twice in a profile is skipped by the plan and refused by the database', async () => {
    const [a] = positions;
    const p = await plan(comm.id, [a.id], level('4').id);
    expect(p.rows[0].state).toBe('ALREADY_IN_DRAFT');
    expect(await C.applyLinks(1, null, comm.id, [a.id], level('4').id, null, p.stamp, user)).toBe(0);
    const draft = (await draftOf(a.id))!;
    await expect(db.positionCompetencyItem.create({ data: { companyId: 1, profileId: draft.id, competencyId: comm.id, scaleVersionId: std.id, requiredLevelId: level('2').id } })).rejects.toThrow(/Unique constraint|P2002/);
  });

  it('a stale plan is not applied: what the user saw must still be what happens', async () => {
    const d4 = positions[3];
    const p = await plan(comm.id, [d4.id], level('2').id);
    await C.createProfileDraft(1, null, d4.id, user); // meanwhile a draft was started elsewhere
    await expect(C.applyLinks(1, null, comm.id, [d4.id], level('2').id, null, p.stamp, user)).rejects.toThrow('changed since the check');
    // the profile screen adds only to an existing draft and never starts one by itself
    const e = positions[4];
    const pe = await plan(comm.id, [e.id], level('2').id);
    await expect(C.applyLinks(1, null, comm.id, [e.id], level('2').id, null, pe.stamp, user, { onlyDraft: true })).rejects.toThrow('start a draft version first');
    expect(await db.positionCompetencyProfile.count({ where: { positionId: e.id } })).toBe(0);
  });

  it('a new scale; a level of another scale is refused (server and database); a draft scale is not usable', async () => {
    const s = await C.createScale(1, { code: 'yes_no', nameAz: 'Bəli/Xeyr', nameEn: 'Yes/No', descriptionAz: null, descriptionEn: null, standardLevels: false }, user);
    const v1 = await db.competencyScaleVersion.findFirstOrThrow({ where: { scaleId: s.id } });
    await expect(C.saveCompetency(1, null, { nameAz: 'Təhlükəsizlik', nameEn: 'Safety', descriptionAz: null, descriptionEn: null, categoryId: null, scaleId: s.id, active: true }, user)).rejects.toThrow('no active version');
    await C.saveLevel(1, v1.id, { score: '0', nameAz: 'Xeyr', nameEn: 'No', descriptionAz: null, descriptionEn: null }, user);
    await expect(C.activateScaleVersion(1, v1.id, user)).rejects.toThrow('at least two levels');
    await C.saveLevel(1, v1.id, { score: '1.0', nameAz: 'Bəli', nameEn: 'Yes', descriptionAz: null, descriptionEn: null }, user);
    await expect(C.saveLevel(1, v1.id, { score: '01', nameAz: 'x', nameEn: 'x', descriptionAz: null, descriptionEn: null }, user)).rejects.toThrow('score 1');
    await C.activateScaleVersion(1, v1.id, user);
    const safety = await C.saveCompetency(1, null, { nameAz: 'Təhlükəsizlik', nameEn: 'Safety', descriptionAz: null, descriptionEn: null, categoryId: null, scaleId: s.id, active: true }, user);
    const [a] = positions;
    // a level of the 1–5 scale for a Yes/No competency
    await expect(plan(safety.id, [a.id], level('3').id)).rejects.toThrow('level of the competency’s scale');
    const draft = (await draftOf(a.id))!;
    await expect(db.positionCompetencyItem.create({ data: { companyId: 1, profileId: draft.id, competencyId: safety.id, scaleVersionId: v1.id, requiredLevelId: level('3').id } })).rejects.toThrow('level of the competency scale chosen');
    await expect(db.positionCompetencyItem.create({ data: { companyId: 1, profileId: draft.id, competencyId: safety.id, scaleVersionId: std.id, requiredLevelId: level('3').id } })).rejects.toThrow('version of the scale of the competency');
    const yes = (await C.currentScaleVersion(db, s.id))!.levels.find((l) => l.score === '1')!;
    expect(await link(safety.id, [a.id], yes.id)).toBe(1);
    // its scale is fixed now; a draft scale version cannot be used
    await expect(C.saveCompetency(1, safety.id, { nameAz: 'Təhlükəsizlik', nameEn: 'Safety', descriptionAz: null, descriptionEn: null, categoryId: null, scaleId: std.scaleId, active: true }, user)).rejects.toThrow('fixed');
    await expect(db.competency.update({ where: { id: safety.id }, data: { scaleId: std.scaleId } })).rejects.toThrow('fixed');
    const v2 = await C.newScaleVersion(1, s.id, user);
    const v2yes = await db.competencyScaleLevel.findFirstOrThrow({ where: { scaleVersionId: v2.id, score: '1' } });
    await expect(db.positionCompetencyItem.update({ where: { profileId_competencyId: { profileId: draft.id, competencyId: safety.id } }, data: { scaleVersionId: v2.id, requiredLevelId: v2yes.id } })).rejects.toThrow('draft competency scale version cannot be used');
    await C.discardScaleVersion(1, v2.id, user);
  });

  it('a used scale version is locked: no level changes in place (server and database); a new version keeps the old lines', async () => {
    await expect(C.saveLevel(1, std.id, { id: level('3').id, score: '3', nameAz: 'Dəyişdi', nameEn: 'Changed', descriptionAz: null, descriptionEn: null }, user)).rejects.toThrow('in use');
    await expect(db.competencyScaleLevel.update({ where: { id: level('3').id }, data: { nameAz: 'x' } })).rejects.toThrow('locked');
    await expect(db.competencyScaleLevel.create({ data: { companyId: 1, scaleVersionId: std.id, score: '6', nameAz: 'x', nameEn: 'x' } })).rejects.toThrow('locked');
    await expect(db.competencyScaleVersion.update({ where: { id: std.id }, data: { lockedAt: null } })).rejects.toThrow('stays locked');
    const v2 = await C.newScaleVersion(1, std.scaleId, user);
    const lv = await db.competencyScaleLevel.findMany({ where: { scaleVersionId: v2.id } });
    expect(lv.map((l) => l.score).sort()).toEqual(['1', '2', '3', '4', '5']);
    const three = lv.find((l) => l.score === '3')!;
    await C.saveLevel(1, v2.id, { id: three.id, score: '3', nameAz: 'Peşəkar', nameEn: 'Professional', descriptionAz: 'Yeni izah', descriptionEn: 'New text', }, user);
    await C.activateScaleVersion(1, v2.id, user);
    expect((await db.competencyScaleVersion.findUniqueOrThrow({ where: { id: std.id } })).status).toBe('ARCHIVED');
    // the existing lines keep version 1 and its level texts
    const old = await db.positionCompetencyItem.findMany({ where: { competencyId: comm.id }, include: { requiredLevel: true } });
    expect(old.every((i) => i.scaleVersionId === std.id)).toBe(true);
    expect(old.find((i) => i.requiredLevel.score === '3')!.requiredLevel.nameAz).toBe(level('3').nameAz);
    // new links use version 2
    const p = await plan(comm.id, [positions[5].id], three.id);
    expect(p.rows[0].state).toBe('NEW_PROFILE');
    await expect(plan(comm.id, [positions[5].id], level('3').id)).rejects.toThrow('level of the competency’s scale');
  });

  it('profile versions: the active one is never edited, dates never overlap, the version in force on a day is found', async () => {
    const [a] = positions;
    const v1 = (await draftOf(a.id))!;
    const v1Issues = C.activationIssues({ active: true }, { effectiveFrom: null, items: await db.positionCompetencyItem.findMany({ where: { profileId: v1.id }, include: { competency: { include: { category: true } }, requiredLevel: true, scaleVersion: { include: { scale: true } } } }) }, null);
    expect(v1Issues.some((i) => i.level === 'error' && i.text.includes('date'))).toBe(true);
    expect(v1Issues.some((i) => i.level === 'warning' && i.text.includes('more than one scale'))).toBe(true); // COMM 1–5 + SAFETY Yes/No
    await expect(C.activateProfile(1, null, v1.id, user)).rejects.toThrow('date');
    await C.setDraftDate(1, null, v1.id, '2026-01-01', user);
    await C.activateProfile(1, null, v1.id, user);
    const active = await db.positionCompetencyProfile.findUniqueOrThrow({ where: { id: v1.id } });
    expect([active.status, C.dayOf(active.effectiveFrom!), active.effectiveTo]).toEqual(['ACTIVE', '2026-01-01', null]);
    // the active version does not change in place — server and database
    const line = await db.positionCompetencyItem.findFirstOrThrow({ where: { profileId: v1.id, competencyId: comm.id } });
    await expect(C.updateItem(1, null, line.id, line.requiredLevelId, '2', user)).rejects.toThrow('Only a draft profile changes');
    await expect(db.positionCompetencyItem.update({ where: { id: line.id }, data: { weight: '2' } })).rejects.toThrow('Only a draft competency profile changes');
    await expect(db.positionCompetencyItem.delete({ where: { id: line.id } })).rejects.toThrow('Only a draft competency profile changes');
    await expect(db.positionCompetencyProfile.update({ where: { id: v1.id }, data: { effectiveFrom: d('2025-01-01') } })).rejects.toThrow('does not change');
    await expect(db.positionCompetencyProfile.delete({ where: { id: v1.id } })).rejects.toThrow('history and stays');

    // v2: a copy of v1; the change is shown against v1
    const v2 = await C.createProfileDraft(1, null, a.id, user);
    await expect(C.createProfileDraft(1, null, a.id, user)).rejects.toThrow('already has a draft');
    const copy = await db.positionCompetencyItem.findMany({ where: { profileId: v2.id }, orderBy: { sortOrder: 'asc' } });
    expect(copy.map((i) => [i.competencyId, i.requiredLevelId, i.scaleVersionId])).toEqual((await db.positionCompetencyItem.findMany({ where: { profileId: v1.id }, orderBy: { sortOrder: 'asc' } })).map((i) => [i.competencyId, i.requiredLevelId, i.scaleVersionId]));
    const four = (await C.currentScaleVersion(db, std.scaleId))!.levels.find((l) => l.score === '4')!;
    const commLine = copy.find((i) => i.competencyId === comm.id)!;
    await C.updateItem(1, null, commLine.id, four.id, null, user);
    expect((await db.positionCompetencyItem.findUniqueOrThrow({ where: { id: commLine.id } })).scaleVersionId).toBe(four.scaleVersionId); // re-chosen in the current version
    const items = await db.positionCompetencyItem.findMany({ where: { profileId: v2.id }, include: { competency: { include: { category: true } }, requiredLevel: true, scaleVersion: { include: { scale: true } } } });
    const was = await db.positionCompetencyItem.findMany({ where: { profileId: v1.id }, include: { competency: { include: { category: true } }, requiredLevel: true, scaleVersion: { include: { scale: true } } } });
    expect(C.profileDiff(items, was).map((x) => [x.code, x.kind]).sort()).toEqual([[comm.code, 'LEVEL'], [(await db.competency.findFirstOrThrow({ where: { companyId: 1, nameEn: 'Safety' } })).code, 'SAME']].sort());
    // date conflict: not after the active version's start
    await C.setDraftDate(1, null, v2.id, '2026-01-01', user);
    await expect(C.activateProfile(1, null, v2.id, user)).rejects.toThrow('must start after');
    await C.setDraftDate(1, null, v2.id, '2025-06-01', user);
    await expect(C.activateProfile(1, null, v2.id, user)).rejects.toThrow('must start after');
    await C.setDraftDate(1, null, v2.id, '2026-07-01', user);
    await C.activateProfile(1, null, v2.id, user);
    const old = await db.positionCompetencyProfile.findUniqueOrThrow({ where: { id: v1.id } });
    expect([old.status, C.dayOf(old.effectiveTo!)]).toEqual(['ARCHIVED', '2026-06-30']);
    expect((await C.profileOn(db, 1, a.id, d('2026-03-01')))?.no).toBe(1);
    expect((await C.profileOn(db, 1, a.id, d('2026-07-01')))?.no).toBe(2);
    expect(await C.profileOn(db, 1, a.id, d('2025-12-31'))).toBeNull();
    // the database refuses overlapping versions in force, whatever the code does
    await expect(db.positionCompetencyProfile.update({ where: { id: v1.id }, data: { effectiveTo: d('2026-08-01') } })).rejects.toThrow('does not change');
    const v3 = await C.createProfileDraft(1, null, a.id, user);
    await db.positionCompetencyProfile.update({ where: { id: v3.id }, data: { effectiveFrom: d('2026-03-01') } });
    await expect(db.positionCompetencyProfile.update({ where: { id: v3.id }, data: { status: 'ACTIVE' } })).rejects.toThrow(/overlap|one_active|Unique/);
    await C.discardDraft(1, null, v3.id, user);
    await expect(C.setDraftDate(1, null, v3.id, '2027-01-01', user)).rejects.toThrow('Only a draft profile changes');
    expect(await db.auditLog.count({ where: { entity: 'Competency profile', action: 'ACTIVATE' } })).toBe(2);
  });

  it('another company: its positions, competencies and scales are not found; the database refuses mixing companies', async () => {
    const c2 = await db.company.create({ data: { name: 'Other company' } });
    await C.ensureSystemScale(c2.id);
    const s2 = (await db.competencyScale.findUniqueOrThrow({ where: { companyId_code: { companyId: c2.id, code: C.SYSTEM_SCALE_CODE } } }));
    const v2 = (await C.currentScaleVersion(db, s2.id))!;
    const foreign = await db.position.create({ data: { companyId: c2.id, pcode: 'OTHER-1', title: 'Foreign position' } });
    const foreignComp = await db.competency.create({ data: { companyId: c2.id, code: 'COMM', nameAz: 'x', nameEn: 'x', scaleId: s2.id, createdBy: 't' } });
    // company 1 sees neither
    expect((await plan(comm.id, [foreign.id], (await C.currentScaleVersion(db, std.scaleId))!.levels[0].id)).rows[0].state).toBe('NOT_FOUND');
    await expect(plan(foreignComp.id, [positions[0].id], v2.levels[0].id)).rejects.toThrow('not found');
    await expect(C.saveCompetency(1, null, { nameAz: 'x', nameEn: 'x', descriptionAz: null, descriptionEn: null, categoryId: null, scaleId: s2.id, active: true }, user)).rejects.toThrow('scale of the company');
    await expect(C.createProfileDraft(1, null, foreign.id, user)).rejects.toThrow('not found');
    // the database: no cross-company row, whatever the code does
    await expect(db.competency.create({ data: { companyId: 1, code: 'X4', nameAz: 'x', nameEn: 'x', scaleId: s2.id, createdBy: 't' } })).rejects.toThrow('another company');
    await expect(db.positionCompetencyProfile.create({ data: { companyId: 1, positionId: foreign.id, no: 1, createdBy: 't' } })).rejects.toThrow('another company');
    const draft = (await draftOf(positions[1].id))!;
    await expect(db.positionCompetencyItem.create({ data: { companyId: 1, profileId: draft.id, competencyId: foreignComp.id, scaleVersionId: v2.id, requiredLevelId: v2.levels[0].id } })).rejects.toThrow('another company');
  });

  it('structure scope: a position outside the user’s units is not found', async () => {
    const [, b] = positions;
    const pos = await db.position.findUniqueOrThrow({ where: { id: b.id } });
    const elsewhere = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, id: { notIn: [pos.unit1Id, pos.unit2Id, pos.unit3Id].filter((x): x is number => x !== null) } } });
    const scope = { unitIds: new Set([elsewhere.id]), grants: [] };
    const lv = (await C.currentScaleVersion(db, std.scaleId))!.levels[0];
    expect((await plan(comm.id, [b.id], lv.id, null, scope)).rows[0].state).toBe('NOT_FOUND');
    await expect(C.createProfileDraft(1, scope, positions[5].id, user)).rejects.toThrow('not found');
  });

  it('PCODE change (re-coding approved after a curation change): the profile stays with the position', async () => {
    const K = await import('@/core/curation');
    const B = await import('@/core/business-day');
    const P = await import('@/core/position-codes');
    await enableTestCoding(db);
    const dep = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, parentId: null, segmentCode: { not: null } }, orderBy: { id: 'asc' } });
    const head = await K.createHead(1, (await db.employee.create({ data: { companyId: 1, employeeNo: 'CMP-H1', firstName: 'H', lastName: 'One', fullName: 'H One' } })).id, null, user);
    await K.assignUnit(1, { orgUnitId: dep.id, headId: head.id, validFrom: d('2025-01-01'), validTo: null, reason: 'test' }, user);
    const made = await db.$transaction((tx) => P.issuePcode(tx, { companyId: 1, orgUnitId: dep.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'Recoded position', unit1Id: dep.id, orgUnitId: dep.id } })));
    const pos = await db.position.findFirstOrThrow({ where: { title: 'Recoded position' } });
    const lv = (await C.currentScaleVersion(db, std.scaleId))!.levels.find((l) => l.score === '2')!;
    await link(comm.id, [pos.id], lv.id);
    const draft = (await draftOf(pos.id))!;
    await C.setDraftDate(1, null, draft.id, '2026-01-01', user);
    await C.activateProfile(1, null, draft.id, user);
    const a = await db.curationAssignment.findFirstOrThrow({ where: { orgUnitId: dep.id, headId: head.id } });
    await K.endAssignment(1, a.id, new Date((await B.businessDate(db, 1)).getTime() - 86_400_000), 'reorganisation', user);
    await P.recodePositions(1, 'curation changed', user, [pos.id]);
    const after = await db.position.findUniqueOrThrow({ where: { id: pos.id } });
    expect(after.pcode).not.toBe(made.code);
    const inForce = await C.profileOn(db, 1, pos.id, (await B.businessDate(db, 1)));
    expect(inForce?.id).toBe(draft.id);
    expect(inForce?.items.map((i) => [i.competency.code, i.requiredLevel.score])).toEqual([[comm.code, '2']]);
    // a NEW position with the same title gets nothing by name
    const twin = await db.$transaction((tx) => P.issuePcode(tx, { companyId: 1, orgUnitId: dep.id, source: 'FORM' }, user, (pcode) => tx.position.create({ data: { companyId: 1, pcode, title: 'Recoded position', unit1Id: dep.id, orgUnitId: dep.id } })));
    expect(twin.positionId).not.toBe(pos.id);
    expect(await C.profileOn(db, 1, twin.positionId, (await B.businessDate(db, 1)))).toBeNull();
    expect((await plan(comm.id, [twin.positionId], lv.id)).rows[0].state).toBe('NEW_PROFILE');
  });

  it('a deactivated position keeps its profile history; no new version is started or activated for it', async () => {
    const pos = await db.position.findFirstOrThrow({ where: { title: 'Recoded position', competencyProfiles: { some: {} } } });
    const v = await C.createProfileDraft(1, null, pos.id, user);
    await C.setDraftDate(1, null, v.id, '2027-01-01', user);
    await db.position.update({ where: { id: pos.id }, data: { active: false } });
    await expect(C.activateProfile(1, null, v.id, user)).rejects.toThrow('inactive');
    await C.discardDraft(1, null, v.id, user);
    await expect(C.createProfileDraft(1, null, pos.id, user)).rejects.toThrow('inactive');
    expect((await plan(comm.id, [pos.id], (await C.currentScaleVersion(db, std.scaleId))!.levels[0].id)).rows[0].state).toBe('POSITION_INACTIVE');
    expect((await C.profileOn(db, 1, pos.id, d('2026-06-01')))?.status).toBe('ACTIVE');
    expect(await db.positionCompetencyProfile.count({ where: { positionId: pos.id } })).toBe(2);
  });

  it('preparing G2: employee → assignment on the reference day → position → profile in force that day', async () => {
    const [a, b] = positions;
    const e = await db.employee.create({ data: { companyId: 1, employeeNo: 'CMP-E1', firstName: 'E', lastName: 'One', fullName: 'E One' } });
    const home = await db.position.findUniqueOrThrow({ where: { id: a.id } });
    const other = await db.position.findUniqueOrThrow({ where: { id: b.id } });
    expect((await C.resolveAssessmentTarget(db, 1, e.id, d('2026-08-01'))).ok).toBe(false);
    expect(await C.resolveAssessmentTarget(db, 1, e.id, d('2026-08-01'))).toEqual({ ok: false, reason: 'NO_ASSIGNMENT' });
    await db.employeeAssignment.create({ data: { companyId: 1, employeeId: e.id, positionId: home.id, orgUnitId: home.orgUnitId!, startDate: d('2026-01-01'), isPrimary: true } });
    const extra = await db.employeeAssignment.create({ data: { companyId: 1, employeeId: e.id, positionId: other.id, orgUnitId: other.orgUnitId!, startDate: d('2026-01-01'), isPrimary: false } });
    const march = await C.resolveAssessmentTarget(db, 1, e.id, d('2026-03-01'));
    const august = await C.resolveAssessmentTarget(db, 1, e.id, d('2026-08-01'));
    expect(march.ok && [march.positionId, march.profileNo, march.isPrimary]).toEqual([a.id, 1, true]);
    expect(august.ok && august.profileNo).toBe(2);
    expect(await C.resolveAssessmentTarget(db, 1, e.id, d('2025-12-01'))).toEqual({ ok: false, reason: 'NO_ASSIGNMENT' });
    // the additional assignment only when chosen explicitly; its position has no profile in force
    expect(await C.resolveAssessmentTarget(db, 1, e.id, d('2026-03-01'), extra.id)).toEqual({ ok: false, reason: 'NO_PROFILE', positionId: b.id });
  });

  it('position choices of the competency form: live structure only, full path, same titles told apart, current links kept', async () => {
    const [u1, u2] = await db.orgUnit.findMany({ where: { companyId: 1, level: 1, active: true }, orderBy: { id: 'asc' }, take: 2 });
    const twinA = await db.position.create({ data: { companyId: 1, pcode: 'PICK-A', title: 'Picker twin', unit1Id: u1.id, orgUnitId: u1.id } });
    const twinB = await db.position.create({ data: { companyId: 1, pcode: 'PICK-B', title: 'Picker twin', unit1Id: u2.id, orgUnitId: u2.id } });
    const loose = await db.position.create({ data: { companyId: 1, pcode: 'PICK-C', title: 'Picker loose' } });
    const gone = await db.position.create({ data: { companyId: 1, pcode: 'PICK-D', title: 'Picker twin', unit1Id: u1.id, active: false } });
    const deleted = await db.position.create({ data: { companyId: 1, pcode: 'PICK-E', title: 'Picker twin', unit1Id: u1.id, deletedAt: new Date() } });
    const offered = await C.positionChoices(db, C.linkablePositions(1, null, { title: { startsWith: 'Picker' } }), comm.id);
    expect(offered.map((p) => p.pcode)).toEqual(['PICK-A', 'PICK-B', 'PICK-C']); // not the inactive or deleted one
    const [a, b, c] = offered;
    expect([a.title, b.title]).toEqual(['Picker twin', 'Picker twin']);
    expect([a.path, b.path]).toEqual([u1.name, u2.name]);
    expect(c.path).toBe(''); // directly under the company: the screen says so, no unit name is made up
    // another company's positions and the scope: never offered
    expect((await C.positionChoices(db, C.linkablePositions(1, null, { pcode: 'OTHER-1' }), comm.id))).toEqual([]);
    const scoped = await C.positionChoices(db, C.linkablePositions(1, { unitIds: new Set([u1.id]), grants: [] }, { title: { startsWith: 'Picker' } }), comm.id);
    expect(scoped.map((p) => p.id)).toEqual([twinA.id]);
    // the current links: the deactivated position stays listed, marked inactive
    const linked = await C.positionChoices(db, C.linkedPositions(1, null, comm.id), comm.id);
    const recoded = linked.find((p) => p.title === 'Recoded position');
    expect(recoded && !recoded.active && (recoded.inActive || recoded.inDraft)).toBe(true);
    expect(linked.some((p) => [twinA.id, twinB.id, loose.id].includes(p.id))).toBe(false);
    await db.position.deleteMany({ where: { id: { in: [twinA.id, twinB.id, loose.id, gone.id, deleted.id] } } });
  });

  it('automatic codes: sequential, parallel, past an older code, never reused after deactivation or deletion, fixed on edit', async () => {
    const input = (n: string, scaleId = std.scaleId) => ({ nameAz: n, nameEn: n, descriptionAz: null, descriptionEn: null, categoryId: null, scaleId, active: true });
    const no = (code: string) => Number(code.slice(2));
    const codes0 = await db.competency.findMany({ where: { companyId: 1 }, orderBy: { id: 'asc' }, select: { id: true, code: true } });
    const counter = async () => (await db.competencyCodeCounter.findUniqueOrThrow({ where: { companyId: 1 } })).lastNo;
    // one after the other: the next number, SR + six digits
    const a = await C.saveCompetency(1, null, input('Code A'), user);
    expect(a.code).toMatch(/^SR\d{6}$/);
    expect(no(a.code)).toBe(await counter());
    // in parallel: six saves at once wait on the counter row — six different, consecutive codes
    const par = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => C.saveCompetency(1, null, input(`Code P${i}`), user)));
    const nums = par.map((c) => no(c.code)).sort((x, y) => x - y);
    expect(new Set(nums).size).toBe(6);
    expect(nums).toEqual([1, 2, 3, 4, 5, 6].map((i) => no(a.code) + i));
    // an older code that lies ahead (written outside the counter) is skipped, never duplicated
    const ahead = C.competencyCode((await counter()) + 1);
    await db.competency.create({ data: { companyId: 1, code: ahead, nameAz: 'Older', nameEn: 'Older', scaleId: std.scaleId, createdBy: 't' } });
    const b = await C.saveCompetency(1, null, input('Code B'), user);
    expect(no(b.code)).toBe(no(ahead) + 1);
    // deactivated: keeps its code; the next one is new
    await C.saveCompetency(1, b.id, { ...input('Code B'), active: false }, user);
    const c = await C.saveCompetency(1, null, input('Code C'), user);
    expect(no(c.code)).toBe(no(b.code) + 1);
    // deleted (the newest, no links): its code is not given again — a MAX+1 would give it again
    await db.competency.delete({ where: { id: c.id } });
    const d2 = await C.saveCompetency(1, null, input('Code D'), user);
    expect(d2.code).not.toBe(c.code);
    expect(no(d2.code)).toBe(no(c.code) + 1);
    // name, category, scale (not used yet) and position links change; the code stays
    const cat = await db.lookupValue.findFirstOrThrow({ where: { type: { code: 'COMPETENCY_CATEGORY' } } });
    const yesNo = await db.competencyScale.findFirstOrThrow({ where: { companyId: 1, code: 'YES_NO' } });
    await C.saveCompetency(1, d2.id, { ...input('Code D renamed', yesNo.id), categoryId: cat.id }, user);
    const yes = (await C.currentScaleVersion(db, yesNo.id))!.levels[0];
    await link(d2.id, [positions[4].id], yes.id);
    expect((await db.competency.findUniqueOrThrow({ where: { id: d2.id } })).code).toBe(d2.code);
    // the codes there before are as they were
    expect(await db.competency.findMany({ where: { id: { in: codes0.map((x) => x.id) } }, orderBy: { id: 'asc' }, select: { id: true, code: true } })).toEqual(codes0);
    // the database: the counter never goes back and is never removed; a code never changes
    await expect(db.competencyCodeCounter.update({ where: { companyId: 1 }, data: { lastNo: 1 } })).rejects.toThrow('only counts up');
    await expect(db.competencyCodeCounter.delete({ where: { companyId: 1 } })).rejects.toThrow('cannot be removed');
    await expect(db.competency.update({ where: { id: d2.id }, data: { code: 'SR999999' } })).rejects.toThrow('keeps its code');
    // audited with the issued code
    expect(await db.auditLog.count({ where: { entity: 'Competency', entityLabel: a.code, action: 'CREATE', description: 'Code issued automatically' } })).toBe(1);
    // another company counts on its own
    const other = await db.company.findFirstOrThrow({ where: { name: 'Other company' } });
    const os = await db.competencyScale.findFirstOrThrow({ where: { companyId: other.id, isSystem: true } });
    expect((await C.saveCompetency(other.id, null, input('Other A', os.id), user)).code).toBe('SR000001');
  });

  it('grading results, assessments, periods and snapshots are unchanged by all of it', async () => {
    expect(await grading()).toBe(g0);
  });
});
