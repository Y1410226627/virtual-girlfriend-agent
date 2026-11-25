// 记忆关键词检索（FTS5 trigram）回归：
//   - 关键词能召回向量缺失的老记忆（人名/编号等向量弱项）
//   - 伴侣隔离 / 增删改触发器同步 / 短词安全降级
// 隐私：使用独立的临时库（os.tmpdir），绝不触碰 data/ 下的真实数据
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const DB = path.join(os.tmpdir(), `gf-test-memory-fts-${process.pid}-${Date.now()}.db`);
process.env.DB_PATH = DB;
// 强制本地哈希向量，测试零外联
process.env.EMBEDDING_MODEL = '';
process.env.LLM_BASE_URL = 'http://127.0.0.1:1/v1';
process.env.LLM_API_KEY = 'sk-test';

const dbMod = await import('../src/lib/db.ts');
const memoryMod = await import('../src/lib/memory.ts');
const fts = await import('../src/lib/memory-fts.ts');
const ctxMod = await import('../src/lib/companion-context.ts');
const companionMod = await import('../src/lib/companion.ts');
dbMod.getDb();

after(() => {
  try {
    dbMod.getDb().close();
  } catch {
    /* 已关闭 */
  }
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB + suffix, { force: true });
});

test('buildFtsTerms：3~8 字整段保留；更长句子切 3 字滑窗；短词/标点/emoji 安全跳过', () => {
  const terms = fts.buildFtsTerms('今天上课好累啊，什么都不想做😮‍💨');
  assert.deepEqual(terms, ['今天上课好累啊', '什么都不想做'], '中等长度整段保留，标点/emoji 作为分隔');

  const long = fts.buildFtsTerms('我们今天一起去海边散步看日落');
  assert.ok(long.length > 0);
  assert.ok(long.every((t) => [...t].length === 3), `长句应切成 3 字词：${JSON.stringify(long)}`);
  assert.ok(long.includes('我们今') && long.includes('起去海'));

  assert.deepEqual(fts.buildFtsTerms('青岛'), [], '两字词无法用 trigram 匹配，应跳过');
  assert.deepEqual(fts.buildFtsTerms('，。！？'), []);
  const en = fts.buildFtsTerms('Jazz and coffee');
  assert.ok(en.includes('Jazz') && en.includes('coffee'));
});

test('关键词召回：向量缺失时，FTS 仍能把老记忆找回来', async () => {
  const id = await memoryMod.addMemory({
    type: 'semantic',
    content: '包裹编号 XQ77 放在玄关柜第二层',
    importance: 6,
  });
  assert.ok(id);
  // 人为删掉向量：模拟"嵌入服务不可用 / 向量缺失"的最坏情况
  dbMod.dbRun('DELETE FROM memory_embeddings WHERE memory_id = ?', id);

  const hits = fts.ftsMemoryHits(['XQ77 在哪'], 1);
  assert.ok(hits.has(Number(id)), `FTS 应命中：${JSON.stringify([...hits])}`);

  const picked = await memoryMod.retrieveMemories('XQ77 在哪', { topK: 3 });
  assert.ok(
    picked.some((m) => m.id === Number(id)),
    `纯关键词也应召回：${JSON.stringify(picked.map((m) => m.content))}`
  );
});

test('伴侣隔离：FTS 与检索都只看当前 companion', async () => {
  const c2 = companionMod.createCompanion({ name: 'FTS二号', age: 22 });
  assert.ok(c2.ok && c2.companion);
  const c2id = c2.companion.id;
  await ctxMod.withCompanion(c2id, () =>
    memoryMod.addMemory({ type: 'semantic', content: '二号的口令是 QINGDAO2026', importance: 6 })
  );

  assert.equal(fts.ftsMemoryHits(['QINGDAO2026'], 1).size, 0, 'c1 的 FTS 不应看到 c2 的记忆');
  assert.ok(fts.ftsMemoryHits(['QINGDAO2026'], c2id).size >= 1, 'c2 自己应能命中');

  const mine = await memoryMod.retrieveMemories('QINGDAO2026 是什么', { topK: 5 });
  assert.ok(!mine.some((m) => m.content.includes('QINGDAO2026')), 'c1 检索不得串到 c2');
});

test('触发器同步：内容更新后旧词失效、新词可检索；删除后彻底消失', async () => {
  const id = await memoryMod.addMemory({ type: 'episodic', content: '周三去了海边看日落', importance: 5 });
  assert.ok(id);

  assert.ok(fts.ftsMemoryHits(['海边看'], 1).has(Number(id)));
  dbMod.dbRun('UPDATE memories SET content = ? WHERE id = ?', '周四去了山里看星星', id);
  assert.ok(!fts.ftsMemoryHits(['海边看'], 1).has(Number(id)), '旧内容不应再命中');
  assert.ok(fts.ftsMemoryHits(['山里看'], 1).has(Number(id)), '新内容应被索引');

  dbMod.dbRun('DELETE FROM memories WHERE id = ?', id);
  assert.ok(!fts.ftsMemoryHits(['山里看'], 1).has(Number(id)), '删除后索引应同步清理');
});

test('短查询 / 空查询不抛错，返回空结果（静默降级）', async () => {
  assert.deepEqual([...fts.ftsMemoryHits(['青岛'], 1)], []);
  assert.deepEqual([...fts.ftsMemoryHits(['', '   '], 1)], []);
  await assert.doesNotReject(() => memoryMod.retrieveMemories('好', { topK: 2 }));
});
