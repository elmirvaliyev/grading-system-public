// Roadmap B4.2 check (READ-ONLY): job family / job category keys against the engine's matching rule.
// Works before the migration (key = nameAz, as the calculation reads it today) and after it (gradingKey).
//
//   npx tsx scripts/grading-key-check.ts
//
// Reports — never fixes:
//   1 entries whose keys collide under the engine's comparison (fold = toUpperCase) within a company;
//   2 positions whose scored text differs from the key of their entry;
//   3 per active-model indicator: options without an entry, entries without an option, options that the
//     engine reaches only through case folding, and options that fold to the same text.

import { db } from '@/server/db';
import { fold } from '@/engine/expression';

type Row = { id: number; companyId: number; code: string; key: string; nameAz: string };

async function rows(table: 'JobFamily' | 'JobCategory', hasKey: boolean): Promise<Row[]> {
  return db.$queryRawUnsafe<Row[]>(`SELECT "id", "companyId", "code", ${hasKey ? '"gradingKey"' : '"nameAz"'} AS "key", "nameAz" FROM "${table}" WHERE "deletedAt" IS NULL ORDER BY "id"`);
}

async function main() {
  const hasKey = (await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'JobFamily' AND column_name = 'gradingKey'`))[0].n > 0n;
  console.log(`key column: ${hasKey ? 'gradingKey' : 'nameAz (before the migration)'}`);
  let collisions = 0, textDiff = 0;
  const active = await db.modelVersion.findFirst({ where: { status: 'ACTIVE' } });
  for (const [table, attr, posText, posRef] of [['JobFamily', 'job_family', 'jobFamily', 'jobFamilyId'], ['JobCategory', 'position_category', 'positionCategory', 'jobCategoryId']] as const) {
    const list = await rows(table, hasKey);
    // 1 · collisions under the engine's fold, per company
    const groups = new Map<string, Row[]>();
    for (const r of list) { const k = `${r.companyId}|${fold(r.key)}`; groups.set(k, [...(groups.get(k) ?? []), r]); }
    const clash = [...groups.values()].filter((g) => g.length > 1);
    collisions += clash.length;
    console.log(`\n${table}: ${list.length} entries, ${clash.length} key collision(s) under the engine's comparison`);
    for (const g of clash) console.log(`  COLLISION ${g.map((r) => `${r.code} "${r.key}"`).join(' / ')}`);
    // 2 · positions: scored text vs the key of their entry
    const byId = new Map(list.map((r) => [r.id, r]));
    const positions = await db.position.findMany({ where: { deletedAt: null }, select: { pcode: true, [posText]: true, [posRef]: true } as never });
    const diffs = (positions as unknown as Record<string, unknown>[]).filter((p) => p[posRef] !== null && byId.get(p[posRef] as number)?.key !== p[posText]);
    textDiff += diffs.length;
    console.log(`  positions whose text differs from the key: ${diffs.length}`);
    diffs.slice(0, 5).forEach((p) => console.log(`    ${p.pcode}: "${p[posText]}" vs "${byId.get(p[posRef] as number)?.key}"`));
    // 3 · the active model's options for this attribute
    if (!active) continue;
    const factor = await db.factor.findFirst({ where: { modelVersionId: active.id, sourceType: 'ATTRIBUTE', attributeKey: attr, active: true }, include: { options: true } });
    if (!factor) { console.log(`  the active model does not score ${attr}`); continue; }
    const options = factor.options.filter((o) => o.active);
    const keys = new Map(list.map((r) => [fold(r.key), r]));
    const optFold = new Map<string, string[]>();
    for (const o of options) optFold.set(fold(o.label), [...(optFold.get(fold(o.label)) ?? []), o.label]);
    console.log(`  model "${active.name}" · indicator ${factor.code}: ${options.length} active options`);
    console.log(`    options without an entry: ${JSON.stringify(options.filter((o) => !keys.has(fold(o.label))).map((o) => o.label))}`);
    console.log(`    entries without an option (the engine scores them 0): ${JSON.stringify(list.filter((r) => !optFold.has(fold(r.key))).map((r) => r.key))}`);
    console.log(`    reached only through case folding: ${JSON.stringify(list.filter((r) => optFold.has(fold(r.key)) && !options.some((o) => o.label === r.key)).map((r) => `${r.key} → ${optFold.get(fold(r.key))!.join('|')}`))}`);
    console.log(`    options that fold to the same text: ${JSON.stringify([...optFold.values()].filter((v) => v.length > 1))}`);
  }
  console.log(`\n${collisions === 0 && textDiff === 0 ? 'OK' : 'ATTENTION'}: ${collisions} collision(s), ${textDiff} position text difference(s).`);
  if (collisions || textDiff) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
