import { NextResponse } from 'next/server';

export function middleware(request) {
  const { pathname } = request.nextUrl;

  // 放行：登录页 + 所有 API 路由（API 自行处理鉴权）
  if (pathname.startsWith('/login') || pathname.startsWith('/api/')) {
    return NextResponse.next();
  }

  // 检查 session cookie
  const session = request.cookies.get('humaner_session');
  if (!session || session.value !== 'ok') {
    const loginUrl = new URL('/login', request.url);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

// Allow Service Worker (/sw.js) to load before login so PWA offline shell can
// install for unauthenticated visitors too. Same for icons/ pwa assets.
export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|avatars|manifest.json|apple-touch-icon|clipper|sw\\.js|icons).*)'],
};
