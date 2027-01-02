// QQ 主动消息 outbox 回归：幂等入队、领取租约、发送成功、退避重试、平台无权限降级、消息被删清理
// 隐私：使用独立的临时库（os.tmpdir），绝不触碰 data/ 下的真实数据
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const DB = path.join(os.tmpdir(), `gf-test-qq-outbox-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB;
process.env.QQ_BRIDGE_TOKEN = 'test-bridge-token';

const dbMod = await import('../src/lib/db.ts');
const engine = await import('../src/lib/engine.ts');
const outbox = await import('../src/lib/qq/outbox.ts');
dbMod.getDb();
// 租约测试不依赖运行时的本地时区。静默投递另行覆盖。
dbMod.tx(()=>{dbMod.setSetting('quiet_start','00:00');dbMod.setSetting('quiet_end','00:00');});

after(() => {
  try {
    dbMod.getDb().close();
  } catch {
    /* 已关闭 */
  }
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

const rowOf = (key: string): { id: number; status: string; attempts: number } | undefined =>
  dbMod.dbGet<{ id: number; status: string; attempts: number }>(
    'SELECT id, status, attempts FROM channel_outbox WHERE channel = ? AND delivery_key = ?',
    'qq',
    key
  );

test('入队幂等：同一 delivery_key 只产生一条任务；QQ_PUSH_ENABLED=0 时不再入队', () => {
  const msgId = engine.insertMessage('assistant', '主动消息一');
  assert.equal(outbox.enqueueQqDelivery('proactive:1', msgId), true);
  assert.equal(outbox.enqueueQqDelivery('proactive:1', msgId), false, '重复入队应被 UNIQUE 约束忽略');
  const count = dbMod.dbAll<{ c: number }>('SELECT COUNT(*) AS c FROM channel_outbox')[0]?.c;
  assert.equal(Number(count), 1);

  process.env.QQ_PUSH_ENABLED = '0';
  assert.equal(outbox.enqueueQqDelivery('proactive:2', msgId), false);
  process.env.QQ_PUSH_ENABLED = '1';
});

test('领取 → 租约内不会重复领取；ack sent 后不再出现', () => {
  const now = Date.now();
  const items = outbox.claimOutboxItems(1, 5, now);
  const item = items.find((i) => i.deliveryKey === 'proactive:1');
  assert.ok(item, `应领取到 proactive:1：${JSON.stringify(items)}`);
  assert.equal(item!.content, '主动消息一');
  assert.equal(rowOf('proactive:1')?.status, 'sending');

  assert.equal(outbox.claimOutboxItems(1, 5, now + 1000).length, 0, '租约期内不得重复领取');
  assert.equal(outbox.ackOutboxItem(item!.id, 'sent'), true);
  assert.equal(rowOf('proactive:1')?.status, 'sent');
  assert.equal(outbox.claimOutboxItems(1, 5, now + 10 * 60_000).length, 0, '已发送任务不得再次领取');
});

test('失败重试：ack retry → 退避期内不领取，到期后 attempts 递增再领', () => {
  const msgId = engine.insertMessage('assistant', '主动消息二');
  outbox.enqueueQqDelivery('event_end:9', msgId);

  const t0 = Date.now();
  const first = outbox.claimOutboxItems(1, 5, t0);
  const item = first.find((i) => i.deliveryKey === 'event_end:9');
  assert.ok(item);
  assert.equal(outbox.ackOutboxItem(item!.id, 'retry', 'network'), true);
  assert.equal(rowOf('event_end:9')?.status, 'retry');
  assert.equal(outbox.claimOutboxItems(1, 5, t0 + 30_000).length, 0, '退避期内不得领取');

  const second = outbox.claimOutboxItems(1, 5, t0 + 61_000);
  const again = second.find((i) => i.deliveryKey === 'event_end:9');
  assert.ok(again, '退避到期后应可再次领取');
  assert.equal(again!.attempts, 2);
});

test('平台无主动权限：ack blocked 停止重试，任务保留可排查', () => {
  const msgId = engine.insertMessage('assistant', '主动消息三');
  outbox.enqueueQqDelivery('reminder:5', msgId);
  const t0 = Date.now();
  const item = outbox.claimOutboxItems(1, 5, t0).find((i) => i.deliveryKey === 'reminder:5');
  assert.ok(item);
  assert.equal(outbox.ackOutboxItem(item!.id, 'blocked', 'no active push permission'), true);
  assert.equal(rowOf('reminder:5')?.status, 'blocked');
  const later = outbox.claimOutboxItems(1, 20, t0 + 24 * 3600_000);
  assert.ok(!later.some((i) => i.deliveryKey === 'reminder:5'), 'blocked 任务不得再次领取');
});

test('本地消息被删除：任务直接 failed，不会再发', () => {
  outbox.enqueueDelivery('qq', 'proactive:missing', 999999);
  const items = outbox.claimOutboxItems(1, 20, Date.now());
  assert.ok(!items.some((i) => i.deliveryKey === 'proactive:missing'));
  assert.equal(rowOf('proactive:missing')?.status, 'failed');
});

test('租约过期恢复：sending 超时后可被重新领取（进程崩溃不丢消息）', () => {
  const msgId = engine.insertMessage('assistant', '主动消息四');
  outbox.enqueueQqDelivery('proactive:recover', msgId);
  const t0 = Date.now();
  const first = outbox.claimOutboxItems(1, 5, t0).find((i) => i.deliveryKey === 'proactive:recover');
  assert.ok(first);
  // 模拟进程崩溃：租约过期
  dbMod.dbRun('UPDATE channel_outbox SET lease_until = ? WHERE id = ?', t0 - 1000, first!.id);
  const again = outbox.claimOutboxItems(1, 5, t0 + 1000).find((i) => i.deliveryKey === 'proactive:recover');
  assert.ok(again, '租约过期后应重新领取');
  assert.equal(again!.attempts, 2);
});

test('领取时再次检查免打扰，生活和主动投递不补发，保留用户明确设置的提醒',()=>{
  const id=dbMod.tx(()=>engine.insertMessage('assistant','定时测试'));
  dbMod.tx(()=>{
    outbox.enqueueQqDelivery('event_end:90',id);
    outbox.enqueueQqDelivery('reminder:90',id);
    dbMod.setSetting('dnd','true');
  });
  try{
    const batch=outbox.claimOutboxItems(1,20);
    assert.equal(rowOf('event_end:90')?.status,'blocked');
    assert.ok(batch.some(x=>x.deliveryKey==='reminder:90'));
  } finally {dbMod.tx(()=>dbMod.setSetting('dnd','off'));}
});
