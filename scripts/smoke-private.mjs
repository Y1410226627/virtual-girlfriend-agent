// 仅在临时目录启动刚构建的应用。随机端口、空数据库、本机模拟模型，绝不连接正在使用的实例。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(import.meta.dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gf-production-'));
const pin = randomUUID();
const key = randomUUID();
const host = '127.0.0.1';
async function listen(server) {
  server.listen(0, host);
  await once(server, 'listening');
  return server.address().port;
}

const calls = [];
const model = createServer(async (req, res) => {
  if (req.headers.authorization !== 'Bearer ' + key || req.url !== '/v1/chat/completions') {
    res.writeHead(403).end();
    return;
  }
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  calls.push(body);
  const content = '（轻轻挥手）今天也见到你啦，想聊点什么？';
  if (body.stream) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\ndata: [DONE]\n\n');
  } else {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: body.response_format ? '{}' : content } }] }));
  }
});
let child;
try {
  for (const name of ['package.json', 'next.config.mjs', 'public', '.next']) {
    fs.cpSync(path.join(root, name), path.join(tmp, name), {
      recursive: true,
      filter: file => !['cache', 'trace', 'diagnostics'].includes(path.basename(file)),
    });
  }
  const modelPort = await listen(model);
  const probe = createServer();
  const port = await listen(probe);
  probe.close();
  await once(probe, 'close');
  const base = 'http://' + host + ':' + port;
  const env = { ...process.env, NODE_PATH: path.join(root, 'node_modules'), ACCESS_PIN: pin, DB_PATH: path.join(tmp, 'test.db'),
    UPLOADS_DIR: path.join(tmp, 'uploads'), NEXT_TELEMETRY_DISABLED: '1', NODE_ENV: 'production' };
  for (const name of Object.keys(env)) if (/^(LLM_|EMBEDDING_|QQ_)/i.test(name)) delete env[name];
  child = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'start', '-p', String(port), '-H', host],
    { cwd: tmp, env, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true });
  const request = (url, init = {}) => fetch(base + url, { redirect: 'manual', signal: AbortSignal.timeout(12000), ...init });
  let ready;
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    ready = await request('/').catch(() => null);
    if (ready) break;
    await delay(200);
  }
  assert.equal(ready?.status, 401, '生产服务应要求口令');
  assert.equal(ready.headers.get('referrer-policy'), 'same-origin', '登录表单需保留同源 Origin');
  assert.match(await ready.text(), /输入访问口令/);
  assert.equal((await request('/api/state')).status, 401);
  assert.equal((await request('/api/uploads/probe.png')).status, 401);
  const login = value => request('/access', { method: 'POST', headers: { Origin: base }, body: new URLSearchParams({ pin: value }) });
  assert.equal((await login('wrong')).status, 401);
  const auth = await login(pin);
  assert.equal(auth.status, 200, '口令表单提交');
  assert.match(await auth.text(), /content="0;url=\/"/);
  const session = auth.headers.get('set-cookie');
  assert.ok(session?.includes('HttpOnly') && !session.includes(pin));
  const cookie = session.split(';')[0];
  const post = (url, data, origin = base) => request(url, {
    method: 'POST', headers: { cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  assert.equal((await post('/api/settings', {}, 'https://other.example')).status, 403);
  console.log('✔ 生产门禁、图片访问和跨站写入检查通过');

  const get = url => request(url, { headers: { cookie } });
  for (const url of ['/settings', '/api/settings', '/api/state', '/api/life', '/api/story', '/api/memories?limit=1', '/api/messages?limit=1', '/api/relationship']) {
    const response = await get(url);
    assert.equal(response.status, 200, url);
    if (url === '/api/state') assert.equal((await response.json()).modelConfigured, false);
    else if (url === '/api/settings') assert.equal((await response.json()).profiles.length, 0);
    else await response.text();
  }
  const draft = { label: '本机模拟服务', base_url: 'http://' + host + ':' + modelPort + '/v1', api_key: key, chat_model: 'local-test' };
  const settings = body => post('/api/settings', body).then(r => r.json());
  assert.ok((await settings({ ...draft, action: 'test_profile' })).ok, '测试未保存的配置');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].messages.length, 1);
  assert.equal((await (await get('/api/settings')).json()).profiles.length, 0);
  const result = await settings({ ...draft, action: 'save_profile' });
  assert.ok(result.ok && result.profiles[0].is_default);
  assert.ok(!JSON.stringify(result).includes(key));
  assert.ok((await (await post('/api/ping', {})).json()).llm.ok);
  console.log('✔ 空库首次进入、档案试连、启用与自检通过');

  const chat = await post('/api/chat', { content: '20分钟后提醒我去散步' });
  const stream = await chat.text();
  assert.ok(stream.includes('"type":"done"') && !stream.includes('"type":"error"'), '聊天应完整结束');
  const events = stream.split('\n').filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)));
  const done = events.find(e => e.type === 'done');
  assert.ok(done?.analysisJobId > 0);
  assert.ok(events.find(e => e.type === 'final')?.notes.some(n => n.includes('已设提醒')));
  const progress = await (await get('/api/analyze?jobId=' + done.analysisJobId)).json();
  assert.ok(['pending', 'running', 'done'].includes(progress.jobStatus));
  const repeat = await (await post('/api/analyze', {
    userMessageId: done.userMessageId, assistantMessageId: done.assistantMessageId,
  })).json();
  assert.equal(repeat.jobId, done.analysisJobId);
  const found = await (await post('/api/search', {scope:'messages', query:'散步'})).json();
  assert.ok(found.items.some(item => item.id === done.userMessageId));
  const reminders = await (await get('/api/reminders')).json();
  assert.equal(reminders.reminders.length, 1);
  assert.match(reminders.reminders[0].content, /散步/);
  console.log('✔ 按任务查询分析进度、重复请求去重、搜索与提醒登记通过');
  const exported = await settings({ action: 'export' });
  assert.ok(exported.ok && exported.data.messages.length === 2);
  assert.ok(!JSON.stringify(exported).includes(key));
  console.log('✔ 流式对话、消息落库、导出与密钥遮盖通过');
} finally {
  if (child && child.exitCode === null && !child.signalCode) {
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  }
  model.closeAllConnections();
  model.close();
  if (path.dirname(tmp) === path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('gf-production-')) {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 4 });
  }
}
