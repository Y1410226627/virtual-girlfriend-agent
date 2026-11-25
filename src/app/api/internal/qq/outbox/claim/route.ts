// QQ 桥接：Python 服务领取待投递的主动消息（长轮询外的简单拉取模型）。
import { isBridgeAuthorized, qqCompanionId } from '@/lib/qq/auth';
import { claimOutboxItems } from '@/lib/qq/outbox';
import { ensureScheduler } from '@/lib/scheduler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  if (!isBridgeAuthorized(req)) {
    return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  // Python worker 每次轮询都顺手确保调度器在跑（幂等），保证"只开 QQ、不开网页"也会推进生活与提醒
  try {
    ensureScheduler();
  } catch {
    /* 调度器启动失败不影响队列领取 */
  }
  let limit = 5;
  try {
    const body = (await req.json()) as { limit?: unknown };
    const n = Math.trunc(Number(body?.limit));
    if (Number.isFinite(n) && n > 0) limit = Math.min(20, n);
  } catch {
    /* 空 body 用默认值 */
  }
  const items = claimOutboxItems(qqCompanionId(), limit);
  return Response.json({ ok: true, items });
}
