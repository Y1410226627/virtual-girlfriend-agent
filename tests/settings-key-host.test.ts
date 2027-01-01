// P0-13 URL 与凭据分离：保存的 Key 只发给"它被保存时所属的 host"
// 隐私：使用独立的临时库（os.tmpdir），绝不触碰 data/ 下的真实数据
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const DB = path.join(os.tmpdir(), `gf-test-settings-key-host-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB; // 必须在动态 import 被测模块之前设置
process.env.LLM_API_KEY = 'sk-env-xyz'; // env 兜底 Key

const dbMod = await import('../src/lib/db.ts');
process.env.LLM_BASE_URL = 'https://initial.example/v1';
dbMod.setSetting('llm_base_url', process.env.LLM_BASE_URL);
const profilesMod = await import('../src/lib/profiles.ts');
const llmCore = await import('../src/lib/llm-core.ts');
const routeMod = await import('../src/app/api/settings/route.ts');

after(() => {
  try {
    dbMod.getDb().close();
  } catch {
    /* 已关闭 */
  }
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

function jsonReq(method: string, body: unknown): Request {
  return new Request('http://test.local/api/settings', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('环境凭据仅用于同源，协议、端口或服务改变时不携带', () => {
  for (const url of ['http://initial.example/v1', 'https://initial.example:8443', 'https://other.example']) {
    dbMod.setSetting('llm_base_url', url);
    assert.equal(dbMod.llmConfig().apiKey, '');
  }
  dbMod.setSetting('llm_base_url', 'https://initial.example/v1');
  assert.equal(dbMod.llmConfig().apiKey, process.env.LLM_API_KEY);
});

test('组装：URL 改了、Key 没重输 → 不把旧 Key 发往新 host', async () => {
  profilesMod.seedProfilesIfEmpty();
  const act = profilesMod.activeProfile();
  assert.ok(act);
  // 激活档案：host a.com + Key sk-aaa（一起保存 → 记录归属 host a.com）
  profilesMod.upsertProfile({ id: act.id, label: 'T', base_url: 'http://a.com/v1', chat_model: 'm1', api_key: 'sk-aaa' });
  assert.equal(profilesMod.keyHostFor('llm'), 'a.com', '保存档案时应记录 Key 归属 host');

  let t = llmCore.targetsFor('chat')[0];
  assert.ok(t);
  assert.equal(t.baseUrl, 'http://a.com/v1');
  assert.equal(t.apiKey, 'sk-aaa', 'host 匹配时发送保存的 Key');

  // ADR-0008：拒绝整个改动，防止档案重新激活时把旧密钥绑定到新地址。
  const rejected = await routeMod.PUT(jsonReq('PUT', { settings: { llm_base_url: 'http://b.com/v1', llm_model: 'new' } }));
  assert.equal(rejected.status, 400);
  t = llmCore.targetsFor('chat')[0];
  assert.equal(t?.baseUrl, 'http://a.com/v1');
  assert.equal(t?.model, 'm1');
  assert.equal(t?.apiKey, 'sk-aaa');
});

test('组装：同一次请求提交 URL + Key → 视为用户意图，更新绑定', async () => {
  await routeMod.PUT(
    jsonReq('PUT', { settings: { llm_base_url: 'http://b.com/v1', llm_api_key: 'sk-new-9999' } })
  );
  assert.equal(profilesMod.keyHostFor('llm'), 'b.com', '同时提交 URL 与 Key → 更新绑定 host');
  const t = llmCore.targetsFor('chat')[0];
  assert.ok(t);
  assert.equal(t.baseUrl, 'http://b.com/v1');
  assert.equal(t.apiKey, 'sk-new-9999', '绑定更新后应发送新 Key');
});