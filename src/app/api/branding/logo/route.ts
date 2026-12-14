import { NextResponse } from 'next/server';
import { getLogoFile } from '@/server/branding';

export const dynamic = 'force-dynamic';

/** The configured logo. Public, because the login page shows it. */
export async function GET(req: Request) {
  const kind = new URL(req.url).searchParams.get('kind');
  const logo = await getLogoFile(kind === 'light' || kind === 'dark' ? kind : 'main');
  if (!logo) return new NextResponse(null, { status: 404 });
  return new NextResponse(new Uint8Array(logo.bytes), {
    headers: {
      'Content-Type': logo.mime,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      // an SVG opened directly must not be able to run or load anything
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    },
  });
}
