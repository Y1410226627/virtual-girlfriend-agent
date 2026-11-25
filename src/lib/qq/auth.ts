// QQ 桥接鉴权：只允许本机 Python QQ 服务调用内部接口。
// 设计原则：
//   - Token 只放在环境变量（.env.local），绝不入库、绝不回传前端、绝不进开源副本；
//   - 比较用 timingSafeEqual，避免逐字节时序侧信道；
//   - 未配置 Token 时桥接整体关闭（返回 false，内部路由 401），不影响网页端。
import { timingSafeEqual } from 'node:crypto';

/** 专用桥接 Token（未配置 → 空串 = 桥接关闭） */
export function qqBridgeToken(): string {
  return String(process.env.QQ_BRIDGE_TOKEN || '').trim();
}

/** 请求是否携带正确的 `Authorization: Bearer <QQ_BRIDGE_TOKEN>` */
export function isBridgeAuthorized(req: Request): boolean {
  const expected = qqBridgeToken();
  if (!expected) return false;
  const raw = String(req.headers.get('authorization') || '').trim();
  const m = /^Bearer\s+(.+)$/i.exec(raw);
  if (!m) return false;
  const got = Buffer.from(m[1]!.trim(), 'utf8');
  const exp = Buffer.from(expected, 'utf8');
  return got.length === exp.length && timingSafeEqual(got, exp);
}

/** QQ 消息固定归属的伴侣 id（默认主女友 1；多女友场景可显式配置） */
export function qqCompanionId(): number {
  const n = Math.trunc(Number(process.env.QQ_COMPANION_ID || 1));
  return Number.isFinite(n) && n > 0 ? n : 1;
}

/** 允许和机器人私聊的唯一 QQ 用户 OpenID（空 = 不启用第二层白名单，仅靠 Python 侧校验） */
export function qqOwnerOpenId(): string {
  return String(process.env.QQ_OWNER_OPENID || '').trim();
}

/**
 * 是否创建 QQ 主动投递任务。
 * 只有配置了桥接 Token（说明 QQ 服务在运行）才入队，避免未接入 QQ 时队列里堆无主任务；
 * 设 QQ_PUSH_ENABLED=0 可显式关闭主动推送（只保留被动回复）。
 */
export function qqPushEnabled(): boolean {
  return !!qqBridgeToken() && String(process.env.QQ_PUSH_ENABLED || '1') !== '0';
}
