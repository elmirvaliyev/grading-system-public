// The business day (docs/13-business-day.md): one rule for the program and the database.
//
// Moments are UTC instants. A calendar day — a DATE column, or a date-only value kept as UTC midnight — is a day of
// the company's calendar: the date of an instant in the company's time zone (Company.timezone, IANA). Never the UTC
// date of `new Date()` and never the server's local zone.
//
// The database gives the day: nexora_business_day(company) (migration 20261101100000) is the company's day at the
// start of the current transaction, and its guards use it. The program reads the same function — inside the
// transaction it writes in, so the program and the guards agree on the day for the whole transaction, also when it
// runs across midnight. A transaction belongs to the day it started in.
//
// Test databases only (DATABASE_ENV=test in the program AND a database named nexora_test_* in PostgreSQL): a run may
// set the clock — NEXORA_TEST_NOW (an instant) or NEXORA_BUSINESS_DAY (a day) — which the program passes to the
// database for the transaction (nexora.test_now). Nothing a user sends can set it; elsewhere it is ignored.

import type { Prisma, PrismaClient } from '@prisma/client';
import { db } from '@/server/db';

type Client = PrismaClient | Prisma.TransactionClient;
export const DEFAULT_TIME_ZONE = 'Asia/Baku';
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The calendar day (YYYY-MM-DD) of an instant in a time zone. */
export function dayInZone(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** A calendar day as the program keeps it: its UTC midnight (the value of a DATE column, or of a date-only field). */
export const dateOfDay = (day: string) => new Date(`${day}T00:00:00Z`);
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/** The offset of a time zone from UTC at an instant, in ms. */
function offsetMs(at: Date, timeZone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant of a local wall-clock time of a day in a time zone (e.g. noon), DST included. */
export function zonedInstant(day: string, time: string, timeZone: string): Date {
  const guess = new Date(`${day}T${time}Z`);
  const first = new Date(guess.getTime() - offsetMs(guess, timeZone));
  return new Date(guess.getTime() - offsetMs(first, timeZone));
}

export async function companyTimeZone(client: Client, companyId: number): Promise<string> {
  const c = await client.company.findUnique({ where: { id: companyId }, select: { timezone: true } });
  return c?.timezone || DEFAULT_TIME_ZONE;
}

/** Test databases only: the clock a run has set, as an instant (ISO), or null. Never read outside DATABASE_ENV=test. */
async function testInstant(client: Client, companyId: number): Promise<string | null> {
  if (process.env.DATABASE_ENV !== 'test') return null;
  const now = process.env.NEXORA_TEST_NOW;
  if (now) { const d = new Date(now); if (Number.isNaN(d.getTime())) throw new Error('NEXORA_TEST_NOW is not an instant'); return d.toISOString(); }
  const day = process.env.NEXORA_BUSINESS_DAY;
  if (day) { if (!DAY.test(day)) throw new Error('NEXORA_BUSINESS_DAY is not a day'); return zonedInstant(day, '12:00:00', await companyTimeZone(client, companyId)).toISOString(); }
  return null;
}

/**
 * The company's business day (YYYY-MM-DD), from the database: inside a transaction, the day its guards use for that
 * transaction. Pass the transaction client when the day decides a write.
 */
export async function businessDay(client: Client, companyId: number): Promise<string> {
  const test = await testInstant(client, companyId);
  const rows = test
    ? await client.$queryRaw<{ d: string }[]>`WITH s AS MATERIALIZED (SELECT set_config('nexora.test_now', ${test}, true) AS v) SELECT nexora_business_day(${companyId}::int)::text AS d FROM s`
    : await client.$queryRaw<{ d: string }[]>`SELECT nexora_business_day(${companyId}::int)::text AS d`;
  return rows[0].d;
}

/** The business day as the program keeps a day (UTC midnight). */
export async function businessDate(client: Client, companyId: number): Promise<Date> {
  return dateOfDay(await businessDay(client, companyId));
}

/** The business day outside any transaction (screens, reads). */
export const businessToday = (companyId: number, client: Client = db) => businessDay(client, companyId);
