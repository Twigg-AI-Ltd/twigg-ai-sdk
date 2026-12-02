import { type NextRequest, NextResponse } from 'next/server';

/**
 * Give each visitor an anonymous id, so their chats live in their own Twigg namespace. A real
 * app would use its signed-in user instead. The cookie is also set on this request, so the
 * first render already sees it.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function proxy(request: NextRequest) {
  // Keep a cookie this proxy issued; replace anything else, so a visitor cannot pick theirs.
  if (UUID.test(request.cookies.get('uid')?.value ?? '')) return NextResponse.next();
  const uid = crypto.randomUUID();
  request.cookies.set('uid', uid);
  const response = NextResponse.next({ request: { headers: request.headers } });
  response.cookies.set('uid', uid, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 60 * 60 * 24 * 365,
    path: '/',
  });
  return response;
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
