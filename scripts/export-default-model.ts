// Writes the grading methodology of Grading Rev1.xlsx (Indicators / ToRate) to
// prisma/seed-data/grading-model-default.json, so that a new installation gets the validated
// default model from source control without needing the workbook. Run again only when the
// reference workbook changes:   npx tsx scripts/export-default-model.ts

import fs from 'node:fs';
import path from 'node:path';
import { readLegacyWorkbook } from '@/server/excel/legacy-workbook';
import { legacyWorkbookPath } from '@/server/excel/workbook-path';

async function main() {
  const workbook = legacyWorkbookPath();
  const { model } = await readLegacyWorkbook(workbook);
  const out = path.resolve(__dirname, '../prisma/seed-data/grading-model-default.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ source: path.basename(workbook), exportedAt: new Date().toISOString().slice(0, 10), model }, null, 1) + '\n');
  console.log(`Default grading model written to ${out}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
