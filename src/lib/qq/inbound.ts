// QQ 入站事件持久化去重：
//   QQ WebSocket 断线重连/平台重放可能把同一条消息事件再送一次。
//   SDK 的进程内去重只在本次运行有效；真正跨重启的保障是数据库唯一约束。
//
// 状态机：processing → completed（成功） / failed（可重试）
//   - 同一 external_message_id 再次到达：
//       completed → 直接回放上次回复（不重复生成、不重复写消息）
//       processing 且未超时 → busy（让调用方稍后重试，避免并发双跑）
//       failed / processing 超时 → 重新标记 processing 后重跑
import { dbGet, dbRun, tx } from '../db';
import { nowIso } from '../utils';

export const INBOUND_CHANNEL = 'qq';

/** processing 超过这个时长视为"上次进程中断"，允许重跑（单轮生成通常 <2 分钟） */
const STALE_PROCESSING_MS = 10 * 60 * 1000;

export interface InboundRow {
  id: number;
  channel: string;
  external_message_id: string;
  companion_id: number;
  user_message_id: number | null;
  assistant_message_id: number | null;
  status: string;
  received_at: string;
  updated_at: string;
  last_error: string | null;
}

export type InboundClaim =
  | { kind: 'new'; id: number }
  | { kind: 'busy'; id: number }
  | { kind: 'replay'; id: number; assistantMessageId: number; finalText: string };

function findEvent(channel: string, externalMessageId: string): InboundRow | null {
  return (
    dbGet<InboundRow>(
      'SELECT * FROM channel_inbound_events WHERE channel = ? AND external_message_id = ?',
      channel,
      externalMessageId
    ) ?? null
  );
}

/**
 * 领取一条入站事件（幂等）。
 * 返回 replay 时调用方应直接把 finalText 回发给 QQ，不再触发生成。
 */
export function claimInboundEvent(
  externalMessageId: string,
  companionId: number,
  channel: string = INBOUND_CHANNEL,
  now = Date.now()
): InboundClaim {
  const external = String(externalMessageId || '').trim();
  if (!external) throw new Error('externalMessageId 不能为空');
  return tx(() => {
    const row = findEvent(channel, external);
    const nowText = nowIso();

    if (!row) {
      const res = dbRun(
        `INSERT INTO channel_inbound_events
           (channel, external_message_id, companion_id, status, received_at, updated_at)
         VALUES (?, ?, ?, 'processing', ?, ?)`,
        channel,
        external,
        companionId,
        nowText,
        nowText
      );
      return { kind: 'new', id: Number(res.lastInsertRowid) } as const;
    }

    if (row.status === 'completed' && row.assistant_message_id) {
      const msg = dbGet<{ content: string }>(
        'SELECT content FROM messages WHERE id = ? AND companion_id = ?',
        row.assistant_message_id,
        row.companion_id
      );
      if (msg) {
        return {
          kind: 'replay',
          id: row.id,
          assistantMessageId: row.assistant_message_id,
          finalText: String(msg.content || ''),
        } as const;
      }
      // 上次回复已被用户删除：落到"重跑"分支，下面统一重置状态
    }

    const updatedAt = Date.parse(row.updated_at || '');
    const fresh = Number.isFinite(updatedAt) && now - updatedAt < STALE_PROCESSING_MS;
    if (row.status === 'processing' && fresh) return { kind: 'busy', id: row.id } as const;

    dbRun(
      `UPDATE channel_inbound_events
          SET status = 'processing', user_message_id = NULL, assistant_message_id = NULL,
              updated_at = ?, last_error = NULL
        WHERE id = ?`,
      nowText,
      row.id
    );
    return { kind: 'new', id: row.id } as const;
  });
}

/** 本轮成功：记录本地消息 id（供重放/排查） */
export function completeInboundEvent(
  id: number,
  userMessageId: number | null,
  assistantMessageId: number | null
): void {
  dbRun(
    `UPDATE channel_inbound_events
        SET status = 'completed', user_message_id = ?, assistant_message_id = ?, updated_at = ?, last_error = NULL
      WHERE id = ?`,
    userMessageId,
    assistantMessageId,
    nowIso(),
    id
  );
}

/** 本轮失败：保留错误，后续同一事件可重试（超过 10 分钟或失败状态下直接重跑） */
export function failInboundEvent(id: number, error: string): void {
  dbRun(
    "UPDATE channel_inbound_events SET status = 'failed', updated_at = ?, last_error = ? WHERE id = ?",
    nowIso(),
    String(error || '').slice(0, 500),
    id
  );
}
