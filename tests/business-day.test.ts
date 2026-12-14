// The business day (docs/13-business-day.md) on an isolated test database, with a controlled clock (never the real
// hour): the program and the database name the same day at 23:59, 00:00, 00:01, 03:59 and 04:00 in Baku, across a
// month and a year end, and in UTC and Europe/Berlin (summer/winter time); the curation guard of the database and the
// program agree on "yesterday" at 00:30; a transaction keeps the day it started in; the test clock is honoured only
// with DATABASE_ENV=test. Grading results and snapshots are untouched.

import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { useTestDatabase } from './helpers/database';
import { enableTestCoding } from './helpers/coding';

const user = { id: 1, name: 'Business day test', companyId: 1 };
let testDb: Awaited<ReturnType<typeof useTestDatabase>>;
let db: typeof import('@/server/db').db;
let B: typeof import('@/core/business-day');
let K: typeof import('@/core/curation');

const hash = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const grading = async () => hash([await db.assessmentResult.findMany({ orderBy: { assessmentId: 'asc' } }), await db.periodSnapshotRow.findMany({ orderBy: { id: 'asc' } }), await db.evaluationPeriod.findMany({ orderBy: { id: 'asc' } })]);
/** The day the database names for an instant, in its own transaction with the test clock set. */
const dbDay = (companyId: number, at: string) => db.$transaction(async (tx) => {
  await tx.$queryRaw`SELECT set_config('nexora.test_now', ${at}, true)`;
  return (await tx.$queryRaw<{ d: string }[]>`SELECT nexora_business_day(${companyId}::int)::text AS d`)[0].d;
});
const at = async (instant: string, companyId = 1) => { process.env.NEXORA_TEST_NOW = instant; return { app: await B.businessDay(db, companyId), db: await dbDay(companyId, instant) }; };

describe('the business day: program and database agree (isolated test database, controlled clock)', () => {
  let g0: string;
  let berlin: number, utc: number;

  beforeAll(async () => {
    testDb = await useTestDatabase('business_day');
    db = (await import('@/server/db')).db;
    B = await import('@/core/business-day');
    K = await import('@/core/curation');
    g0 = await grading();
    berlin = (await db.company.create({ data: { name: 'Berlin check', timezone: 'Europe/Berlin' } })).id;
    utc = (await db.company.create({ data: { name: 'UTC check', timezone: 'UTC' } })).id;
  }, 120000);
  afterEach(() => { delete process.env.NEXORA_TEST_NOW; delete process.env.NEXORA_BUSINESS_DAY; });
  afterAll(async () => { await db?.$disconnect(); await testDb?.drop(); });

  it('Baku (UTC+4): 23:59, 00:00, 00:01, 03:59, 04:00 — the same day in the program and the database', async () => {
    const cases: [string, string][] = [
      ['2026-10-31T19:59:00Z', '2026-10-31'], // 23:59 Baku
      ['2026-10-31T20:00:00Z', '2026-11-01'], // 00:00 — the UTC date is still 10-31
      ['2026-10-31T20:01:00Z', '2026-11-01'], // 00:01
      ['2026-10-31T23:59:00Z', '2026-11-01'], // 03:59
      ['2026-11-01T00:00:00Z', '2026-11-01'], // 04:00 — the UTC date catches up
    ];
    for (const [instant, day] of cases) {
      expect(B.dayInZone(new Date(instant), 'Asia/Baku')).toBe(day);
      expect(await at(instant)).toEqual({ app: day, db: day });
    }
  });

  it('month and year ends in Baku', async () => {
    const cases: [string, string][] = [
      ['2026-11-30T19:59:00Z', '2026-11-30'], ['2026-11-30T20:00:00Z', '2026-12-01'], ['2026-11-30T23:59:00Z', '2026-12-01'],
      ['2026-12-31T19:59:00Z', '2026-12-31'], ['2026-12-31T20:00:00Z', '2027-01-01'], ['2026-12-31T20:01:00Z', '2027-01-01'], ['2026-12-31T23:59:00Z', '2027-01-01'], ['2027-01-01T00:00:00Z', '2027-01-01'],
      ['2028-02-28T20:00:00Z', '2028-02-29'], // a leap day
    ];
    for (const [instant, day] of cases) expect(await at(instant)).toEqual({ app: day, db: day });
  });

  it('another company zone: UTC, and Europe/Berlin across its summer and winter time changes', async () => {
    const utcCases: [string, string][] = [['2026-10-31T23:59:00Z', '2026-10-31'], ['2026-11-01T00:00:00Z', '2026-11-01'], ['2026-12-31T23:59:59Z', '2026-12-31'], ['2027-01-01T00:00:00Z', '2027-01-01']];
    for (const [instant, day] of utcCases) expect(await at(instant, utc)).toEqual({ app: day, db: day });
    const berlinCases: [string, string][] = [
      ['2026-03-28T22:59:00Z', '2026-03-28'], ['2026-03-28T23:00:00Z', '2026-03-29'], // winter time (UTC+1): midnight at 23:00Z
      ['2026-03-29T21:59:00Z', '2026-03-29'], ['2026-03-29T22:00:00Z', '2026-03-30'], // after the change (UTC+2): midnight at 22:00Z
      ['2026-10-24T21:59:00Z', '2026-10-24'], ['2026-10-24T22:00:00Z', '2026-10-25'], // summer time, the night of the change back
      ['2026-10-25T22:59:00Z', '2026-10-25'], ['2026-10-25T23:00:00Z', '2026-10-26'], // winter time again
    ];
    for (const [instant, day] of berlinCases) expect(await at(instant, berlin)).toEqual({ app: day, db: day });
    // the same instant is a different day for companies in different zones
    process.env.NEXORA_TEST_NOW = '2026-10-31T21:30:00Z';
    expect([await B.businessDay(db, 1), await B.businessDay(db, utc), await B.businessDay(db, berlin)]).toEqual(['2026-11-01', '2026-10-31', '2026-10-31']);
    // a day given to the test run (NEXORA_BUSINESS_DAY) is that day in every zone
    delete process.env.NEXORA_TEST_NOW;
    process.env.NEXORA_BUSINESS_DAY = '2027-03-28';
    expect([await B.businessDay(db, 1), await B.businessDay(db, utc), await B.businessDay(db, berlin)]).toEqual(['2027-03-28', '2027-03-28', '2027-03-28']);
  });

  it('the curation guard at 00:30 in Baku: "yesterday" is the same day for the program and the database', async () => {
    await enableTestCoding(db);
    const unit = await db.orgUnit.findFirstOrThrow({ where: { companyId: 1, parentId: null }, orderBy: { id: 'asc' } });
    const emp = await db.employee.create({ data: { companyId: 1, employeeNo: 'BD-1', firstName: 'B', lastName: 'Day', fullName: 'B Day' } });
    const head = await K.createHead(1, emp.id, null, user);
    // 2026-11-01 00:30 in Baku = 2026-10-31 20:30 UTC: the UTC date is 10-31, the business day 11-01
    process.env.NEXORA_TEST_NOW = '2026-10-31T20:30:00Z';
    const a = await K.assignUnit(1, { orgUnitId: unit.id, headId: head.id, validFrom: B.dateOfDay('2026-01-01'), validTo: null, reason: 'test' }, user);
    // two days back: refused by the program …
    await expect(K.endAssignment(1, a.id, B.dateOfDay('2026-10-30'), 'too early', user)).rejects.toThrow('before yesterday');
    // … and by the database on its own (a write that skips the program's check), with the same day
    await expect(db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT set_config('nexora.test_now', '2026-10-31T20:30:00Z', true)`;
      await tx.curationAssignment.update({ where: { id: a.id }, data: { validTo: B.dateOfDay('2026-10-30') } });
    })).rejects.toThrow('past dates');
    // "yesterday" of the business day (10-31) — the end the program offers at this hour — is accepted by both
    await K.endAssignment(1, a.id, B.dateOfDay('2026-10-31'), 'ended now', user);
    expect(B.dayInZone(new Date((await db.curationAssignment.findUniqueOrThrow({ where: { id: a.id } })).validTo!), 'UTC')).toBe('2026-10-31');
    // at 23:59 the evening before, yesterday is 10-30 for both
    process.env.NEXORA_TEST_NOW = '2026-10-31T19:59:00Z';
    expect(B.dayInZone(B.addDays(await B.businessDate(db, 1), -1), 'UTC')).toBe('2026-10-30');
  });

  it('a transaction keeps the day it started in (transaction_timestamp), for the program and the database', async () => {
    const r = await db.$transaction(async (tx) => {
      const first = await B.businessDay(tx, 1);
      await tx.$executeRaw`SELECT pg_sleep(1.1)`;
      const [x] = await tx.$queryRaw<{ moved: boolean; same: boolean }[]>`SELECT clock_timestamp() > transaction_timestamp() + interval '1 second' AS moved, nexora_business_day(1) = ((transaction_timestamp() AT TIME ZONE 'Asia/Baku')::date) AS same`;
      return { first, second: await B.businessDay(tx, 1), ...x };
    }, { timeout: 20000 });
    expect(r.moved).toBe(true); // the clock went on …
    expect(r.same).toBe(true); // … the day is still the one of the start of the transaction
    expect(r.second).toBe(r.first);
  });

  it('the test clock is honoured only with DATABASE_ENV=test', async () => {
    const real = await B.businessDay(db, 1);
    process.env.NEXORA_TEST_NOW = '2030-06-15T12:00:00Z';
    expect(await B.businessDay(db, 1)).toBe('2030-06-15');
    process.env.DATABASE_ENV = 'development';
    try { expect(await B.businessDay(db, 1)).toBe(real); } finally { process.env.DATABASE_ENV = 'test'; }
    // a wrong value is an error, not a silent fallback
    process.env.NEXORA_TEST_NOW = 'not a time';
    await expect(B.businessDay(db, 1)).rejects.toThrow('not an instant');
  });

  it('grading results, periods and snapshots unchanged', async () => {
    expect(await grading()).toBe(g0);
  });
});
