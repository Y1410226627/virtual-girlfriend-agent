// QQ 桥接鉴权回归：Token 比较、OpenID 白名单、内部接口 401/403
// 隐私：使用独立的临时库（os.tmpdir），绝不触碰 data/ 下的真实数据
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const DB = path.join(os.tmpdir(), `gf-test-qq-auth-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB; // 必须在动态 import 被测模块之前设置
process.env.QQ_BRIDGE_TOKEN = 'test-bridge-token';
process.env.QQ_OWNER_OPENID = 'owner-openid';
process.env.QQ_COMPANION_ID = '1';

const dbMod = await import('../src/lib/db.ts');
const auth = await import('../src/lib/qq/auth.ts');
const schedulerMod = await import('../src/lib/scheduler.ts');
const claimRoute = await import('../src/app/api/internal/qq/outbox/claim/route.ts');
const ackRoute = await import('../src/app/api/internal/qq/outbox/ack/route.ts');
const inboundRoute = await import('../src/app/api/internal/qq/inbound/route.ts');
dbMod.getDb();

after(() => {
  schedulerMod.stopScheduler();
  try {
    dbMod.getDb().close();
  } catch {
    /* 已关闭 */
  }
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

const post = (url: string, token?: string, body?: unknown): Request =>
  new Request(`http://localhost${url}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });

test('isBridgeAuthorized：正确 Token 通过；缺失/错误/空配置一律拒绝', () => {
  assert.equal(auth.isBridgeAuthorized(post('/api/internal/qq/inbound', 'test-bridge-token')), true);
  assert.equal(auth.isBridgeAuthorized(post('/api/internal/qq/inbound', 'wrong-token')), false);
  assert.equal(auth.isBridgeAuthorized(post('/api/internal/qq/inbound')), false);
  assert.equal(auth.isBridgeAuthorized(new Request('http://localhost/x', { headers: { authorization: 'Basic abc' } })), false);

  const saved = process.env.QQ_BRIDGE_TOKEN;
  delete process.env.QQ_BRIDGE_TOKEN;
  assert.equal(auth.isBridgeAuthorized(post('/api/internal/qq/inbound', 'test-bridge-token')), false, '未配置 Token 时桥接必须关闭');
  process.env.QQ_BRIDGE_TOKEN = saved;
});

test('配置解析：QQ_COMPANION_ID 非法回退 1；push 开关可关闭', () => {
  process.env.QQ_COMPANION_ID = 'abc';
  assert.equal(auth.qqCompanionId(), 1);
  process.env.QQ_COMPANION_ID = '7';
  assert.equal(auth.qqCompanionId(), 7);
  process.env.QQ_COMPANION_ID = '1';

  assert.equal(auth.qqPushEnabled(), true);
  process.env.QQ_PUSH_ENABLED = '0';
  assert.equal(auth.qqPushEnabled(), false);
  process.env.QQ_PUSH_ENABLED = '1';
});

test('内部接口：无 Token 一律 401，错误 Token 也是 401', async () => {
  const noToken = await claimRoute.POST(post('/api/internal/qq/outbox/claim'));
  assert.equal(noToken.status, 401);
  const badToken = await claimRoute.POST(post('/api/internal/qq/outbox/claim', 'bad'));
  assert.equal(badToken.status, 401);
  const ackNoToken = await ackRoute.POST(post('/api/internal/qq/outbox/ack', undefined, { id: 1, status: 'sent' }));
  assert.equal(ackNoToken.status, 401);
});

test('入站接口：未授权 401；OpenID 不在白名单 403', async () => {
  const unauthorized = await inboundRoute.POST(
    post('/api/internal/qq/inbound', 'bad', { externalMessageId: 'm1', content: 'hi', userOpenId: 'owner-openid' })
  );
  assert.equal(unauthorized.status, 401);

  const forbidden = await inboundRoute.POST(
    post('/api/internal/qq/inbound', 'test-bridge-token', {
      externalMessageId: 'm2',
      content: 'hi',
      userOpenId: 'someone-else',
    })
  );
  assert.equal(forbidden.status, 403);
  const payload = (await forbidden.json()) as { error?: string };
  assert.equal(payload.error, 'user_not_allowed');
});

test('入站接口：缺 externalMessageId / 空内容 → 400', async () => {
  const missing = await inboundRoute.POST(
    post('/api/internal/qq/inbound', 'test-bridge-token', { content: 'hi', userOpenId: 'owner-openid' })
  );
  assert.equal(missing.status, 400);
  const empty = await inboundRoute.POST(
    post('/api/internal/qq/inbound', 'test-bridge-token', {
      externalMessageId: 'm3',
      content: '   ',
      userOpenId: 'owner-openid',
    })
  );
  assert.equal(empty.status, 400);
});
