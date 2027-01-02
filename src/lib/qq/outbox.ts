import { conversationPolicy, remindersAllowed } from '../companion-cues';
import { boundaryIssue } from '../dialogue-policy';
import { withCompanion } from '../companion-context';
import {contactAllowed} from '../contact-policy';
// QQ 主动消息投递队列（Transactional Outbox）：
//   她生成主动消息时，先把消息写进本机 messages，再在**同一事务**里写入一条投递任务；
//   Python 服务通过内部接口领取任务、调用 QQ API 发送、回报结果。
// 这样即使 QQ 发送失败/无权限，网页端消息、记忆、关系数值都不受影响，也不会重复生成。
import { dbAll, dbGet, dbRun, tx } from '../db';
import { cId } from '../companion-context';
import { nowIso } from '../utils';
import { qqPushEnabled } from './auth';

export const OUTBOX_CHANNEL_QQ = 'qq';
/** 领取租约：Python 进程异常退出后，过期即可被重新领取 */
export const OUTBOX_LEASE_MS = 120_000;
/** 最多尝试次数（含首次） */
export const OUTBOX_MAX_ATTEMPTS = 5;
/** 第 1/2/3/4 次失败后的重试等待 */
const RETRY_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];

export interface OutboxItem {
  id: number;
  messageId: number;
  deliveryKey: string;
  content: string;
  attempts: number;
}

interface OutboxRow {
  id: number;
  message_id: number;
  delivery_key: string;
  attempts: number;
  status: string;
}

/**
 * 低层入队（不做开关判断）。必须在"保存消息"的同一事务里调用，
 * 保证不会出现"网页有消息、QQ 队列没任务"。
 * 同一 delivery_key 重复入队会被 UNIQUE 约束忽略（幂等）。
 */
export function enqueueDelivery(
  channel: string,
  deliveryKey: string,
  messageId: number,
  companionId: number = cId()
): boolean {
  const key = String(deliveryKey || '').trim();
  if (!key || !Number.isFinite(messageId) || messageId <= 0) return false;
  const res = dbRun(
    `INSERT OR IGNORE INTO channel_outbox
       (channel, companion_id, message_id, delivery_key, status, attempts, created_at)
     VALUES (?, ?, ?, ?, 'pending', 0, ?)`,
    channel,
    companionId,
    messageId,
    key,
    nowIso()
  );
  return res.changes > 0;
}

/** QQ 主动投递入队（未配置桥接 Token 时自动跳过，不影响本地功能） */
export function enqueueQqDelivery(deliveryKey: string, messageId: number, companionId?: number): boolean {
  if (!qqPushEnabled()) return false;
  return enqueueDelivery(OUTBOX_CHANNEL_QQ, deliveryKey, messageId, companionId ?? cId());
}

/**
 * 把过期租约的 sending 任务放回 pending（进程崩溃/重启后的恢复）。
 * 返回恢复条数。
 */
export function recoverExpiredOutboxLeases(now = Date.now(), companionId?: number): number {
  const res = companionId
    ? dbRun(
        "UPDATE channel_outbox SET status = 'pending', lease_until = NULL WHERE channel = ? AND companion_id = ? AND status = 'sending' AND (lease_until IS NULL OR lease_until < ?)",
        OUTBOX_CHANNEL_QQ,
        companionId,
        now
      )
    : dbRun(
        "UPDATE channel_outbox SET status = 'pending', lease_until = NULL WHERE channel = ? AND status = 'sending' AND (lease_until IS NULL OR lease_until < ?)",
        OUTBOX_CHANNEL_QQ,
        now
      );
  return res.changes;
}

/**
 * 领取待投递任务：pending/retry 且到期、无有效租约 → 标 sending + 续租。
 * 返回的消息文本来自 messages 表（事实源），不信任队列里的快照。
 */
export function claimOutboxItems(companionId: number, limit = 5, now = Date.now()): OutboxItem[] {
  const take = Math.max(1, Math.min(20, Math.trunc(limit) || 5));
  return tx(() => {
    recoverExpiredOutboxLeases(now, companionId);
    const rows = dbAll<OutboxRow>(
      `SELECT id, message_id, delivery_key, attempts, status FROM channel_outbox
        WHERE channel = ? AND companion_id = ?
          AND status IN ('pending', 'retry')
          AND (next_retry_at IS NULL OR next_retry_at <= ?)
          AND (lease_until IS NULL OR lease_until < ?)
        ORDER BY id ASC LIMIT ?`,
      OUTBOX_CHANNEL_QQ,
      companionId,
      now,
      now,
      take
    );
    const items: OutboxItem[] = [];
    for (const r of rows) {
      if (!withCompanion(companionId,()=>r.delivery_key.startsWith('reminder:')?remindersAllowed(new Date(now)):contactAllowed(new Date(now)))) {
        dbRun("UPDATE channel_outbox SET status='blocked', last_error='quiet', lease_until=NULL WHERE id=? AND status IN ('pending','retry')",r.id);
        continue;
      }
      const held = dbGet<{content:string}>('SELECT content FROM messages WHERE companion_id=? AND id=?',companionId,r.message_id);
      if(held && withCompanion(companionId,()=>boundaryIssue(conversationPolicy('',new Date(now)),held.content))){
        dbRun("UPDATE channel_outbox SET status='blocked', last_error='boundary', lease_until=NULL WHERE id=?",r.id);
        continue;
      }
      const claimed = dbRun(
        `UPDATE channel_outbox
            SET status = 'sending', attempts = attempts + 1, lease_until = ?
          WHERE id = ? AND status IN ('pending', 'retry')`,
        now + OUTBOX_LEASE_MS,
        r.id
      );
      if (claimed.changes !== 1) continue;
      const msg = dbGet<{ content: string }>(
        'SELECT content FROM messages WHERE id = ? AND companion_id = ?',
        r.message_id,
        companionId
      );
      if (!msg) {
        // 本地消息已被删除：不再无意义重试
        dbRun(
          "UPDATE channel_outbox SET status = 'failed', last_error = ?, lease_until = NULL WHERE id = ?",
          'message_missing',
          r.id
        );
        continue;
      }
      items.push({
        id: r.id,
        messageId: Number(r.message_id),
        deliveryKey: r.delivery_key,
        content: String(msg.content || ''),
        attempts: Number(r.attempts) + 1,
      });
    }
    return items;
  });
}

export type OutboxAckStatus = 'sent' | 'retry' | 'blocked' | 'failed';

/**
 * 回报投递结果：
 *   sent    → 完成
 *   retry   → 指数退避重试；超过最大次数转 failed
 *   blocked → 平台无权限（如主动消息未开放），停止重试但保留记录
 *   failed  → 其它永久失败
 */
export function ackOutboxItem(id: number, status: OutboxAckStatus, error?: string | null, now = Date.now()): boolean {
  const row = dbGet<OutboxRow>(
    'SELECT id, message_id, delivery_key, attempts, status FROM channel_outbox WHERE id = ?',
    id
  );
  if (!row) return false;
  const errText = error ? String(error).slice(0, 500) : null;

  if (status === 'sent') {
    return (
      dbRun(
        "UPDATE channel_outbox SET status = 'sent', sent_at = ?, last_error = NULL, lease_until = NULL, next_retry_at = NULL WHERE id = ?",
        nowIso(),
        id
      ).changes > 0
    );
  }
  if (status === 'blocked') {
    return (
      dbRun(
        "UPDATE channel_outbox SET status = 'blocked', last_error = ?, lease_until = NULL, next_retry_at = NULL WHERE id = ?",
        errText || 'blocked_by_platform',
        id
      ).changes > 0
    );
  }
  if (status === 'failed') {
    return (
      dbRun(
        "UPDATE channel_outbox SET status = 'failed', last_error = ?, lease_until = NULL, next_retry_at = NULL WHERE id = ?",
        errText || 'failed',
        id
      ).changes > 0
    );
  }

  // retry
  const attempts = Number(row.attempts) || 0;
  if (attempts >= OUTBOX_MAX_ATTEMPTS) {
    return (
      dbRun(
        "UPDATE channel_outbox SET status = 'failed', last_error = ?, lease_until = NULL, next_retry_at = NULL WHERE id = ?",
        errText || 'max_attempts',
        id
      ).changes > 0
    );
  }
  const delay = RETRY_BACKOFF_MS[Math.max(0, attempts - 1)] ?? RETRY_BACKOFF_MS[RETRY_BACKOFF_MS.length - 1]!;
  return (
    dbRun(
      "UPDATE channel_outbox SET status = 'retry', last_error = ?, lease_until = NULL, next_retry_at = ? WHERE id = ?",
      errText,
      now + delay,
      id
    ).changes > 0
  );
}

/** 只读统计（设置页/排查用） */
export function outboxStats(companionId: number = cId()): Record<string, number> {
  const rows = dbAll<{ status: string; c: number }>(
    'SELECT status, COUNT(*) AS c FROM channel_outbox WHERE channel = ? AND companion_id = ? GROUP BY status',
    OUTBOX_CHANNEL_QQ,
    companionId
  );
  const out: Record<string, number> = {};
  for (const r of rows) out[String(r.status)] = Number(r.c);
  return out;
}
