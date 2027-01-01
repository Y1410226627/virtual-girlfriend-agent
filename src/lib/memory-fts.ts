// 记忆关键词检索（FTS5 + trigram）：向量通道的补充，不替代原有打分。
// 为什么单独成文件：memory.ts 是桶文件，检索打分逻辑已很长；本文件只依赖 db，便于单测与降级。
//
// 边界：
//   - trigram 分词只索引长度 ≥3 的片段；两字词（如"青岛"）查不到 → 静默跳过，不影响原检索；
//   - 运行时不支持 FTS5 时按字面匹配，查询异常仍可继续走向量检索。
import { dbAll, dbGet } from './db';

/** 单次检索最多用多少个关键词参与 OR（防止超长消息把 FTS 查询撑爆） */
const MAX_TERMS = 12;
/** FTS 返回条数上限（只取高相关的前若干条） */
const MAX_HITS = 30;
/** 关键词命中的分数区间：最高 0.6（与强向量命中相当），末尾 0.35（仍高于入选门槛 0.3） */
const LEX_TOP = 0.6;
const LEX_TAIL = 0.35;

/**
 * 从自然语言里抽关键词：
 *   - 先按非字母/数字切段（中文标点、空格、emoji 都算分隔）；
 *   - 段长 3~8 字直接用；更长的段切成 3 字滑窗（步长 1）；
 *   - 最多 12 个，去重且保序。
 */
export function buildFtsTerms(text: string, maxTerms = MAX_TERMS): string[] {
  const s = String(text || '').trim();
  if (!s) return [];
  const segs = s.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const terms: string[] = [];
  const seen = new Set<string>();
  const add = (t: string) => {
    if (terms.length >= maxTerms || seen.has(t)) return;
    seen.add(t);
    terms.push(t);
  };
  for (const seg of segs) {
    const chars = [...seg];
    if (chars.length < 3) continue; // trigram 至少要 3 个字符
    if (chars.length <= 8) add(seg);
    else {
      for (let i = 0; i + 3 <= chars.length && terms.length < maxTerms; i++) {
        add(chars.slice(i, i + 3).join(''));
      }
    }
    if (terms.length >= maxTerms) break;
  }
  return terms;
}

/** 把关键词拼成安全的 FTS5 MATCH 表达式（全部按短语引用，转义内部引号） */
export function buildFtsMatch(terms: string[]): string {
  return terms
    .map((t) => `"${String(t).replace(/"/g, '""')}"`)
    .join(' OR ');
}

/**
 * 返回「记忆 id → 关键词相关度（0~1）」。
 * 只查当前伴侣的 active 记忆；与向量结果按 id 合并时取最大值。
 */
export function ftsMemoryHits(
  queries: string[],
  companionId: number,
  limit = MAX_HITS
): Map<number, number> {
  const out = new Map<number, number>();
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const q of queries || []) {
    for (const t of buildFtsTerms(q)) {
      if (seen.has(t)) continue;
      seen.add(t);
      terms.push(t);
      if (terms.length >= MAX_TERMS) break;
    }
    if (terms.length >= MAX_TERMS) break;
  }
  if (!terms.length) return out;

  try {
    const cap = Math.max(1, Math.min(100, Math.trunc(limit) || MAX_HITS));
    const indexed = dbGet('SELECT 1 FROM schema_migrations WHERE version = 20');
    const rows = indexed ? dbAll<{ id: number }>(
      `SELECT f.rowid AS id, bm25(memories_fts) AS rank
         FROM memories_fts f
         JOIN memories m ON m.id = f.rowid
        WHERE memories_fts MATCH ? AND m.companion_id = ? AND m.status = 'active'
        ORDER BY rank ASC
        LIMIT ?`,
      buildFtsMatch(terms),
      companionId,
      cap
    ) : dbAll<{ id: number }>(
      // 仅拼接固定占位符。按命中词数排序，同分优先新记忆。
      `SELECT id, (${terms.map(() => '(instr(lower(content), lower(?)) > 0)').join(' + ')}) AS hits
         FROM memories
        WHERE companion_id = ? AND status = 'active' AND hits > 0
        ORDER BY hits DESC, id DESC LIMIT ?`,
      ...terms, companionId, cap
    );
    const n = rows.length;
    rows.forEach((r, i) => {
      const score = n <= 1 ? LEX_TOP : LEX_TOP - (i / (n - 1)) * (LEX_TOP - LEX_TAIL);
      const id = Number(r.id);
      const cur = out.get(id);
      if (cur === undefined || score > cur) out.set(id, score);
    });
  } catch {
    // 关键词查询失败仍可使用向量检索
  }
  return out;
}
