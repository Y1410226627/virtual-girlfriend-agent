// Base URL 经统一校验后才可参与请求拼接、密钥复用或档案授权。
export function providerBase(input: string): string {
  const raw = input.trim();
  if (!/^https?:\/\/[^/]/i.test(raw) || /[?#\\\s]/.test(raw)) return '';
  try {
    const u = new URL(raw);
    if (u.username || u.password || !u.hostname) return '';
    return u.href.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function sameOrigin(a: string, b: string): boolean {
  const x = providerBase(a);
  const y = providerBase(b);
  return !!x && !!y && new URL(x).origin === new URL(y).origin;
}

export const addressError = '请填写完整的 HTTP 或 HTTPS 接口地址，去掉用户名、密码、查询参数和片段';

export function chatBaseError(value: string): string | null {
  const base = providerBase(value);
  if (!base) return addressError;
  if (/\/(chat\/completions|responses|embeddings|models)$/i.test(base)) {
    return '请只填 Base URL，例如以 /v1 结尾，程序会自动追加 /chat/completions';
  }
  return null;
}

export function envChatKey(baseUrl: string) {
  return sameOrigin(baseUrl, process.env.LLM_BASE_URL || '') ? process.env.LLM_API_KEY || '' : '';
}
