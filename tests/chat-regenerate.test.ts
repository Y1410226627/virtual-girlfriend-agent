// 重新生成（regenerate）失败路径回归（D3：旧回复/旧账本的撤销必须推迟到"新回复成功落库之后"）
// 隐私：使用独立的临时库（os.tmpdir），绝不触碰 data/ 下的真实数据。
// 模型链指向本机必然拒绝连接的端口：请求立即失败，不依赖外网、不等待超时。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const DB = path.join(os.tmpdir(), `gf-test-chat-regen-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB; // 必须在动态 import 被测模块之前设置
process.env.LLM_BASE_URL = 'http://127.0.0.1:1/v1';
process.env.LLM_API_KEY = 'sk-test';
process.env.LLM_MODEL = 'test-model';

const dbMod = await import('../src/lib/db.ts');
const engineMod = await import('../src/lib/engine.ts');
const chatRoute = await import('../src/app/api/chat/route.ts');
dbMod.getDb(); // 触发建库与迁移（种子：companion 1 = 主女友）

after(() => {
  try {
    dbMod.getDb().close();
  } catch {
    /* 已关闭 */
  }
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

test('模型失败时重新生成：旧回复必须原样保留，消息集合不变', async () => {
  engineMod.insertMessage('user', '我今天有点累');
  const oldAssistantId = engineMod.saveAssistantMessage('（靠过来）那先歇一会儿，我在。');

  const before = dbMod.dbAll<{ id: number }>(
    'SELECT id FROM messages WHERE companion_id = 1 ORDER BY id'
  );
  assert.equal(before.length, 2, '前置：一对消息');

  const req = new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ regenerate: true }),
  });
  const res = await chatRoute.POST(req);
  assert.equal(res.status, 200);
  const sse = await res.text(); // 消费完整个 SSE，确保流内的失败清理已执行
  assert.ok(sse.includes('"type":"error"'), `模型不可用应回报 error 事件：${sse.slice(0, 240)}`);

  const oldRow = dbMod.dbGet<{ id: number }>(
    'SELECT id FROM messages WHERE companion_id = 1 AND id = ?',
    oldAssistantId
  );
  assert.ok(oldRow, '生成失败时旧回复必须还在（不能先删后生成）');

  const afterRows = dbMod.dbAll<{ id: number }>('SELECT id FROM messages WHERE companion_id = 1 ORDER BY id');
  assert.deepEqual(
    afterRows.map((r) => r.id),
    before.map((r) => r.id),
    '失败时不得新增或删除任何消息'
  );
});
