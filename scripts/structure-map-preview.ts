// READ-ONLY preview of a structure coding map (roadmap B4.4 foundation). Nothing is written to the
// database: the proposal is printed and saved as docs/10-structure-map-preview.md for a decision.
//
//   npx tsx scripts/structure-map-preview.ts            print and write the document
//   npx tsx scripts/structure-map-preview.ts --print    print only
//
// A proposal is a SUGGESTION from facts in the data (grading type, depth, the parent's type) and the
// decisions of 2026-10-27 — never from a name alone. Every row says what it is based on and how sure it
// is; open questions are listed. Curations are unknown (no data), so that column stays empty.

import fs from 'node:fs';
import path from 'node:path';
import { db } from '@/server/db';
import { APPROVED_LEVELS } from '@/core/coding';
import { proposeLevels, type Proposal } from '@/core/coding-proposals';
import { consistencyReport } from '@/core/consistency';

const LEVEL = Object.fromEntries(APPROVED_LEVELS.map((l) => [l.code, `${l.code} ${l.nameAz}`]));

async function main() {
  const units = await db.orgUnit.findMany({ where: { deletedAt: null }, orderBy: [{ companyId: 'asc' }, { level: 'asc' }, { id: 'asc' }], include: { parent: true, curation: true, _count: { select: { homePositions: true, positions1: true, positions2: true, positions3: true, children: true } } } });
  const issues = await consistencyReport(null, null);
  const mismatchUnits = new Set<number>();
  const mismatchPositions: string[] = [];
  for (const i of issues.filter((x) => x.relation === 'structure')) {
    mismatchPositions.push(i.code);
    const p = await db.position.findUnique({ where: { id: i.id }, select: { unit1Id: true, unit2Id: true, unit3Id: true, orgUnitId: true } });
    [p?.unit1Id, p?.unit2Id, p?.unit3Id, p?.orgUnitId].forEach((x) => x && mismatchUnits.add(x));
  }
  // the suggestions and their order check are shared with the draft screen (src/core/coding-proposals.ts)
  const proposals = proposeLevels(units, mismatchUnits);
  const rows = units.map((u) => ({ u, p: proposals.get(u.id)!, home: u._count.homePositions, inChain: u._count.positions1 + u._count.positions2 + u._count.positions3 }));
  const byId = new Map(rows.map((r) => [r.u.id, r]));
  const orderConflicts = rows.filter((r) => r.p.basis.includes('CONFLICT') && r.u.parentId !== null && byId.get(r.u.parentId)?.p.basis.includes('CONFLICT')).map((child) => ({ parent: byId.get(child.u.parentId!)!, child }));
  const count = (c: Proposal['confidence']) => rows.filter((r) => r.p.confidence === c).length;
  const lines: string[] = [];
  lines.push('# Struktur xəritəsinin önbaxışı (yalnız oxuyan, tətbiq edilməyib)', '');
  lines.push(`Yaradılıb: ${new Date().toISOString().slice(0, 10)} · baza: ${new URL(process.env.DATABASE_URL!).pathname.slice(1)} · \`npx tsx scripts/structure-map-preview.ts\`. Bazaya heç nə yazılmayıb: vahidlərin hamısı hələ xəritələnməyib (\`segmentId\`/\`segmentCode\` boşdur), kurasiya yoxdur.`, '');
  lines.push('Təklif məlumatdakı faktlara (grading növü, ağacdakı dərinlik, ana vahidin növü) və 2026-10-27 qərarlarına əsaslanır, yalnız ada yox. Ad yalnız "işarə" kimi göstərilir. Grading növü və əmsalı dəyişmir; kodlaşdırma pilləsi ayrı anlayışdır.', '');
  lines.push(`Xülasə: ${rows.length} vahid · əminlik yüksək ${count('high')}, orta ${count('medium')}, aşağı ${count('low')}, təklif yoxdur ${count('none')} · kurasiya əlaqəsi məlum olan: 0.`, '');
  lines.push('| ID | Kod | Ad | Ana vahid | Səviyyə | Grading növü | Təklif edilən pillə | Əsas | Əminlik | Kurasiya | Vəzifə (ev / zəncirdə) |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const { u, p, home, inChain } of rows) lines.push(`| ${u.id} | ${u.code ?? '—'} | ${u.name.replace(/\|/g, '/')} | ${u.parent?.code ?? '—'} | ${u.level} | ${u.type} | ${p.level ? LEVEL[p.level] : '—'} | ${p.basis} | ${p.confidence} | ${u.curation ? `#${u.curation.id}` : ''} | ${home} / ${inChain} |`);
  lines.push('', '## Qərar tələb edən qeyri-müəyyənliklər', '');
  lines.push(`1. **Kurasiyalar:** bazada kurasiya haqqında məlumat yoxdur. Hansı kurasiyalar var və hansı vahid hansına aiddir? Məlum olmayanlar \`KK = 00\` (qərar 5) ilə qalır.`);
  const rhb = rows.filter((r) => r.u.type === 'Rəhbərlik');
  lines.push(`2. **Grading növü "Rəhbərlik" olan vahidlər (${rhb.length}):** ${rhb.map((r) => `${r.u.code} "${r.u.name}"`).join(', ')}. Adı "şöbəsi" ilə bitənlər üçün Şöbə pilləsi təklif olunub (qərar 6), amma bu, addan çıxarılıb — təsdiq lazımdır. Adı "Rəhbərlik" olan vahid üçün pillə təklif edilmir: rəhbərlik aparatıdır, kurasiyadır, yoxsa kodlaşdırmaya daxil deyil?`);
  let n = 3;
  if (orderConflicts.length) lines.push(`${n++}. **Pillə ziddiyyəti (${orderConflicts.length}):** ${orderConflicts.map((c) => `${c.parent.u.code} "${c.parent.u.name}" (${c.parent.u.type}, vəzifə ${c.parent.home}/${c.parent.inChain}) › ${c.child.u.code} "${c.child.u.name}" (${c.child.u.type}, vəzifə ${c.child.home}/${c.child.inChain})`).join('; ')}. Ana vahid və eyni adlı alt vahid hər ikisi Şöbə pilləsində ola bilməz. Variantlar: ana vahid Departament pilləsinə (DD), ana vahid kurasiya (KK), yaxud ana vahid kodlaşdırmaya daxil edilmir — sonuncu halda alt vahidlər kod ala bilməz (§6.0.1: yuxarı vahidlər xəritələnməlidir).`);
  const topSs = rows.filter((r) => r.u.type === 'Şöbə' && r.u.level === 1 && !mismatchUnits.has(r.u.id));
  if (topSs.length) lines.push(`${n++}. **Departamentsiz şöbələr:** ${topSs.map((r) => r.u.code).join(', ')} — Şöbə pilləsi, \`DD = 00\` təklif olunur. Doğrudurmu?`);
  const bbUnderDd = rows.filter((r) => r.p.level === 'BB' && r.u.parent?.type === 'Departament');
  if (bbUnderDd.length) lines.push(`${n++}. **Şöbəsiz bölmələr (${bbUnderDd.length}):** ${bbUnderDd.map((r) => r.u.code).join(', ')} birbaşa Departamentin altındadır — Bölmə pilləsi, \`SS = 00\` təklif olunur (pillə atlama). Doğrudurmu?`);
  lines.push(`${n++}. **OU0022/OU0023 (gözləyən qərar):** ${[...mismatchUnits].map((id) => units.find((u) => u.id === id)?.code).join(', ')} və vəzifələr ${mismatchPositions.join(', ')} — saxlanmış struktur zənciri ağacdan fərqlidir. Əvvəlki düzəliş variantlarından biri seçilməmiş bu vahidlər xəritəyə daxil edilmir.`);
  const odd = rows.filter((r) => r.p.confidence === 'none' && !mismatchUnits.has(r.u.id));
  if (odd.length) lines.push(`${n++}. **Pillə təklif edilməyən vahidlər:** ${odd.map((r) => `${r.u.code} "${r.u.name}" (${r.u.type}, vəzifə ${r.home}/${r.inChain})`).join(', ')}.`);
  lines.push(`${n++}. **Sahə pilləsi:** bazada "Sahə" növlü vahid yoxdur; pillə sxemdə qalır, istifadə olunmur.`);
  lines.push('', '## Kodlar', '', 'İkirəqəmli kodlar hələ təklif edilmir: qərar 4-ə görə əvvəl rəsmi kod kitabçası soruşulur, yoxdursa xəritə təsdiqindən sonra avtomatik verilir (ana vahid + pillə daxilində 01, 02, …).');
  const text = lines.join('\n') + '\n';
  console.log(text);
  if (!process.argv.includes('--print')) fs.writeFileSync(path.resolve(__dirname, '../docs/10-structure-map-preview.md'), text);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
