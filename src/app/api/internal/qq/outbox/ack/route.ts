// QQ 桥接：Python 服务回报主动消息投递结果（sent / retry / blocked / failed）。
import { isBridgeAuthorized } from '@/lib/qq/auth';
import { ackOutboxItem, type OutboxAckStatus } from '@/lib/qq/outbox';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const STATUSES: OutboxAckStatus[] = ['sent', 'retry', 'blocked', 'failed'];

export async function POST(req: Request) {
  if (!isBridgeAuthorized(req)) {
    return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  let body: { id?: unknown; status?: unknown; error?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }
  const id = Math.trunc(Number(body.id));
  const status = String(body.status ?? '') as OutboxAckStatus;
  if (!Number.isFinite(id) || id <= 0) return Response.json({ ok: false, error: 'invalid_id' }, { status: 400 });
  if (!STATUSES.includes(status)) return Response.json({ ok: false, error: 'invalid_status' }, { status: 400 });
  const error = typeof body.error === 'string' ? body.error : null;
  const ok = ackOutboxItem(id, status, error);
  return Response.json({ ok });
}
