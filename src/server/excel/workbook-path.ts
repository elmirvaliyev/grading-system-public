import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../..');

/** Location of the original workbook: LEGACY_WORKBOOK if set and present, else next to or above the project. */
export function legacyWorkbookPath(): string {
  const candidates = [
    ...(process.env.LEGACY_WORKBOOK ? [path.resolve(ROOT, process.env.LEGACY_WORKBOOK)] : []),
    path.resolve(ROOT, '../Grading Rev1.xlsx'),
    path.resolve(ROOT, '../../Grading Rev1.xlsx'),
  ];
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) throw new Error(`Grading Rev1.xlsx not found. Looked in:\n  ${candidates.join('\n  ')}\nSet LEGACY_WORKBOOK in .env to its location.`);
  return found;
}
