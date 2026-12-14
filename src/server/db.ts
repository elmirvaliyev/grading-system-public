import { PrismaClient } from '@prisma/client';

const g = globalThis as unknown as { prisma?: PrismaClient };

// DB_QUERY_LOG=1 prints every query with its duration (measurements, scripts/perf-check.ts); off by default
const logQueries = process.env.DB_QUERY_LOG === '1';
function create(): PrismaClient {
  if (!logQueries) return new PrismaClient();
  const client = new PrismaClient({ log: [{ emit: 'event', level: 'query' }] });
  client.$on('query' as never, (e: { duration: number; query: string }) => console.log(`[db] ${e.duration} ${e.query.replace(/\s+/g, ' ').slice(0, 200)}`));
  return client;
}

export const db = g.prisma ?? create();
if (process.env.NODE_ENV !== 'production') g.prisma = db;

// Calculation numbers are stored as exact decimal text (see prisma/schema.prisma).
// String(n) is the shortest text that parses back to the same double, so the round trip is exact.
export const dec = (n: number): string => String(n);
export const decOrNull = (n: number | null | undefined): string | null => (n === null || n === undefined ? null : String(n));
export const num = (s: string): number => Number(s);
export const numOrNull = (s: string | null | undefined): number | null => (s === null || s === undefined || s === '' ? null : Number(s));

export type Tx =Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];
