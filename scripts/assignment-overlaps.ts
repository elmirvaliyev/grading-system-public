// READ-ONLY: primary assignments of one employee that overlap in days (UTC calendar days, an open end = until
// further notice). Migration 20261029140000_structure_activation refuses to run while there are any; nothing is
// corrected automatically. Usage: npx tsx scripts/assignment-overlaps.ts

import { db } from '@/server/db';

async function main() {
  const rows = await db.$queryRaw<{ employeeNo: string; a: number; aStart: Date; aEnd: Date | null; b: number; bStart: Date; bEnd: Date | null }[]>`
    SELECT e."employeeNo", a."id" AS a, a."startDate" AS "aStart", a."endDate" AS "aEnd", b."id" AS b, b."startDate" AS "bStart", b."endDate" AS "bEnd"
    FROM "EmployeeAssignment" a JOIN "EmployeeAssignment" b ON a."employeeId" = b."employeeId" AND a."id" < b."id" AND a."isPrimary" AND b."isPrimary"
    JOIN "Employee" e ON e."id" = a."employeeId"
    WHERE daterange((a."startDate" AT TIME ZONE 'UTC')::date, (a."endDate" AT TIME ZONE 'UTC')::date, '[]') && daterange((b."startDate" AT TIME ZONE 'UTC')::date, (b."endDate" AT TIME ZONE 'UTC')::date, '[]')
    ORDER BY e."employeeNo", a."id"`;
  const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : 'open');
  console.log(`${rows.length} overlapping pair(s) of primary assignments`);
  for (const r of rows) console.log(`  ${r.employeeNo}: #${r.a} ${day(r.aStart)} – ${day(r.aEnd)}  and  #${r.b} ${day(r.bStart)} – ${day(r.bEnd)}`);
}

main().catch((e) => { console.error(e); process.exit(1); }).finally(() => db.$disconnect());
