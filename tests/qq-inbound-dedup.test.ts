// QQ 入站去重回归：processing/busy、completed 回放、failed/超时可重跑
// 隐私：使用独立的临时库（os.tmpdir），绝不触碰 data/ 下的真实数据
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const DB = path.join(os.tmpdir(), `gf-test-qq-dedup-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB;

const dbMod = await import('../src/lib/db.ts');
const inbound = await import('../src/lib/qq/inbound.ts');
const engine = await import('../src/lib/engine.ts');
dbMod.getDb();

after(() => {
  try {
    dbMod.getDb().close();
  } catch {
    /* 已关闭 */
  }
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

test('首次事件 → new；处理中重复到达 → busy', () => {
  const first = inbound.claimInboundEvent('qq-msg-1', 1);
  assert.equal(first.kind, 'new');
  const again = inbound.claimInboundEvent('qq-msg-1', 1);
  assert.equal(again.kind, 'busy');
  assert.equal((again as { id: number }).id, (first as { id: number }).id);
});

test('completed → replay 上次回复（不重复生成）；本地回复被删则允许重跑', () => {
  const claim = inbound.claimInboundEvent('qq-msg-2', 1);
  assert.equal(claim.kind, 'new');
  const userId = engine.insertMessage('user', 'QQ 用户消息');
  const assistantId = engine.saveAssistantMessage('（抬头）我在呢。');
  inbound.completeInboundEvent((claim as { id: number }).id, userId, assistantId);

  const replay = inbound.claimInboundEvent('qq-msg-2', 1);
  assert.equal(replay.kind, 'replay');
  assert.equal((replay as { assistantMessageId: number }).assistantMessageId, assistantId);
  assert.equal((replay as { finalText: string }).finalText, '（抬头）我在呢。');

  // 回复被用户删除 → 不能再回放空内容，应重置为 processing 重跑
  dbMod.dbRun('DELETE FROM messages WHERE id = ?', assistantId);
  const retry = inbound.claimInboundEvent('qq-msg-2', 1);
  assert.equal(retry.kind, 'new');
});

test('failed → 下一次同一事件允许重跑', () => {
  const claim = inbound.claimInboundEvent('qq-msg-3', 1);
  assert.equal(claim.kind, 'new');
  inbound.failInboundEvent((claim as { id: number }).id, 'model_temporarily_unavailable');
  const retry = inbound.claimInboundEvent('qq-msg-3', 1);
  assert.equal(retry.kind, 'new');
});

test('processing 超过 10 分钟视为中断 → 允许重跑（跨重启恢复）', () => {
  const claim = inbound.claimInboundEvent('qq-msg-4', 1);
  assert.equal(claim.kind, 'new');
  const id = (claim as { id: number }).id;
  const old = new Date(Date.now() - 11 * 60 * 1000).toISOString();
  dbMod.dbRun('UPDATE channel_inbound_events SET updated_at = ? WHERE id = ?', old, id);
  const retry = inbound.claimInboundEvent('qq-msg-4', 1);
  assert.equal(retry.kind, 'new');
});

test('不同渠道的同名 external id 互不影响（UNIQUE 按 channel 分区）', () => {
  const a = inbound.claimInboundEvent('same-id', 1, 'qq');
  const b = inbound.claimInboundEvent('same-id', 1, 'tg');
  assert.equal(a.kind, 'new');
  assert.equal(b.kind, 'new');
});
