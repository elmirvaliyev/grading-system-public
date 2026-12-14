// Import of positions and their evaluation answers from Excel.
// Two layouts are accepted: the original workbook ("Calculation" sheet) and this system's own
// "Assessments" export. Excel is only a data carrier here — nothing calculated is imported.

import ExcelJS from 'exceljs';
import { db, dec, decOrNull, type Tx } from '../db';
import { resolveUnits } from '../positions';
import { syncPositionRefs } from '@/core/units';
import { loadModel } from '../model-repo';
import { plain, readLegacyWorkbook, type LegacyPosition } from './legacy-workbook';

export type ImportRow = Omit<LegacyPosition, 'rowNo'> & { rowNo?: number | null };

/** Column headers of the "Assessments" export; indicator columns follow, one per ANSWER indicator. */
export const POSITION_COLUMNS: [keyof ImportRow, string][] = [
  ['pcode', 'Pcode'], ['unit1Name', 'Unit 1'], ['unit1Type', 'Unit 1 type'], ['unit2Name', 'Unit 2'], ['unit2Type', 'Unit 2 type'],
  ['unit3Name', 'Unit 3'], ['unit3Type', 'Unit 3 type'], ['title', 'Position'], ['titleDetail', 'Position (detailed)'],
  ['categoryL1', 'Category 1'], ['categoryL2', 'Category 2'], ['positionCategory', 'Position category'],
  ['jobFamilyGroup', 'Job family group'], ['jobFamily', 'Job family'], ['headcount', 'Headcount'],
  ['currentBudget', 'Current budget'], ['marketMin', 'Market min'], ['marketMax', 'Market max'],
];
const NUMERIC = new Set(['headcount', 'currentBudget', 'marketMin', 'marketMax']);

export async function parseImportFile(data: ArrayBuffer, versionId: number): Promise<{ rows: ImportRow[]; layout: string }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data);
  if (wb.getWorksheet('Calculation') && wb.getWorksheet('Indicators')) {
    return { rows: (await readLegacyWorkbook(data)).positions, layout: 'original workbook (Calculation sheet)' };
  }
  const ws = wb.getWorksheet('Assessments') ?? wb.worksheets[0];
  if (!ws) throw new Error('The file has no worksheets.');
  const model = await loadModel(versionId);
  const answerFactors = model.factors.filter((f) => f.kind === 'INDICATOR' && f.sourceType === 'ANSWER');
  const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();
  const header = new Map<string, number>();
  ws.getRow(1).eachCell((c, col) => header.set(norm(plain(c.value)), col));
  if (!header.has('pcode')) throw new Error('Column "Pcode" not found in the first row. Use the Assessments export as a template.');

  const rows: ImportRow[] = [];
  for (let r = 2; r <= ws.rowCount; r++) {
    const get = (title: string) => {
      const col = header.get(norm(title));
      return col ? plain(ws.getRow(r).getCell(col).value) : null;
    };
    const pcode = String(get('Pcode') ?? '').trim();
    if (!pcode) continue;
    const row: Record<string, unknown> = { answers: {} };
    for (const [key, title] of POSITION_COLUMNS) {
      const v = get(title);
      row[key] = NUMERIC.has(key) ? (v === null || v === '' || Number.isNaN(Number(v)) ? (key.startsWith('market') ? null : 0) : Number(v)) : String(v ?? '');
    }
    row.pcode = pcode;
    for (const f of answerFactors) {
      const v = get(f.name) ?? get(f.code);
      (row.answers as Record<string, string | null>)[f.code] = v === null ? null : String(v);
    }
    rows.push(row as unknown as ImportRow);
  }
  return { rows, layout: 'Assessments sheet' };
}

/** Upserts positions (by Pcode) and their answers in the given period (with its model version). */
export async function applyImport(tx: Tx | typeof db, period: { id: number; modelVersionId: number }, rows: ImportRow[], userName: string) {
  let created = 0, updated = 0;
  const nextRow = ((await tx.position.aggregate({ _max: { rowNo: true } }))._max.rowNo ?? 0) + 1;
  let appended = 0;
  for (const r of rows) {
    const units = await resolveUnits(tx, r);
    const data = {
      title: r.title, titleDetail: r.titleDetail, categoryL1: r.categoryL1, categoryL2: r.categoryL2,
      positionCategory: r.positionCategory, jobFamilyGroup: r.jobFamilyGroup, jobFamily: r.jobFamily,
      headcount: Math.round(r.headcount || 0), currentBudget: dec(r.currentBudget || 0), marketMin: decOrNull(r.marketMin), marketMax: decOrNull(r.marketMax), ...units,
    };
    const existing = await tx.position.findFirst({ where: { pcode: r.pcode } });
    const position = existing
      ? await tx.position.update({ where: { id: existing.id }, data: { ...data, active: true } })
      : await tx.position.create({ data: { pcode: r.pcode, rowNo: r.rowNo ?? nextRow + appended++, ...data } });
    await syncPositionRefs(tx, position.id);
    if (existing) updated++; else created++;

    const assessment = await tx.assessment.upsert({
      where: { periodId_positionId: { periodId: period.id, positionId: position.id } },
      create: { positionId: position.id, periodId: period.id, modelVersionId: period.modelVersionId, createdBy: userName },
      update: {},
    });
    await tx.assessmentInput.deleteMany({ where: { assessmentId: assessment.id } });
    const inputs = Object.entries(r.answers).map(([factorCode, value]) => ({ assessmentId: assessment.id, factorCode, value }));
    if (inputs.length) await tx.assessmentInput.createMany({ data: inputs });
  }
  return { created, updated };
}
