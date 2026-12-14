// Test-only structure coding (isolated test databases and HTTP check copies only — never nexora_dev or
// live): codes a structure through the application's OWN operations, as the administrator does on the
// Structure coding page — prepare the scheme, start a draft, a decision per unit, apply every branch that
// is ready, switch automatic PCODE on. Nothing is written into segmentId/segmentCode directly.
//
// Decisions by depth: level 1 → DD, 2 → SS, 3 → BB (no curation: KK = 00, no site: AA = 00). Units that
// are coded already are left as they are; branches that are not ready (e.g. a pending unit) stay uncoded.

const SETUP = { id: null, name: 'Test setup (coding)', companyId: 1 };
const BY_DEPTH = ['DD', 'SS', 'BB'];

export async function codeStructure(companyId = 1, opts: { only?: (unit: { id: number; level: number }) => boolean } = {}) {
  const { db } = await import('@/server/db');
  const D = await import('@/core/coding-draft');
  const user = { ...SETUP, companyId };
  if (!(await db.codeScheme.findUnique({ where: { companyId } }))) await D.prepareScheme(companyId, user);
  const draft = await D.startDraft(companyId, user);
  await D.rebaseDraft(companyId, draft.id, user);
  const seg = Object.fromEntries((await db.codeSegment.findMany({ where: { scheme: { companyId } } })).map((s) => [s.code, s.id]));
  const units = await db.orgUnit.findMany({ where: { companyId, deletedAt: null, segmentCode: null }, orderBy: [{ level: 'asc' }, { id: 'asc' }] });
  for (const u of units.filter((x) => !opts.only || opts.only(x))) {
    await D.setUnitDecision(companyId, draft.id, u.id, { decision: 'LEVEL', segmentId: seg[BY_DEPTH[u.level - 1]], curationId: null }, user);
  }
  // a branch applied codes its top unit: the units below it may then start their own branches
  const applied: number[] = [];
  for (let round = 0; round < 5; round++) {
    const ready = (await D.evaluateDraft(companyId)).branches.filter((b) => b.ready);
    if (!ready.length) break;
    for (const b of ready) applied.push(...(await D.applyBranch(companyId, draft.id, b.root.id, null, user)).map((x) => x.unitId));
  }
  await D.discardDraft(companyId, draft.id, user);
  return { seg, applied };
}

export async function enableTestCoding(_db?: unknown, companyId = 1) {
  const r = await codeStructure(companyId);
  const { db } = await import('@/server/db');
  const C = await import('@/core/position-codes');
  if (!(await db.codeScheme.findUniqueOrThrow({ where: { companyId } })).enabled) await C.enableAutoPcode(companyId, { ...SETUP, companyId });
  return r.seg;
}
