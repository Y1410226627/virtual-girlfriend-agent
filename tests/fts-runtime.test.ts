import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

test('无 FTS5 时延后 v20，保留关键词查询，恢复模块后自动索引旧记录', async (t) => {
  const file = path.join(os.tmpdir(), `gf-runtime-${process.pid}-${Date.now()}.db`);
  process.env.DB_PATH = file;
  const { getDb, dbGet, dbRun, tx } = await import('../src/lib/db.ts');
  const { ftsMemoryHits } = await import('../src/lib/memory-fts.ts');
  function close() {
    globalThis.__gfDb?.close();
    globalThis.__gfDb = undefined;
  }
  t.after(() => {
    close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  });
  const prepare = DatabaseSync.prototype.prepare;
  let simulateMissing = true;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (this: DatabaseSync, sql: string) {
    return prepare.call(this, simulateMissing && sql.includes('pragma_module_list') ? 'SELECT 1 WHERE 0' : sql);
  });
  const migration = 'SELECT version FROM schema_migrations WHERE version = 20';
  assert.equal(dbGet(migration), undefined);
  const id = tx(() => dbRun(
    "INSERT INTO memories (companion_id,user_id,type,content,importance,status,created_at,access_count) VALUES (1,1,'semantic',?,5,'active',?,0)",
    '代号 XR99 玄关柜', new Date().toISOString()
  ).lastInsertRowid);
  assert.deepEqual([...ftsMemoryHits(['xr99', '玄关柜'], 1).keys()], [id]);
  assert.equal(ftsMemoryHits(['xr99'], 2).size, 0);
  close();
  simulateMissing = false;
  const supported = !!dbGet("SELECT 1 FROM pragma_module_list WHERE name = 'fts5'");
  assert.equal(!!dbGet(migration), supported);
  assert.deepEqual([...ftsMemoryHits(['XR99'], 1).keys()], [id]);
  if (supported) {
    close();
    simulateMissing = true;
    assert.throws(() => getDb(), /缺少 SQLite FTS5/);
    simulateMissing = false;
    assert.deepEqual([...ftsMemoryHits(['XR99'], 1).keys()], [id]);
  }
});
