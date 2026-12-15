import { NextResponse, type NextRequest } from 'next/server';

/**
 * A NUL byte in an address is never legitimate and no database can hold it, so it is refused here with a 400
 * rather than reaching whichever query meets it first and coming back as a 500.
 */
export function middleware(req: NextRequest) {
  if (/%00/i.test(req.nextUrl.search) || /%00/i.test(req.nextUrl.pathname)) {
    return new NextResponse('Bad request', { status: 400 });
  }
  return NextResponse.next();
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
