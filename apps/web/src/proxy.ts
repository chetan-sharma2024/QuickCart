import { NextResponse, type NextRequest } from 'next/server';
import { CORRELATION_ID_HEADER, resolveCorrelationId } from '@quickcart/contracts';

const PROTECTED_PAGE_PREFIXES = [
  '/account',
  '/checkout',
  '/notifications',
  '/orders',
  '/payment',
  '/admin',
  '/delivery',
] as const;

const SESSION_COOKIE_NAMES = [
  '__Secure-authjs.session-token',
  'authjs.session-token',
  '__Secure-next-auth.session-token',
  'next-auth.session-token',
] as const;

function isProtectedPagePath(pathname: string): boolean {
  return PROTECTED_PAGE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function hasSessionCookie(request: NextRequest): boolean {
  return SESSION_COOKIE_NAMES.some((name) => Boolean(request.cookies.get(name)?.value));
}

function isSafeRelativePath(pathWithSearch: string): boolean {
  return pathWithSearch.startsWith('/') && !pathWithSearch.startsWith('//');
}

/**
 * Edge-safe Next.js 16 request proxy for Stage 03.
 * Propagates X-Correlation-Id and enforces an optimistic session cookie check on
 * protected page routes while authoritative DB session/status/role enforcement
 * executes inside Node runtime Route Handlers and Server Components.
 */
export function proxy(request: NextRequest): NextResponse {
  const correlationId = resolveCorrelationId(request.headers.get(CORRELATION_ID_HEADER));
  const { pathname, search } = request.nextUrl;

  if (
    !pathname.startsWith('/api/') &&
    isProtectedPagePath(pathname) &&
    !hasSessionCookie(request)
  ) {
    const candidateReturn = `${pathname}${search}`;
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = '/login';
    loginUrl.search = '';
    if (isSafeRelativePath(candidateReturn)) {
      loginUrl.searchParams.set('returnTo', candidateReturn);
    }

    const redirectResponse = NextResponse.redirect(loginUrl);
    redirectResponse.headers.set(CORRELATION_ID_HEADER, correlationId);
    return redirectResponse;
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(CORRELATION_ID_HEADER, correlationId);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
  response.headers.set(CORRELATION_ID_HEADER, correlationId);
  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|_next/hmr|_next/webpack-hmr|favicon.ico|icon.svg|assets/).*)',
  ],
};
