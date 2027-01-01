import { cAll } from './db';

export const historyScopes = ['messages', 'memories', 'diaries'] as const;
export type HistoryScope = typeof historyScopes[number];

const sources: Record<HistoryScope, string> = {
  messages: "SELECT id, content, role AS label, created_at FROM messages WHERE companion_id = ? AND role IN ('user','assistant')",
  memories: "SELECT id, content, status AS label, created_at FROM memories WHERE companion_id = ? AND status IN ('active','archived')",
  diaries: 'SELECT id, content, date AS label, created_at FROM agent_diaries WHERE companion_id = ?',
};

// 字面查找，不解释通配符。按 id 游标翻页，新增消息不改变旧页的位置。
export function searchHistory(scope: HistoryScope, value: string, before = 0) {
  const query = value.trim();
  if (!query || query.length > 80 || !historyScopes.includes(scope)) throw new RangeError('请输入 1 到 80 个字符');
  if (!Number.isSafeInteger(before) || before < 0) throw new RangeError('无效的分页位置');
  const rows = cAll<{id: number; content: string; label: string; created_at: string}>(
    sources[scope] + ' AND (? = 0 OR id < ?) AND instr(lower(content), lower(?)) > 0 ORDER BY id DESC LIMIT 21',
    before, before, query
  );
  return { items: rows.slice(0, 20), next: rows.length > 20 ? rows[19]!.id : null };
}
