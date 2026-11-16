// 依恋层回归：正反信号按累计净偏移抵消（D1 —— INSERT 列数与占位符必须匹配，否则整轮分析自锁）
// 隐私：使用独立的临时库（os.tmpdir），绝不触碰 data/ 下的真实数据
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const DB = path.join(os.tmpdir(), `gf-test-attachment-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB; // 必须在动态 import 被测模块之前设置

const dbMod = await import('../src/lib/db.ts');
const att = await import('../src/lib/attachment.ts');
dbMod.getDb(); // 触发建库与迁移（含 attachment_signals / attachment_state 种子）

after(() => {
  try {
    dbMod.getDb().close();
  } catch {
    /* 已关闭 */
  }
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

dbMod.setSetting('custom_mode', '0'); // 关闭自定义模式，允许依恋层自动运行

/** 插入一条未消费的依恋信号（与 addAttachmentSignals 落库形状一致） */
function insertSignal(axis: 'anxiety' | 'avoidance', direction: '+' | '-', delta: number): number {
  const r = dbMod.dbRun(
    `INSERT INTO attachment_signals (companion_id, user_id, axis, direction, delta, reasoning, user_cues, message_id, created_at)
     VALUES (1, 1, ?, ?, ?, NULL, NULL, NULL, ?)`,
    axis,
    direction,
    delta,
    new Date().toISOString()
  );
  return Number(r.lastInsertRowid);
}

test('等幅抵消（净差 0）：不抛错、旧信号全部 applied=1、不产生新信号', () => {
  const p = insertSignal('anxiety', '+', 1.5);
  const n = insertSignal('anxiety', '-', 1.5);

  assert.doesNotThrow(() => att.runAttachmentLayer());

  const rows = dbMod.dbAll<{ id: number; applied: number }>(
    "SELECT id, applied FROM attachment_signals WHERE axis = 'anxiety'"
  );
  for (const r of rows) assert.equal(Number(r.applied), 1, `信号 ${r.id} 应被消费`);
  assert.equal(rows.length, 2, '净差为 0 时不应产生净差信号');
  assert.ok(rows.some((r) => Number(r.id) === p) && rows.some((r) => Number(r.id) === n));
});

test('不等幅抵消（净差 +1）：旧信号 applied=1，净差作为一条新信号保留待累积', () => {
  const p = insertSignal('avoidance', '+', 1.5);
  const n = insertSignal('avoidance', '-', 0.5);

  assert.doesNotThrow(() => att.runAttachmentLayer());

  const olds = dbMod.dbAll<{ id: number; applied: number }>(
    'SELECT id, applied FROM attachment_signals WHERE id IN (?, ?)',
    p,
    n
  );
  assert.equal(olds.length, 2);
  for (const r of olds) assert.equal(Number(r.applied), 1, `旧信号 ${r.id} 应被消费`);

  const net = dbMod.dbAll<{ direction: string; delta: number; applied: number }>(
    "SELECT direction, delta, applied FROM attachment_signals WHERE axis = 'avoidance' AND applied = 0"
  );
  assert.equal(net.length, 1, '净差方向应保留恰好一条新信号');
  assert.equal(net[0]?.direction, '+');
  assert.equal(Number(net[0]?.delta), 1);
});
