import { NextResponse, type NextRequest } from 'next/server';
import { allowedBrowserRequest, createGate, loginPage, SESSION_SECONDS } from './lib/access';

const COOKIE = 'gf_session';
const privacy = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
let gate: ReturnType<typeof createGate> | undefined;

function challenge(req: NextRequest, message = '', retry = 0) {
  const headers = new Headers(privacy);
  // 浏览器表单提交需要同源 Origin；no-referrer 会使部分浏览器将它置为 null。
  headers.set('Referrer-Policy', 'same-origin');
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  if (retry) headers.set('Retry-After', String(retry));
  return new NextResponse(loginPage(message,req.cookies.get('her_language')?.value), { status: retry ? 429 : 401, headers });
}

// Next 会规范化重定向的回环主机名。使用相对导航，让会话留在用户实际登录的域名上。
function enterHome() {
  return new NextResponse(
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>进入聊天</title><a href="/">进入聊天</a></html>',
    { status: 200, headers: { ...privacy, 'Content-Type': 'text/html; charset=utf-8' } }
  );
}

export async function middleware(req: NextRequest) {
  try {
    const { pathname, protocol, searchParams } = req.nextUrl;
    const api = pathname.startsWith('/api/');
    if (!allowedBrowserRequest(req.method, req.headers, protocol)) {
      return NextResponse.json({ error: '请在本应用内操作' }, { status: 403, headers: privacy });
    }
    const pin = process.env.ACCESS_PIN;
    if (pin && !pathname.startsWith('/api/internal/qq/')) {
      gate ??= createGate(pin);
      // 旧书签只移除地址里的口令，禁止通过 URL 设置会话。
      if (req.method === 'GET' && searchParams.has('pin')) {
        return enterHome();
      }
      if (pathname === '/access' && req.method === 'POST') {
        if (Number(req.headers.get('content-length') ?? Infinity) > 2048 ||
            !req.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
          return challenge(req, '请使用下方表单登录');
        }
        const value = new URLSearchParams(await req.text()).get('pin') || '';
        const result = gate.login(value, Date.now());
        if (!result.token) return result.retry
          ? challenge(req, `尝试次数过多，请在 ${result.retry} 秒后重试`, result.retry)
          : challenge(req, '口令不正确，请核对启动窗口');
        const response = enterHome();
        response.cookies.set(COOKIE, result.token, {
          httpOnly: true, sameSite: 'strict', secure: protocol === 'https:', path: '/', maxAge: SESSION_SECONDS,
        });
        return response;
      }
      if (!gate.accepts(req.cookies.get(COOKIE)?.value || '', Date.now())) {
        if (api) return NextResponse.json({ error: '请刷新页面并输入访问口令' }, { status: 401, headers: privacy });
        return challenge(req);
      }
    }
    const response = NextResponse.next();
    response.headers.set('X-Frame-Options', 'DENY');
    response.headers.set('Referrer-Policy', 'same-origin');
    if (api) response.headers.set('Cache-Control', privacy['Cache-Control']);
    return response;
  } catch {
    return NextResponse.json({ error: '访问验证暂不可用，请重启服务' }, { status: 503, headers: privacy });
  }
}

export const config = {
  runtime: 'nodejs',
  matcher: ['/((?!_next/static/|_next/image/|favicon.ico$).*)'],
};
