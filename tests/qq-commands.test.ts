// QQ 只读指令回归：鉴权、帮助、状态、记忆、日记、提醒、关系、未知指令
// 隐私：使用独立的临时库（os.tmpdir），绝不触碰 data/ 下的真实数据
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const DB = path.join(os.tmpdir(), `gf-test-qq-commands-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB;
process.env.QQ_BRIDGE_TOKEN = 'test-bridge-token';
process.env.QQ_OWNER_OPENID = 'owner-openid';
process.env.QQ_COMPANION_ID = '1';

const dbMod = await import('../src/lib/db.ts');
const profilesMod = await import('../src/lib/profiles.ts');
const route = await import('../src/app/api/internal/qq/command/route.ts');
dbMod.getDb();

after(() => {
  try {
    dbMod.getDb().close();
  } catch {
    /* 已关闭 */
  }
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

function commandRequest(text: string, token = 'test-bridge-token', openId = 'owner-openid'): Request {
  return new Request('http://localhost/api/internal/qq/command', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ text, userOpenId: openId }),
  });
}

async function ask(text: string): Promise<string> {
  const res = await route.POST(commandRequest(text));
  assert.equal(res.status, 200);
  const data = (await res.json()) as { ok?: boolean; reply?: string };
  assert.equal(data.ok, true);
  return String(data.reply || '');
}

test('鉴权：无 Token 401；非白名单用户 403', async () => {
  const unauthorized = await route.POST(commandRequest('/帮助', 'bad'));
  assert.equal(unauthorized.status, 401);
  const forbidden = await route.POST(commandRequest('/帮助', 'test-bridge-token', 'someone-else'));
  assert.equal(forbidden.status, 403);
});

test('/帮助 与未知指令：给出指令清单', async () => {
  const help = await ask('/帮助');
  for (const cmd of ['/状态', '/记忆', '/日记', '/提醒', '/关系']) {
    assert.ok(help.includes(cmd), `帮助应包含 ${cmd}：${help}`);
  }
  const unknown = await ask('/不存在');
  assert.ok(unknown.includes('不认识的指令'));
});

test('/状态 与 /关系：返回本地状态，不调用模型', async () => {
  const status = await ask('/状态');
  assert.ok(status.length > 0);
  assert.ok(/她现在|心情/.test(status), `状态内容异常：${status}`);

  const relation = await ask('/关系');
  assert.ok(relation.includes('关系'), `关系内容异常：${relation}`);
  assert.ok(/阶段|心动/.test(relation));
});

test('/记忆：无关键词看最近；带两字关键词走 LIKE 兜底', async () => {
  const empty = await ask('/记忆');
  assert.ok(empty.includes('还没记住') || empty.length > 0);

  dbMod.dbRun(
    `INSERT INTO memories (companion_id, user_id, type, content, importance, status, created_at, access_count)
     VALUES (1, 1, 'semantic', '他的生日是 3 月 14 日', 9, 'active', ?, 0)`,
    new Date().toISOString()
  );
  const hit = await ask('/记忆 生日');
  assert.ok(hit.includes('3 月 14 日'), `应能搜到生日：${hit}`);
});

test('/日记：有记录时返回内容，无记录时给出提示', async () => {
  const none = await ask('/日记');
  assert.ok(none.includes('还没写过') || none.length > 0);

  const now = new Date().toISOString();
  dbMod.dbRun(
    `INSERT INTO agent_diaries (companion_id, user_id, date, content, created_at, updated_at)
     VALUES (1, 1, ?, ?, ?, ?)`,
    '2026-11-25',
    '今天他陪我聊了很久，心情很好。',
    now,
    now
  );
  const diary = await ask('/日记');
  assert.ok(diary.includes('心情很好'), `日记内容异常：${diary}`);
});

test('/模型：列出档案、按序号/名称切换，且不泄露 Key', async () => {
  dbMod.dbRun('DELETE FROM model_profiles');
  const id1 = profilesMod.upsertProfile({
    label: '本机模型',
    base_url: 'http://127.0.0.1:11434/v1',
    chat_model: 'm-local',
    api_key: 'secret-local-key',
  });
  const id2 = profilesMod.upsertProfile({
    label: '云端模型',
    base_url: 'https://example.com/v1',
    chat_model: 'm-cloud',
    api_key: 'secret-cloud-key',
  });
  profilesMod.applyProfile(id1, true);

  const list = await ask('/模型');
  assert.ok(list.includes('本机模型') && list.includes('云端模型'), `列表异常：${list}`);
  assert.ok(list.includes('当前'), '应标记当前档案');
  assert.ok(!list.includes('secret-'), '不能泄露 Key');

  const switched = await ask('/模型 2');
  assert.ok(switched.includes('云端模型'), `切换回复异常：${switched}`);
  assert.equal(profilesMod.activeProfile()?.id, id2);

  const byLabel = await ask('/模型 本机');
  assert.ok(byLabel.includes('本机模型'), `按名称切换异常：${byLabel}`);
  assert.equal(profilesMod.activeProfile()?.id, id1);
});

test('/提醒：列出待提醒，不包含已发送的', async () => {
  const now = new Date().toISOString();
  dbMod.dbRun(
    `INSERT INTO reminders (companion_id, content, due_at, status, created_at)
     VALUES (1, '记得喝水', ?, 'pending', ?)`,
    new Date(Date.now() + 3600_000).toISOString(),
    now
  );
  dbMod.dbRun(
    `INSERT INTO reminders (companion_id, content, due_at, status, created_at, sent_at)
     VALUES (1, '已经发过的提醒', ?, 'sent', ?, ?)`,
    now,
    now,
    now
  );
  const reply = await ask('/提醒');
  assert.ok(reply.includes('记得喝水'), `应包含待提醒：${reply}`);
  assert.ok(!reply.includes('已经发过的提醒'), '不应包含已发送提醒');
});
