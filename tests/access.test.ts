import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedBrowserRequest, createGate, SESSION_SECONDS } from '../src/lib/access.ts';

test('口令失败限速，解锁后生成独立会话，过期或重启后失效', () => {
  const gate = createGate('test access');
  for (let i = 0; i < 8; i++) assert.equal(gate.login('wrong', 0).retry, 0);
  assert.equal(gate.login('test access', 5000).retry, 55);
  const token = gate.login('test access', 60000).token;
  assert.ok(token);
  assert.notEqual(gate.login('test access', 60000).token, token);
  assert.equal(gate.accepts(token, 61000), true);
  assert.equal(gate.accepts(token, 60000 + SESSION_SECONDS * 1000), false);
  assert.equal(createGate('test access').accepts(token, 61000), false);
});

test('同源写入与本机脚本可用，跨站、无效来源和端口变化拒绝', () => {
  const check = (origin: string) => allowedBrowserRequest('POST', new Headers({ origin, host: 'app.example:3000' }), 'http:');
  assert.ok(check('http://app.example:3000'));
  assert.ok(!check('null'));
  assert.ok(!check('https://app.example:3000'));
  assert.ok(!check('http://app.example'));
  assert.ok(allowedBrowserRequest('PUT', new Headers(), 'http:'));
  assert.ok(!allowedBrowserRequest('DELETE', new Headers({ 'sec-fetch-site': 'cross-site' }), 'http:'));
});
