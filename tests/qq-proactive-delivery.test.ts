// 主动消息投递接入：提醒发送成功后必须产生 QQ outbox 任务；关闭推送开关后不再入队
// 隐私：使用独立的临时库（os.tmpdir），绝不触碰 data/ 下的真实数据
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const DB = path.join(os.tmpdir(), `gf-test-qq-proactive-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB;
process.env.QQ_BRIDGE_TOKEN = 'test-bridge-token';

const dbMod = await import('../src/lib/db.ts');
const rem = await import('../src/lib/reminders.ts');
dbMod.getDb();

after(() => {
  try {
    dbMod.getDb().close();
  } catch {
    /* 已关闭 */
  }
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

const NOW = new Date(2026, 10, 25, 10, 0, 0);
const fakeChat = async (): Promise<string> => '（轻轻拽了拽你）到点啦，记得喝水。';

test('提醒发送成功 → 同一事务里产生 QQ 投递任务（reminder:<id>）', async () => {
  const id = rem.createReminderFromMessage(501, '5分钟后提醒我喝水', NOW);
  assert.ok(id);
  dbMod.dbRun('UPDATE reminders SET due_at = ? WHERE id = ?', new Date(NOW.getTime() - 60_000).toISOString(), id);

  const sent = await rem.tickReminders(fakeChat);
  assert.equal(sent, 1);

  const reminder = dbMod.dbGet<{ status: string; message_id: number }>(
    'SELECT status, message_id FROM reminders WHERE id = ?',
    id
  )!;
  assert.equal(reminder.status, 'sent');

  const outbox = dbMod.dbGet<{ status: string; message_id: number }>(
    'SELECT status, message_id FROM channel_outbox WHERE channel = ? AND delivery_key = ?',
    'qq',
    `reminder:${id}`
  );
  assert.ok(outbox, '提醒发送后必须产生 QQ 投递任务');
  assert.equal(outbox!.status, 'pending');
  assert.equal(Number(outbox!.message_id), Number(reminder.message_id));
});

test('QQ_PUSH_ENABLED=0：后续提醒不再入队，但本地提醒仍正常发送', async () => {
  process.env.QQ_PUSH_ENABLED = '0';
  const before = Number(dbMod.dbAll<{ c: number }>('SELECT COUNT(*) AS c FROM channel_outbox')[0]?.c);

  const id = rem.createReminderFromMessage(502, '10分钟后提醒我关火', NOW);
  assert.ok(id);
  dbMod.dbRun('UPDATE reminders SET due_at = ? WHERE id = ?', new Date(NOW.getTime() - 60_000).toISOString(), id);
  const sent = await rem.tickReminders(fakeChat);
  assert.equal(sent, 1, '关闭 QQ 推送不影响本地提醒');

  const afterCount = Number(dbMod.dbAll<{ c: number }>('SELECT COUNT(*) AS c FROM channel_outbox')[0]?.c);
  assert.equal(afterCount, before, '关闭推送后不得新增投递任务');
  process.env.QQ_PUSH_ENABLED = '1';
});
