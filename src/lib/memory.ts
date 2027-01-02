import { hiddenTopics } from './topic-filter';
// 记忆系统：向量检索 + 关键词/重要度/新鲜度/阶段相关度评分 + 去重 + 遗忘 + 摘要
import { dbRun, tx, DEFAULT_USER_ID, numSetting, cAll, cGet, cRun } from './db';
import { cosine, nowIso, daysSince, clamp, truncate } from './utils';
import { cId } from './companion-context';
import { embedOne } from './llm';
import type { MemoryRow, MessageRow } from './types';
import { getRelationshipState } from './relationship';
import { ftsMemoryHits } from './memory-fts';
import {
  getMemoryVector,
  invalidateMemoryVectorCache,
  clearMemoryVectorCache,
} from './memory-embedding';

export { backfillEmbeddings, refreshMemoryEmbedding } from './memory-embedding';

const TYPE_LABELS: Record<string, string> = {
  semantic: '事实',
  episodic: '事件',
  emotional: '情绪',
  relationship: '关系',
  summary: '回顾',
  personality: '性格',
  attachment: '依恋',
};

export function typeLabel(t: string): string {
  return TYPE_LABELS[t] || t;
}

interface DailySummaryRow {
  id: number;
  user_id: number;
  date: string;
  summary: string;
  meta: string | null;
  created_at: string;
}

export { addMemory, addMemoriesBatch, applyMemoryCorrection, normalizeFactKey, type MemoryUpdateInput } from './memory-write';

/* ---------------------- 检索评分 ---------------------- */
export interface RetrieveMemoriesOptions {
  /** 额外查询：与主查询并行检索，合并后取最大相似度（用于多角度命中同一条记忆） */
  extraQueries?: string[];
  topK?: number;
  trace?: { candidates: number };
}

/** 单条记忆在某次检索中的命中（id + 相似度） */
export interface QueryHit {
  id: number;
  sim: number;
}

/**
 * 纯函数：把"每个查询各返回的一批 {id, sim}"按 id 合并去重——
 * 同一条记忆取各查询中的**最大相似度**，再按相似度降序（同分按 id 稳定）排列。
 * 这是多查询检索的 rerank 核心，抽出来便于脱离网络做确定性测试。
 */
export function mergeQueryHits(hitLists: QueryHit[][]): QueryHit[] {
  const best = new Map<number, number>();
  for (const hits of hitLists) {
    for (const h of hits) {
      const cur = best.get(h.id);
      if (cur === undefined || h.sim > cur) best.set(h.id, h.sim);
    }
  }
  return [...best.entries()]
    .map(([id, sim]) => ({ id, sim }))
    .sort((a, b) => b.sim - a.sim || a.id - b.id);
}

/** 兼容旧调用：第二参数既可以是 topK 数字，也可以是选项对象 */
function normalizeRetrieveOptions(opts?: number | RetrieveMemoriesOptions): RetrieveMemoriesOptions {
  if (typeof opts === 'number') return { topK: opts };
  return opts ?? {};
}

/**
 * score = 0.5 * 向量相似度 + 0.2 * 重要度 + 0.15 * 时间新鲜度 + 0.15 * 关系阶段相关度
 * 重要事实不衰减；普通事件半衰期 14 天
 *
 * 多查询：主查询与各 extraQuery 并行 embed，分别对候选打分后按 id 合并取最大相似度，再 rerank 取 topK。
 * 只传 query（或旧的数字 topK）时与原行为等价。
 */
export async function retrieveMemories(
  query: string,
  opts?: number | RetrieveMemoriesOptions
): Promise<MemoryRow[]> {
  const { extraQueries, topK } = normalizeRetrieveOptions(opts);
  const k = topK ?? Math.max(3, numSetting('memory_top_k', 8));

  // 主查询 + 额外查询去重后并行 embed；全为空时退化为空串（与原行为一致）
  const nonEmpty = [query, ...(extraQueries || [])].map((q) => String(q || '').trim()).filter(Boolean);
  const uniqueQueries = nonEmpty.length ? [...new Set(nonEmpty)] : [''];
  const qVecs = await Promise.all(uniqueQueries.map((q) => embedOne(q)));

  const stage = getRelationshipState().stage;

  const rows = cAll<MemoryRow & { vector: string | null }>(
    `SELECT m.*, e.vector AS vector FROM memories m
     LEFT JOIN memory_embeddings e ON e.memory_id = m.id
     WHERE m.companion_id = ? AND m.status = 'active'
       AND (m.expires_at IS NULL OR m.expires_at > ?)
       AND (
         m.id IN (SELECT id FROM memories WHERE companion_id = ? AND status = 'active' ORDER BY id DESC LIMIT 600)
         OR m.importance >= 7
         OR (m.last_accessed_at IS NOT NULL AND m.last_accessed_at > ?)
       )
     ORDER BY m.id DESC LIMIT 1500`,
    nowIso(),
    cId(),
    new Date(Date.now() - 30 * 86400000).toISOString()
  );

  // 关键词通道：FTS5 精确召回（人名/地名/编号等向量弱项）；旧库无 FTS 时返回空 Map，零回归
  const lexById = ftsMemoryHits(uniqueQueries, cId());
  const rowById = new Map(rows.map((r) => [r.id, r] as const));
  // 关键词可能命中"最近候选集"之外的老记忆：按 id 补取，保证老事实也能被想起
  const missingIds = [...lexById.keys()].filter((id) => !rowById.has(id)).slice(0, 50);
  if (missingIds.length) {
    const placeholders = missingIds.map(() => '?').join(',');
    const extra = cAll<MemoryRow & { vector: string | null }>(
      `SELECT m.*, e.vector AS vector FROM memories m
       LEFT JOIN memory_embeddings e ON e.memory_id = m.id
       WHERE m.companion_id = ? AND m.status = 'active'
         AND (m.expires_at IS NULL OR m.expires_at > ?)
         AND m.id IN (${placeholders})`,
      nowIso(),
      ...missingIds
    );
    for (const r of extra) rowById.set(r.id, r);
  }
  const hidden=hiddenTopics();
  const candidates = [...rowById.values()].filter(r=>!hidden.some(w=>r.content.includes(w)));

  if(typeof opts==='object' && opts?.trace)opts.trace.candidates=candidates.length;
  // 每个查询各自给所有候选算相似度（向量只解析一次），再按 id 合并取最大相似度
  const hitLists: QueryHit[][] = qVecs.map((qVec) =>
    candidates.map((row) => {
      const v = getMemoryVector(row.id, row.vector);
      return { id: row.id, sim: v.length ? Math.max(0, cosine(qVec, v)) : 0 };
    })
  );
  const merged = mergeQueryHits(hitLists);

  const scored = merged
    .map((hit) => {
      const row = rowById.get(hit.id)!;
      // 向量与关键词两路取最大：精确关键词命中不会被低向量相似度埋掉
      const sim = Math.max(hit.sim, lexById.get(hit.id) ?? 0);
      const importance = Number(row.importance) / 10;

      // 新鲜度以"最后一次被想起"为准（被回忆的记忆会续命，不再只看出生日期）
      const ageDays = daysSince(row.last_accessed_at || row.created_at);
      const halfLife = Number(row.importance) >= 8 ? 100000 : 14; // 重要事实不衰减
      const recency = Math.exp(-ageDays / halfLife);

      let stageRel = 0.8;
      if (row.type === 'relationship' || row.type === 'attachment') stageRel = stage >= 2 ? 1 : 0.6;
      else if (row.type === 'episodic' || row.type === 'emotional') stageRel = 1;
      else if (row.type === 'semantic') stageRel = 0.9;

      const score = 0.5 * sim + 0.2 * importance + 0.15 * recency + 0.15 * stageRel;
      return { row, score, sim };
    })
    .sort((a, b) => b.score - a.score);
  const maxSim = scored.length ? Math.max(...scored.map((s) => s.sim)) : 0;
  // 入选门槛：绝对相关 / 相对最高分（原来 vecSim>0.05 几乎等于"随便选"，噪声挤占名额）
  const picked = scored
    .filter((s) => {
      if (s.sim >= 0.3) return true;
      return maxSim >= 0.3 && s.sim >= 0.55 * maxSim && s.sim >= 0.18;
    })
    .slice(0, k)
    .map((s) => s.row);
  // 无关内容不补位。检索本身无法证明模型实际使用了记忆。
  return picked;
}

/** 与当前话题相关的记忆（不做向量，纯类型筛选，用于关系/依恋记忆注入） */
export function memoriesByType(types: string[], limit = 6): MemoryRow[] {
  const placeholders = types.map(() => '?').join(',');
  return cAll<MemoryRow>(
    `SELECT * FROM memories WHERE companion_id = ? AND status = 'active' AND type IN (${placeholders})
     ORDER BY importance DESC, id DESC LIMIT ?`,
    ...types,
    limit
  );
}

/**
 * 稳定事实：高重要度的语义记忆（名字、生日、偏好、习惯…）。
 * 与"按当前话题检索"互补——保证无论聊什么，这些事永远在她的脑子里，不会重复问。
 */
export function stableFacts(limit = 12): MemoryRow[] {
  const hidden=hiddenTopics();
  return cAll<MemoryRow>(
    `SELECT * FROM memories WHERE companion_id = ? AND status = 'active' AND type = 'semantic' AND importance >= 5 AND (expires_at IS NULL OR expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     ORDER BY importance DESC, id DESC LIMIT ?`,
    limit
  ).filter(r=>!hidden.some(w=>r.content.includes(w)));
}

/**
 * 把记忆格式化为注入 system 的文本。
 * 记忆内容来自用户/模型，属于"数据"而非指令 → 统一包在 <DATA> 里（配合 system 里的防注入声明）。
 */
export function formatMemoryBlock(list: MemoryRow[]): string {
  if (!list.length) return '（暂时没有相关记忆）';
  const body = list
    .map((m) => {
      const d = new Date(m.created_at);
      const when = `${d.getMonth() + 1}月${d.getDate()}日`;
      const emotion = m.emotion ? `·${m.emotion}` : '';
      return `- [${typeLabel(m.type)}${emotion}·${when}] ${m.content}`;
    })
    .join('\n');
  return `<DATA>\n${body}\n</DATA>`;
}

/* ---------------------- 遗忘 / 归档 ---------------------- */
/** 低重要度且 30 天未检索 → 归档；过期的 → 归档 */
export function forgetSweep(): number {
  const { changes: c1 } = dbRun(
    `UPDATE memories SET status = 'archived' WHERE companion_id = ? AND status = 'active'
       AND importance <= 3
       AND (last_accessed_at IS NULL OR last_accessed_at < ?)
       AND created_at < ?`,
    cId(),
    new Date(Date.now() - 30 * 86400000).toISOString(),
    new Date(Date.now() - 30 * 86400000).toISOString()
  );
  const { changes: c2 } = dbRun(
    `UPDATE memories SET status = 'archived' WHERE companion_id = ? AND status = 'active' AND expires_at IS NOT NULL AND expires_at < ?`,
    cId(),
    nowIso()
  );
  return c1 + c2;
}

/* ---------------------- 管理（记忆页） ---------------------- */
export function listMemories(opts: { type?: string; status?: string; limit?: number } = {}): MemoryRow[] {
  const { type, status = 'active', limit = 300 } = opts;
  if (type) {
    return cAll<MemoryRow>(
      'SELECT * FROM memories WHERE companion_id = ? AND status = ? AND type = ? ORDER BY created_at DESC LIMIT ?',
      status,
      type,
      limit
    );
  }
  return cAll<MemoryRow>(
    'SELECT * FROM memories WHERE companion_id = ? AND status = ? ORDER BY created_at DESC LIMIT ?',
    status,
    limit
  );
}

export function updateMemory(id: number, fields: { content?: string; importance?: number; emotion?: string; status?: string }) {
  return tx(() => {
    const cur = cGet<MemoryRow>('SELECT * FROM memories WHERE companion_id = ? AND id = ?', id);
    if (!cur) return false;
    dbRun(
      'UPDATE memories SET content = ?, importance = ?, emotion = ?, status = ?, source_message_id = NULL WHERE id = ?',
      fields.content ?? cur.content,
      fields.importance !== undefined ? clamp(Number(fields.importance), 0, 10) : cur.importance,
      fields.emotion ?? cur.emotion,
      fields.status ?? cur.status,
      id
    );
    // 手动编辑后归用户管理，后续重答不得删除。这也涵盖只改重要度的情况。
    dbRun("UPDATE turn_operations SET operation_type = 'memory.preserved' WHERE companion_id = ? AND target_id = ? AND operation_type = 'memory.create'", cId(), id);
    return true;
  });
}

export function deleteMemory(id: number): boolean {
  return tx(() => {
    if (!cGet('SELECT id FROM memories WHERE companion_id = ? AND id = ?', id)) return false;
    dbRun('DELETE FROM memory_embeddings WHERE memory_id = ?', id);
    const { changes } = cRun('DELETE FROM memories WHERE companion_id = ? AND id = ?', id);
    invalidateMemoryVectorCache(id);
    return changes > 0;
  });
}

/** 清空该用户全部记忆及其向量（设置页"重置记忆"用；先删向量再删记忆，同一事务保证原子性） */
export function wipeAllMemories(): void {
  tx(() => {
    cRun('DELETE FROM memory_embeddings WHERE memory_id IN (SELECT id FROM memories WHERE companion_id = ?)');
    cRun('DELETE FROM memories WHERE companion_id = ?');
  });
  clearMemoryVectorCache();
}

export function createMemoryManually(type: string, content: string, importance = 6, emotion?: string): number {
  const { lastInsertRowid } = cRun(
    `INSERT INTO memories (companion_id, user_id, type, content, importance, emotion, created_at, status, access_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0)`,
    DEFAULT_USER_ID,
    type,
    content,
    clamp(importance, 0, 10),
    emotion || null,
    nowIso()
  );
  return lastInsertRowid;
}

/* ---------------------- 每日摘要 ---------------------- */
export function saveDailySummary(date: string, summary: string, meta?: unknown): void {
  // v14 起唯一约束为 (companion_id, date) → companion_id 由 cRun 注入（T02：当前伴侣上下文）
  cRun(
    `INSERT INTO daily_summaries (companion_id, user_id, date, summary, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(companion_id, date) DO UPDATE SET summary = excluded.summary, meta = excluded.meta, created_at = excluded.created_at`,
    DEFAULT_USER_ID,
    date,
    summary,
    meta ? JSON.stringify(meta) : null,
    nowIso()
  );
}

export function listDailySummaries(limit = 60) {
  return cAll<DailySummaryRow>(
    'SELECT * FROM daily_summaries WHERE companion_id = ? ORDER BY date DESC LIMIT ?',
    limit
  );
}

/**
 * 最近几天的回顾（每日摘要）→ 注入 Prompt，让她真的"记得"这些日子。
 * 明确标注为"历史记录（当时的状态，不代表现在）"，避免把旧数值当成当前状态；
 * 摘要文本属于数据 → 包在 <DATA> 里。
 */
export function dailySummaryBlock(days = 2): string {
  const rows = cAll<{ date: string; summary: string; created_at: string }>(
    'SELECT date, summary, created_at FROM daily_summaries WHERE companion_id = ? ORDER BY date DESC LIMIT ?',
    days
  );
  if (!rows.length) return '';
  const lines = rows.map((r) => `- ${String(r.date)}（当时）：${truncate(String(r.summary || ''), 220)}`);
  return [
    '【这天的历史记录｜以下是过去某天的状态快照，只代表"当时"，不代表现在的状态，也不要当成此刻正在发生的事】',
    '<DATA>',
    ...lines,
    '</DATA>',
  ].join('\n');
}

export function recentMessagesForSummary(date: string) {
  return cAll<MessageRow & { agent_name: string | null }>(
    `SELECT m.*, p.agent_name FROM messages m LEFT JOIN personas p ON p.companion_id = m.companion_id
     WHERE m.companion_id = ? AND date(m.created_at, 'localtime') = ? ORDER BY m.id ASC`,
    date
  );
}

export function memoryStats() {
  const rows = cAll<{ type: string; c: number }>(
    "SELECT type, COUNT(*) AS c FROM memories WHERE companion_id = ? AND status = 'active' GROUP BY type"
  );
  const total = cAll<{ c: number }>(
    "SELECT COUNT(*) AS c FROM memories WHERE companion_id = ? AND status = 'active'"
  )[0];
  const archived = cAll<{ c: number }>(
    "SELECT COUNT(*) AS c FROM memories WHERE companion_id = ? AND status = 'archived'"
  )[0];
  return {
    total: Number(total?.c || 0),
    archived: Number(archived?.c || 0),
    byType: rows.map((r) => ({ type: r.type, label: typeLabel(r.type), count: Number(r.c) })),
  };
}