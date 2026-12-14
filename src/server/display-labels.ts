// Display-only labels (EN/AZ names of factors, options, parameters, formulas, grades, roles).
// None of these take part in a calculation, so they may be edited in any version.

import { db, type Tx } from './db';
import { localized, type Locale } from '@/i18n/core';

type Client = Tx | typeof db;

/** Copies display labels between two versions by code (used when a version is cloned). */
export async function copyDisplayLabels(fromId: number, toId: number, tx: Client = db) {
  const [src, dst] = await Promise.all([
    tx.factor.findMany({ where: { modelVersionId: fromId }, include: { options: true } }),
    tx.factor.findMany({ where: { modelVersionId: toId }, include: { options: true } }),
  ]);
  for (const f of dst) {
    const s = src.find((x) => x.code === f.code);
    if (!s) continue;
    await tx.factor.update({ where: { id: f.id }, data: { nameAz: s.nameAz, nameEn: s.nameEn } });
    for (const o of f.options) {
      const so = s.options.find((x) => x.label === o.label);
      if (so && (so.labelAz || so.labelEn)) await tx.factorOption.update({ where: { id: o.id }, data: { labelAz: so.labelAz, labelEn: so.labelEn } });
    }
  }
  for (const table of ['parameter', 'formula'] as const) {
    const rows = await (tx[table] as typeof tx.parameter).findMany({ where: { modelVersionId: fromId } });
    for (const r of rows) {
      await (tx[table] as typeof tx.parameter).updateMany({ where: { modelVersionId: toId, code: r.code }, data: { nameAz: r.nameAz, nameEn: r.nameEn } });
    }
  }
  const labels = await tx.gradeLabel.findMany({ where: { modelVersionId: fromId } });
  if (labels.length) await tx.gradeLabel.createMany({ data: labels.map((l) => ({ modelVersionId: toId, grade: l.grade, nameAz: l.nameAz, nameEn: l.nameEn })) });
}

/** code -> display name of every factor, option label -> display label per factor, grade -> name. */
export async function labelMaps(versionId: number, locale: Locale) {
  const [factors, grades] = await Promise.all([
    db.factor.findMany({ where: { modelVersionId: versionId }, include: { options: true } }),
    db.gradeLabel.findMany({ where: { modelVersionId: versionId } }),
  ]);
  const factorNames: Record<string, string> = {};
  const optionLabels: Record<string, Record<string, string>> = {};
  for (const f of factors) {
    factorNames[f.code] = localized(f, locale);
    optionLabels[f.code] = Object.fromEntries(f.options.map((o) => [o.label, localized(o, locale)]));
  }
  const gradeNames: Record<number, string> = {};
  for (const g of grades) { const n = locale === 'az' ? g.nameAz || g.nameEn : g.nameEn || g.nameAz; if (n) gradeNames[g.grade] = n; }
  return { factorNames, optionLabels, gradeNames };
}
