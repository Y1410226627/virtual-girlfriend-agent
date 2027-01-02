import { languageIndex, translate, locales } from './locales';
// 单进程局域网访问控制。会话只存在服务端内存，重启或更换口令后失效。
import { randomBytes, timingSafeEqual } from 'node:crypto';

const WINDOW_MS = 60_000;
export const SESSION_SECONDS = 7 * 24 * 3600;

export function createGate(pin: string) {
  const expected = Buffer.from(pin);
  const sessions = new Map<string, number>();
  let failures = 0;
  let retryAt = 0;

  return {
    accepts(token: string, now: number) {
      return (sessions.get(token) ?? 0) > now;
    },
    login(input: string, now: number) {
      if (now >= retryAt) {
        failures = 0;
        retryAt = now + WINDOW_MS;
      }
      if (failures >= 8) return { retry: Math.ceil((retryAt - now) / 1000) };
      const candidate = Buffer.from(input);
      if (!expected.length || candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
        failures++;
        return { retry: 0 };
      }
      failures = 0;
      const token = randomBytes(32).toString('hex');
      if (sessions.size >= 64) sessions.delete(sessions.keys().next().value!);
      sessions.set(token, now + SESSION_SECONDS * 1000);
      return { token };
    },
  };
}

export function allowedBrowserRequest(method: string, headers: Headers, protocol: string): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) return true;
  if (headers.get('sec-fetch-site') === 'cross-site') return false;
  const origin = headers.get('origin');
  if (origin === null) return true; // 本机命令行、QQ 桥接等非浏览器调用
  try {
    const url = new URL(origin);
    return url.origin === origin && url.protocol === protocol && url.host === headers.get('host')?.toLowerCase();
  } catch {
    return false;
  }
}

export function loginPage(message = '',language?:string) {
  const index=languageIndex(language);
  const t=(word:string)=>translate(word,index);
  return `<!doctype html><html lang="${locales[index]}" dir="${index===6?'rtl':'ltr'}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t("输入访问口令")}</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100svh;display:grid;place-items:center;background:linear-gradient(145deg,#fff6ee,#fbe9ef);color:#392933;font:16px system-ui}
main{width:min(90vw,25rem);padding:2rem;border-radius:1.6rem;background:#ffffffeb;box-shadow:0 14px 55px #6e283014}
small{color:#a13c59;letter-spacing:.14em}h1{font-size:1.5rem;margin:1.4rem 0 .4rem}p{font-size:.9rem;line-height:1.7;color:#745d68}
input,button{display:block;width:100%;border:1px solid #dfcbd2;border-radius:.85rem;padding:.85rem;font:inherit}input{letter-spacing:.3em}button{margin-top:1rem;background:#a73559;color:white;cursor:pointer;border:none}strong{display:block;color:#a52a41;font-size:.9rem;margin-top:.6rem}
</style><main><small>${t("她 · 虚拟女友")}</small><h1><label for="pin">${t("输入访问口令")}</label></h1>
<p>${t("口令显示在电脑的启动窗口里。服务重启后需要重新输入。")}</p>
<form action="/access" method="post"><input id="pin" name="pin" type="password" required maxlength="128" autofocus autocomplete="current-password">
<strong role="alert">${t(message)}</strong><button>${t("进入聊天")}</button></form></main></html>`;
}
