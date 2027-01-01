import { cGet, cRun, dbRun } from './db';
import { cId } from './companion-context';
import { nowIso } from './utils';

type Snapshot = Record<string, unknown>;

function entries(raw: unknown): unknown[] | null {
  if (raw == null) return [];
  if (typeof raw !== 'string') return null;
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value : null;
  } catch { return null; }
}

// 生成只向这些列表追加条目。按多重集合差集移去原样保留的新增项，
// 已完成、编辑过或已删除的计划和之后的独立改动均保留。人物列表始终由用户管理。
export function revertSharedAdditions(before: Snapshot, after: Snapshot): boolean {
  const current = cGet<Snapshot>('SELECT * FROM shared_world WHERE companion_id = ?');
  if (!current) return false;
  let changed = false;
  for (const field of ['shared_places_json', 'shared_plans_json', 'shared_rituals_json', 'shared_items_json']) {
    if (!(field in after) || before[field] === after[field]) continue;
    const old = entries(before[field]), next = entries(after[field]), live = entries(current[field]);
    if (!old || !next || !live) continue;
    const added = next.map(x => JSON.stringify(x));
    for (const x of old) {
      const i = added.indexOf(JSON.stringify(x));
      if (i >= 0) added.splice(i, 1);
    }
    const keep = live.filter(x => {
      const i = added.indexOf(JSON.stringify(x));
      if (i < 0) return true;
      added.splice(i, 1);
      return false;
    });
    if (keep.length === live.length) continue;
    dbRun(`UPDATE shared_world SET ${field} = ?, updated_at = ? WHERE companion_id = ?`,
      JSON.stringify(keep), nowIso(), cId());
    changed = true;
  }
  return changed;
}

// 若撤销 B 时 A → B → C 已存在，只重接 A → C。撤销末端才恢复上一个事实。
export function revertMemoryCreation(id: number, after: Snapshot | null): boolean {
  const row = cGet<{content: string; status: string; superseded_by: number | null}>(
    'SELECT content, status, superseded_by FROM memories WHERE companion_id = ? AND id = ?', id
  );
  if (!row) return false;
  if (typeof after?.content === 'string' && row.content !== after.content) {
    dbRun('UPDATE memories SET source_message_id = NULL WHERE companion_id = ? AND id = ?', cId(), id);
    return false;
  }
  if (row.status === 'superseded' && row.superseded_by) {
    dbRun("UPDATE memories SET superseded_by = ? WHERE companion_id = ? AND status = 'superseded' AND superseded_by = ?",
      row.superseded_by, cId(), id);
  } else if (row.status === 'active') {
    dbRun("UPDATE memories SET status = 'active', superseded_by = NULL WHERE companion_id = ? AND status = 'superseded' AND superseded_by = ?", cId(), id);
  }
  dbRun('DELETE FROM memory_embeddings WHERE memory_id = ?', id);
  return cRun('DELETE FROM memories WHERE companion_id = ? AND id = ?', id).changes > 0;
}
