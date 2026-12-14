import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

/**
 * Says which application answers on this port. The check scripts read it before they post any form,
 * so test data can never be sent to another program or to the live system. `check` is the one-time
 * token of an isolated check run; a normally started server reports isolated: false and no token.
 */
export async function GET() {
  const isolated = process.env.CHECK_ISOLATED === '1';
  return NextResponse.json({ app: 'grading-management-system', isolated, check: isolated ? process.env.CHECK_TOKEN ?? null : null }, { headers: { 'Cache-Control': 'no-store' } });
}
