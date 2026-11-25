// QQ 桥接入站入口（仅本机 Python 服务调用）：
//   OpenID/Token 双重校验 → 持久化去重 → 复用原聊天引擎（/api/chat 的同一套流程）→ 返回完整回复。
// 为什么不是让 Python 直接调 /api/chat：
//   1) 网页口令（ACCESS_PIN）在 middleware 里会拦截机器调用，而 edge middleware 里做不了可靠的密钥比较；
//   2) 内部入口可以集中做"事件去重 + 来源标记 + 失败留痕"，网页端零改动、零风险。
import { errMsg } from '@/lib/utils';
import { isBridgeAuthorized, qqCompanionId, qqOwnerOpenId } from '@/lib/qq/auth';
import { claimInboundEvent, completeInboundEvent, failInboundEvent } from '@/lib/qq/inbound';
import { ensureScheduler } from '@/lib/scheduler';
import { POST as chatPOST } from '@/app/api/chat/route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface InboundBody {
  externalMessageId?: unknown;
  content?: unknown;
  userOpenId?: unknown;
}

interface SseEvent {
  type?: string;
  text?: string;
  message?: string;
  assistantMessageId?: number | null;
  userMessageId?: number | null;
}

interface ParsedSse {
  finalText: string | null;
  assistantMessageId: number | null;
  userMessageId: number | null;
  error: string | null;
}

/** 从 /api/chat 的 SSE 文本里提取 final / done / error（第一版只取完整回复，不逐 delta 转发） */
function parseSse(text: string): ParsedSse {
  const out: ParsedSse = { finalText: null, assistantMessageId: null, userMessageId: null, error: null };
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    let ev: SseEvent;
    try {
      ev = JSON.parse(payload) as SseEvent;
    } catch {
      continue;
    }
    if (ev.type === 'error' && ev.message) out.error = String(ev.message);
    if (ev.type === 'final' && typeof ev.text === 'string') out.finalText = ev.text;
    if (ev.type === 'done') {
      if (typeof ev.assistantMessageId === 'number') out.assistantMessageId = ev.assistantMessageId;
      if (typeof ev.userMessageId === 'number') out.userMessageId = ev.userMessageId;
    }
  }
  return out;
}

export async function POST(req: Request) {
  if (!isBridgeAuthorized(req)) {
    return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  // QQ 用户可能整天不开网页：任何一条 QQ 消息都顺手确保后台调度器已启动（幂等，多实例有数据库租约）
  try {
    ensureScheduler();
  } catch {
    /* 调度器启动失败不影响本条回复 */
  }

  let body: InboundBody = {};
  try {
    body = (await req.json()) as InboundBody;
  } catch {
    return Response.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }

  const externalMessageId = String(body.externalMessageId ?? '').trim();
  const content = String(body.content ?? '').trim();
  const userOpenId = String(body.userOpenId ?? '').trim();
  if (!externalMessageId) return Response.json({ ok: false, error: 'missing_external_message_id' }, { status: 400 });
  if (!content) return Response.json({ ok: false, error: 'empty_content' }, { status: 400 });
  if (content.length > 4000) return Response.json({ ok: false, error: 'content_too_long' }, { status: 400 });

  // 第二层白名单：Python 侧已按 OpenID 过滤，这里再挡一次（防止绕过 Python 直调内部接口）
  const owner = qqOwnerOpenId();
  if (owner && userOpenId && userOpenId !== owner) {
    return Response.json({ ok: false, error: 'user_not_allowed' }, { status: 403 });
  }

  const companionId = qqCompanionId();
  const claim = claimInboundEvent(externalMessageId, companionId);
  if (claim.kind === 'replay') {
    return Response.json({
      ok: true,
      duplicate: true,
      finalText: claim.finalText,
      assistantMessageId: claim.assistantMessageId,
    });
  }
  if (claim.kind === 'busy') {
    // QQ 事件重放撞上正在生成的一轮：让 Python 稍后重试（它会把同一条事件再送一次，届时命中 replay）
    return Response.json({ ok: false, error: 'duplicate_in_progress' }, { status: 409 });
  }

  try {
    const url = new URL('http://127.0.0.1/api/chat');
    url.searchParams.set('companionId', String(companionId));
    const chatReq = new Request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        // chat 路由据此给消息打上 channel=qq（只影响 meta，不改变任何业务数值）
        'x-qq-external-message-id': externalMessageId,
      },
      body: JSON.stringify({ content }),
    });
    const res = await chatPOST(chatReq);
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      failInboundEvent(claim.id, `chat_http_${res.status}: ${detail.slice(0, 200)}`);
      return Response.json({ ok: false, error: `chat_http_${res.status}` }, { status: 502 });
    }

    const parsed = parseSse(await res.text());
    if (parsed.error || !parsed.finalText) {
      failInboundEvent(claim.id, parsed.error || 'empty_reply');
      return Response.json({ ok: false, error: parsed.error || 'empty_reply' }, { status: 502 });
    }

    completeInboundEvent(claim.id, parsed.userMessageId, parsed.assistantMessageId);
    return Response.json({
      ok: true,
      finalText: parsed.finalText,
      userMessageId: parsed.userMessageId,
      assistantMessageId: parsed.assistantMessageId,
    });
  } catch (e) {
    failInboundEvent(claim.id, errMsg(e));
    return Response.json({ ok: false, error: errMsg(e) }, { status: 502 });
  }
}
