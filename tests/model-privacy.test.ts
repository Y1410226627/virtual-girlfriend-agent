import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const file = path.join(os.tmpdir(), randomUUID() + '.db');
process.env.DB_PATH = file;
delete process.env.LLM_BASE_URL;
delete process.env.LLM_API_KEY;
const db = await import('../src/lib/db.ts');
const profiles = await import('../src/lib/profiles.ts');
const core = await import('../src/lib/llm-core.ts');
const { testTarget, chatStream } = await import('../src/lib/llm.ts');
const route = await import('../src/app/api/settings/route.ts');
const secret = randomUUID();
const draft = { action: 'save_profile', label: '测试', base_url: 'https://chat.example/v1', api_key: secret, chat_model: 'chat' };
const request = (body: unknown, method = 'POST') =>
  new Request('http://localhost/api/settings', { method, body: JSON.stringify(body) });
const post = (body: unknown) => route.POST(request(body));
const put = (settings: unknown) => route.PUT(request({ settings }, 'PUT'));
const nativeFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = nativeFetch;
  db.wipeAllData(false);
});
after(() => {
  globalThis.fetch = nativeFetch;
  db.getDb().close();
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
});

test('首次不指定服务，首次保存直接启用，分别授权备用，改地址撤销授权', async () => {
  profiles.seedProfilesIfEmpty();
  assert.equal(core.modelConfigured(), false);
  assert.deepEqual(core.routePreview(), { chat: [], analysis: [] });
  assert.equal(profiles.listProfiles().length, 0);
  const first = await (await post(draft)).json();
  assert.equal(profiles.activeProfile()?.id, first.id);
  assert.ok(!JSON.stringify(first).includes(secret));
  const other = { ...draft, base_url: 'https://second.example/v1', api_key: '' };
  const { id } = await (await post(other)).json();
  assert.equal(core.targetsFor('chat').length, 1);
  assert.ok((await post({ action: 'set_fallback', id, allow: true })).ok);
  assert.equal(core.targetsFor('analysis').length, 2);
  assert.equal(core.routePreview().chat.length, 2);
  assert.ok((await post({ ...other, id, action: 'update_profile', base_url: 'https://third.example/v1' })).ok);
  assert.equal(core.targetsFor('chat').length, 1);
  profiles.deleteProfile(first.id);
  assert.equal(core.modelConfigured(), false);
});

test('档案掩码、地址降级和非法地址不改变已保存的服务与凭据', async () => {
  const { id, profiles: saved } = await (await post(draft)).json();
  for (const base_url of ['http://chat.example/v1', 'https://other.example', 'https://chat.example/v1?key=x',
    'https://me@chat.example', 'https://chat.example/v1/chat/completions']) {
    const response = await post({ ...draft, id, base_url, api_key: saved[0].api_key, action: 'update_profile' });
    assert.equal(response.status, 400, base_url);
  }
  assert.equal(profiles.getProfile(id)?.base_url, draft.base_url);
  assert.equal(profiles.getProfile(id)?.api_key, secret);
  assert.equal((await put({ llm_base_url: 'https://', llm_api_key: randomUUID() })).status, 400);
  assert.equal(db.llmConfig().apiKey, secret);
});

test('向量仅同源复用聊天凭据，语音与生图换地址需要重填凭据', async () => {
  await post(draft);
  assert.equal(db.llmConfig().embeddingApiKey, secret);
  await put({ embedding_base_url: 'https://vectors.example/v1' });
  assert.equal(db.llmConfig().embeddingApiKey, '');
  for (const name of ['tts', 'asr', 'img', 'embedding']) {
    const base = name + '_base_url';
    const key = name + '_api_key';
    assert.ok((await put({ [base]: draft.base_url, [key]: secret })).ok);
    assert.equal((await put({ [base]: 'https://other.example', [key]: db.maskSecret(secret) })).status, 400);
    assert.equal(db.getSetting(base), draft.base_url);
  }
});

test('连接测试不重复请求鉴权失败、限流、无效正文，不回显上游错误', async () => {
  for (const status of [401, 429, 500, 200]) {
    let calls = 0;
    globalThis.fetch = async (_url, init) => {
      calls++;
      assert.equal(init?.redirect, 'error');
      return new Response(JSON.stringify({ error: secret }), { status });
    };
    const result = await testTarget({ baseUrl: draft.base_url, apiKey: secret, model: 'chat' });
    assert.equal(result.ok, false);
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.equal(calls, 1);
  }
});

test('只在参数不兼容时移除扩展重试，免密服务不附空认证头', async () => {
  let calls = 0;
  globalThis.fetch = async (_url, init) => {
    calls++;
    assert.ok(!new Headers(init?.headers).has('authorization'));
    if (calls === 1) return new Response('unknown field chat_template_kwargs', { status: 400 });
    assert.ok(!String(init?.body).includes('chat_template_kwargs'));
    return Response.json({ choices: [{ message: { content: '你好' } }] });
  };
  assert.ok((await testTarget({ baseUrl: draft.base_url, apiKey: '', model: 'chat' })).ok);
  assert.equal(calls, 2);
});

test('流式解析保留末尾无换行数据，拒绝把错误事件当作成功', async () => {
  await post(draft);
  globalThis.fetch = async () => new Response('data: {"choices":[{"delta":{"content":"你好"}}]}');
  assert.equal(await chatStream([], () => {}), '你好');
  globalThis.fetch = async () => new Response('data: {"error":"upstream"}\n\n');
  await assert.rejects(chatStream([], () => {}), /返回错误/);
});
