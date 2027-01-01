// QQ 全链路回归：QQ 入站 → 复用原聊天引擎 → 落库同一份 messages → 网页上下文能接上
// 用本机假 OpenAI 服务代替真实模型，测试不依赖外网；临时库，绝不触碰 data/。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';

const DB = path.join(os.tmpdir(), `gf-test-qq-history-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB;
process.env.QQ_BRIDGE_TOKEN = 'bridge-token';
process.env.QQ_OWNER_OPENID = 'owner-openid';
process.env.QQ_COMPANION_ID = '1';
process.env.LLM_API_KEY = 'sk-test';
process.env.LLM_MODEL = 'fake-model';
process.env.EMBEDDING_MODEL = '';

const REPLY = '（凑近看你）上课累坏了吧，先靠着我歇会儿，晚饭想吃点什么？';

// ---- 假 OpenAI 服务：流式返回 SSE 增量，非流式返回 JSON（重答/兜底路径）----
const fakeServer = http.createServer((req, res) => {
  if (!req.url || !req.url.includes('/chat/completions')) {
    res.writeHead(404);
    res.end();
    return;
  }
  let raw = '';
  req.on('data', (c: Buffer) => {
    raw += c.toString('utf8');
  });
  req.on('end', () => {
    let stream = false;
    try {
      stream = Boolean((JSON.parse(raw) as { stream?: boolean }).stream);
    } catch {
      /* 忽略 */
    }
    if (stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache' });
      const pieces = ['（凑近看你）', '上课累坏了吧，', '先靠着我歇会儿，', '晚饭想吃点什么？'];
      let i = 0;
      const timer = setInterval(() => {
        if (i < pieces.length) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: pieces[i] } }] })}\n\n`);
          i++;
        } else {
          res.write('data: [DONE]\n\n');
          res.end();
          clearInterval(timer);
        }
      }, 2);
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: REPLY } }] }));
  });
});
await new Promise<void>((resolve) => fakeServer.listen(0, '127.0.0.1', () => resolve()));
const fakePort = (fakeServer.address() as AddressInfo).port;
process.env.LLM_BASE_URL = `http://127.0.0.1:${fakePort}/v1`;

const dbMod = await import('../src/lib/db.ts');
const engine = await import('../src/lib/engine.ts');
const { analysisQueueStatus } = await import('../src/lib/analysisQueue.ts');
const schedulerMod = await import('../src/lib/scheduler.ts');
const inboundRoute = await import('../src/app/api/internal/qq/inbound/route.ts');
dbMod.getDb();

// 把模型档案固定到假服务：确保 seedProfilesIfEmpty 不再追加真实外网的示例备用档案，
// 这样后台分析任务也永远不会发起真实网络请求（测试零外联）。
{
  const now = new Date().toISOString();
  dbMod.dbRun(
    `INSERT INTO model_profiles
       (user_id, label, base_url, api_key, chat_model, analysis_model,
        embedding_base_url, embedding_api_key, embedding_model, note, is_default, sort_order, created_at, updated_at)
     VALUES (1, 'fake', ?, 'sk-test', 'fake-model', 'fake-model', '', '', '', 'test', 1, 0, ?, ?)`,
    process.env.LLM_BASE_URL,
    now,
    now
  );
}

after(async () => {
  schedulerMod.stopScheduler();
  for (let i = 0; i < 100 && analysisQueueStatus().running; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  try {
    dbMod.getDb().close();
  } catch {
    /* 已关闭 */
  }
  fakeServer.closeAllConnections?.();
  fakeServer.close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

function inboundRequest(externalId: string, content: string): Request {
  return new Request('http://localhost/api/internal/qq/inbound', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer bridge-token' },
    body: JSON.stringify({ externalMessageId: externalId, content, userOpenId: 'owner-openid' }),
  });
}

const messageRows = () =>
  dbMod.dbAll<{ id: number; role: string; content: string; meta: string | null }>(
    'SELECT id, role, content, meta FROM messages ORDER BY id ASC'
  );

test('QQ 入站 → 原聊天引擎生成 → 写入同一份 messages（含渠道标记）', async () => {
  const res = await inboundRoute.POST(inboundRequest('qq-e2e-1', '今天上课好累啊，感觉什么都不想做'));
  assert.equal(res.status, 200);
  const data = (await res.json()) as { ok?: boolean; finalText?: string; userMessageId?: number; assistantMessageId?: number };
  assert.equal(data.ok, true);
  assert.ok(String(data.finalText || '').includes('上课累坏'), `回复应来自模型：${data.finalText}`);
  assert.ok(data.userMessageId && data.assistantMessageId);

  const rows = messageRows();
  assert.equal(rows.length, 2, `应恰好一轮问答：${JSON.stringify(rows)}`);
  assert.equal(rows[0]?.role, 'user');
  assert.equal(rows[1]?.role, 'assistant');
  for (const r of rows) {
    const meta = JSON.parse(String(r.meta || '{}')) as { channel?: string; externalMessageId?: string };
    assert.equal(meta.channel, 'qq', `消息应标记 QQ 来源：${r.role}`);
  }
  const userMeta = JSON.parse(String(rows[0]?.meta || '{}')) as { externalMessageId?: string };
  assert.equal(userMeta.externalMessageId, 'qq-e2e-1');
});

test('同一条 QQ 事件重放：不重复生成、不重复落库，直接回放上次回复', async () => {
  const before = messageRows();
  const res = await inboundRoute.POST(inboundRequest('qq-e2e-1', '今天上课好累啊，感觉什么都不想做'));
  assert.equal(res.status, 200);
  const data = (await res.json()) as { ok?: boolean; duplicate?: boolean; finalText?: string };
  assert.equal(data.ok, true);
  assert.equal(data.duplicate, true, '重复事件必须命中持久化去重');
  assert.ok(String(data.finalText || '').includes('上课累坏'));

  const afterRows = messageRows();
  assert.deepEqual(
    afterRows.map((r) => r.id),
    before.map((r) => r.id),
    '重放不得新增或删除消息'
  );
});

test('跨渠道上下文：网页继续聊时能看到 QQ 期间她说的话', async () => {
  const prepared = await engine.prepareTurn('接着刚才上课的话题，其实是因为昨晚没睡好', {
    sourceMeta: { channel: 'web' },
  });
  const promptText = JSON.stringify(prepared.messages);
  assert.ok(promptText.includes('上课累坏'), '网页端的上下文必须包含 QQ 那轮回复');
  assert.ok(promptText.includes('昨晚没睡好'), '本轮网页消息也要进上下文');

  // 网页消息 meta 标记为 web，与 QQ 消息共存同一张表
  const rows = messageRows();
  const lastUser = [...rows].reverse().find((r) => r.role === 'user');
  const meta = JSON.parse(String(lastUser?.meta || '{}')) as { channel?: string };
  assert.equal(meta.channel, 'web');
  assert.equal(rows.filter((r) => r.role === 'assistant').length, 1, '此时仍只有 QQ 那一轮回复');
});
