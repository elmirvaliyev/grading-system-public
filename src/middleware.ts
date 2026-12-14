import { NextResponse, type NextRequest } from 'next/server';

// Tells the server which route is being requested, so the permission check in requireUser() can be
// applied centrally to every page. The header is always overwritten here, so a client cannot set it.
export function middleware(req: NextRequest) {
  const headers = new Headers(req.headers);
  headers.set('x-pathname', req.nextUrl.pathname);
  return NextResponse.next({ request: { headers } });
}

export const config = { matcher: ['/((?!_next/|favicon.ico).*)'] };
