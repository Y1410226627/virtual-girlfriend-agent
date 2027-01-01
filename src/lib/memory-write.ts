import { dbRun, tx, DEFAULT_USER_ID, cAll, cGet, cRun } from './db';
import { cosine, nowIso, clamp, errMsg } from './utils';
import { embed, embedOne } from './llm';
import type { MemoryRow, MemoryUpdate } from './types';
import { storedEmbeddingTag, getMemoryVector, invalidateMemoryVectorCache } from './memory-embedding';

/* ---------------------- 写入 ---------------------- */
/** 记忆写入输入：在 MemoryUpdate 之上附加可选的事实键（P1-20） */
export interface MemoryUpdateInput extends MemoryUpdate {
  /** 事实键：同一事实的稳定标识（如 preference.drink / identity.job / identity.city）；缺省则回退向量判重 */
  fact_key?: string | null;
}

/** 归一化事实键：仅接受非空字符串，trim 后限长 40 字 */
export function normalizeFactKey(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s ? s.slice(0, 40) : null;
}

export async function addMemory(
  update: MemoryUpdateInput,
  sourceMessageId?: number | null
): Promise<number | null> {
  const content = String(update.content || '').trim();
  if (content.length < 2) return null;
  const vec = await embedOne(content);
  // 一次逻辑写入的所有语句放进同一事务：避免"记忆已写入但向量缺失/脱节"的中间态
  return tx(() => writeMemorySync(update, content, vec, sourceMessageId));
}

/**
 * 同步写入单条记忆（向量已算好）——单条 addMemory 与批量 addMemoriesBatch 共用。
 * 判重：有 fact_key 时以事实键为准（同一事实换说法 → supersede 旧条）；缺省时回退原向量相似度路径。
 * 必须由调用方包在事务内。
 */
function writeMemorySync(
  update: MemoryUpdateInput,
  content: string,
  vec: number[],
  sourceMessageId?: number | null
): number {
  const type = update.type || 'episodic';
  const importance = clamp(Number(update.importance) || 5, 0, 10);
  const factKey = normalizeFactKey(update.fact_key);
  const expiry = update.expires_at || null;
  const now = nowIso();
  const storeVec = () => JSON.stringify(vec.map((x) => Math.round(x * 10000) / 10000));

  // ---- P1-20：有事实键时以事实键判重（同一事实换说法 → 覆盖旧条，保留历史版本） ----
  if (factKey) {
    const sameFact = cAll<MemoryRow>(
      `SELECT * FROM memories WHERE companion_id = ? AND status = 'active' AND fact_key = ? ORDER BY id DESC LIMIT 20`,
      factKey
    );
    const target = sameFact[0];
    // 内容几乎一致 → 视为重复上报，不新建也不覆盖，只续命
    if (target && correctionTextScore(content, String(target.content || '')) >= 0.9) {
      dbRun('UPDATE memories SET last_accessed_at = ?, access_count = access_count + 1 WHERE id = ?', now, target.id);
      return target.id;
    }
    const { lastInsertRowid: id } = cRun(
      `INSERT INTO memories (companion_id, user_id, type, content, importance, emotion, source_message_id, fact_key, created_at, last_accessed_at, expires_at, status, access_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'active', 0)`,
      DEFAULT_USER_ID,
      type,
      content,
      importance,
      update.emotion || null,
      sourceMessageId ?? null,
      factKey,
      now,
      expiry
    );
    dbRun(
      `INSERT OR REPLACE INTO memory_embeddings (memory_id, model, dim, vector, created_at) VALUES (?, ?, ?, ?, ?)`,
      id,
      storedEmbeddingTag(),
      vec.length,
      storeVec(),
      now
    );
    invalidateMemoryVectorCache(id);
    // 同一事实键的旧 active 条统一标记 superseded，指向新条（保留历史）
    for (const row of sameFact) {
      dbRun("UPDATE memories SET status = 'superseded', superseded_by = ? WHERE id = ?", id, row.id);
    }
    return id;
  }

  // ---- 无事实键：原向量相似度路径（保持旧行为） ----
  const existing = cAll<MemoryRow & { vector: string | null }>(
    `SELECT m.*, e.vector AS vector FROM memories m
     LEFT JOIN memory_embeddings e ON e.memory_id = m.id
     WHERE m.companion_id = ? AND m.status = 'active' AND m.type = ?
     ORDER BY m.id DESC LIMIT 200`,
    type
  );

  let best: { row: (typeof existing)[number]; sim: number } | null = null;
  for (const row of existing) {
    const v = getMemoryVector(row.id, row.vector);
    if (!v.length) continue;
    const sim = cosine(vec, v);
    if (!best || sim > best.sim) best = { row, sim };
  }

  const isFactType = type === 'semantic' || type === 'relationship';
  const contentChanged = !!best && String(best.row.content || '').trim() !== content;

  // 原地合并的判定：
  // - 极高相似（>0.92）且（非事实类，或事实类但说法一致）
  // - 灰区（0.85~0.92）的非事实类近似：同类相近应合并，避免两条近似记忆同时 active 挤占 top_k
  // 事实类的新说法不在这里吞掉：走插入 + 把旧值标 superseded，保留历史版本
  const oldContent = best ? String(best.row.content || '').trim() : '';
  const grayZone = !!best && best.sim > 0.85 && best.sim <= 0.92;
  const mergeInPlace =
    !!best && !(isFactType && contentChanged) && (best.sim > 0.92 || (!isFactType && grayZone));

  if (best && mergeInPlace) {
    // 灰区合并保留信息更全的一条（更长者），避免用较短的近义句覆盖掉完整信息
    const finalContent = grayZone && oldContent.length > content.length ? oldContent : content;
    const newImportance = Math.max(Number(best.row.importance) || 0, importance);
    dbRun(
      `UPDATE memories SET importance = ?, content = ?, emotion = COALESCE(?, emotion),
         last_accessed_at = ?, access_count = access_count + 1
       WHERE id = ?`,
      newImportance,
      finalContent,
      update.emotion || null,
      now,
      best.row.id
    );
    if (finalContent !== oldContent) {
      // 内容变了向量必须重算，否则检索会和内容脱节
      dbRun(
        `INSERT OR REPLACE INTO memory_embeddings (memory_id, model, dim, vector, created_at) VALUES (?, ?, ?, ?, ?)`,
        best.row.id,
        storedEmbeddingTag(),
        vec.length,
        storeVec(),
        now
      );
      invalidateMemoryVectorCache(best.row.id);
    }
    return best.row.id;
  }

  const { lastInsertRowid: id } = cRun(
    `INSERT INTO memories (companion_id, user_id, type, content, importance, emotion, source_message_id, created_at, last_accessed_at, expires_at, status, access_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'active', 0)`,
    DEFAULT_USER_ID,
    type,
    content,
    importance,
    update.emotion || null,
    sourceMessageId ?? null,
    now,
    expiry
  );

  dbRun(
    `INSERT OR REPLACE INTO memory_embeddings (memory_id, model, dim, vector, created_at) VALUES (?, ?, ?, ?, ?)`,
    id,
    storedEmbeddingTag(),
    vec.length,
    storeVec(),
    now
  );
  invalidateMemoryVectorCache(id);

  // 同一属性被新值覆盖 → 旧记录标记 superseded（保留历史）
  if (best && best.sim > 0.85 && isFactType) {
    dbRun("UPDATE memories SET status = 'superseded', superseded_by = ? WHERE id = ?", id, best.row.id);
  }

  return id;
}

/**
 * 批量写入记忆（P1-23）：一次 embed(texts) 算完全部向量，再在同一事务内逐条判重 + 同步插入。
 * 逐条用嵌套 savepoint 隔离：单条失败只跳过它，不影响整批（保持分析阶段逐条容错的语义）。
 * 返回与入参等长的 id 数组（写不进去的位置为 null）。
 */
export async function prepareMemoryBatch(
  updates: MemoryUpdateInput[],
  sourceMessageId?: number | null
) {
  const items = updates.map((u) => ({ update: u, content: String(u.content || '').trim() }));
  const embeddable = items.filter((x) => x.content.length >= 2);
  if (!embeddable.length) return () => items.map(() => null);

  const vecs = await embed(embeddable.map((x) => x.content));
  const vecByIndex = new Map<number, number[]>();
  embeddable.forEach((x, k) => vecByIndex.set(items.indexOf(x), vecs[k] ?? []));

  return () => tx(() => {
    const ids: Array<number | null> = items.map(() => null);
    items.forEach((it, i) => {
      if (it.content.length < 2) return;
      try {
        // 嵌套 tx → savepoint：单条失败仅回滚该条
        ids[i] = tx(() => writeMemorySync(it.update, it.content, vecByIndex.get(i) || [], sourceMessageId));
      } catch (e) {
        console.warn('[memory] 批量写入单条失败:', errMsg(e));
      }
    });
    return ids;
  });
}

/* ---------------------- 记忆纠正（用户明确指出她记错了） ---------------------- */
/** 中文按 2-gram 切分的字符集合：无空格文本也能粗略衡量重合度 */
function charBigrams(s: string): Set<string> {
  const set = new Set<string>();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

/**
 * 文本兜底相似度（向量缺失/失败时使用）。
 * 只有"几乎就是同一条记忆"才给高分，避免共享一个常见词的误判：
 * - 完全一致 → 1（名字纠正这类短文本也成立）
 * - 包含关系仅在短句覆盖长句 ≥80% 且长句不超过短句 2 倍时 → 1，否则证据不足 → 0.5
 * - 其余走 2-gram Jaccard，但任一条 <6 字直接判 0（中文短句 2-gram 覆盖率天然偏高）
 */
function correctionTextScore(hint: string, content: string): number {
  const h = hint.replace(/\s+/g, '');
  const c = content.replace(/\s+/g, '');
  if (!h || !c) return 0;
  if (h === c) return 1;
  const short = h.length <= c.length ? h : c;
  const long = h.length <= c.length ? c : h;
  if (long.includes(short)) {
    if (short.length >= 4 && short.length >= 0.8 * long.length && long.length <= 2 * short.length) return 1;
    return 0.5;
  }
  if (h.length < 6 || c.length < 6) return 0;
  const A = charBigrams(h);
  const B = charBigrams(c);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}

/**
 * 记忆纠正：用户明确纠正她记错的事实时调用。
 * 优先用 oldFactKey（事实键）精确命中目标；没有键或键没命中时回退向量/文本相似度。
 * 找到目标 → 标记 status='superseded' 并把 superseded_by 指向新记忆，再插入新的正确语义记忆；
 * 没命中就只插入新记忆。全程在一个事务里完成，只改状态字段，不删除任何数据。
 */
export async function prepareCorrection(
  oldHint: string,
  newFact: string,
  sourceMessageId?: number | null,
  oldFactKey?: string | null
) {
  const hint = String(oldHint || '').trim();
  const fact = String(newFact || '').trim();
  if (fact.length < 2) return () => ({ newMemoryId: null, supersededId: null });
  const oldKey = normalizeFactKey(oldFactKey);

  // 向量计算放在事务外：embed 是异步的，事务体必须保持同步才能保证原子性
  let hintVec: number[] = [];
  if (hint) {
    try {
      hintVec = await embedOne(hint);
    } catch {
      hintVec = [];
    }
  }
  const factVec = await embedOne(fact);

  return () => tx(() => {
    // 1) 有 old_fact_key → 优先按事实键精确命中目标记忆
    let target: MemoryRow | null = null;
    if (oldKey) {
      const byKey = cGet<MemoryRow>(
        `SELECT * FROM memories WHERE companion_id = ? AND status = 'active' AND fact_key = ? ORDER BY id DESC LIMIT 1`,
        oldKey
      );
      if (byKey) target = byKey;
    }

    // 2) 无键 / 键没命中 → 回退：在 active 语义记忆里找最相近的旧记忆（向量优先，缺失/失败用文本兜底）
    if (!target) {
      const candidates = cAll<MemoryRow & { vector: string | null }>(
        `SELECT m.*, e.vector AS vector FROM memories m
         LEFT JOIN memory_embeddings e ON e.memory_id = m.id
         WHERE m.companion_id = ? AND m.status = 'active' AND m.type = 'semantic'
         ORDER BY m.id DESC LIMIT 400`
      );

      let best: { row: MemoryRow; sim: number } | null = null;
      for (const row of candidates) {
        const v = getMemoryVector(row.id, row.vector);
        const vecSim = hintVec.length && v.length ? Math.max(0, cosine(hintVec, v)) : 0;
        const textSim = hint ? correctionTextScore(hint, String(row.content || '')) : 0;
        const sim = Math.max(vecSim, textSim);
        if (!best || sim > best.sim) best = { row, sim };
      }

      // 阈值上调：文本兜底只在"几乎同一条"时接近满分，0.62 以上才认作同一件事，避免误伤相近但不同的记忆
      if (best && best.sim >= 0.62) target = best.row;
    }

    // 3) 插入新的正确记忆（importance 8；沿用 old_fact_key，保持该事实的稳定标识）
    const { lastInsertRowid: newId } = cRun(
      `INSERT INTO memories (companion_id, user_id, type, content, importance, emotion, source_message_id, fact_key, created_at, last_accessed_at, expires_at, status, access_count)
       VALUES (?, ?, 'semantic', ?, 8, NULL, ?, ?, ?, NULL, NULL, 'active', 0)`,
      DEFAULT_USER_ID,
      fact,
      sourceMessageId ?? null,
      oldKey,
      nowIso()
    );
    dbRun(
      `INSERT OR REPLACE INTO memory_embeddings (memory_id, model, dim, vector, created_at) VALUES (?, ?, ?, ?, ?)`,
      newId,
      storedEmbeddingTag(),
      factVec.length,
      JSON.stringify(factVec.map((x) => Math.round(x * 10000) / 10000)),
      nowIso()
    );
    invalidateMemoryVectorCache(newId);

    // 4) 命中旧记忆 → 标记 superseded 并指向新记忆（保留历史，不删除）
    let supersededId: number | null = null;
    if (target) {
      dbRun("UPDATE memories SET status = 'superseded', superseded_by = ? WHERE id = ?", newId, target.id);
      supersededId = target.id;
    }

    return { newMemoryId: newId, supersededId };
  });
}

export async function applyMemoryCorrection(...args: Parameters<typeof prepareCorrection>) {
  return (await prepareCorrection(...args))();
}

export async function addMemoriesBatch(...args: Parameters<typeof prepareMemoryBatch>) {
  return (await prepareMemoryBatch(...args))();
}
