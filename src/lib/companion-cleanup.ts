import { dbRun } from './db';

/** 带 companion_id 的全部表（删除伴侣时按 companion_id 清空） */
const COMPANION_SCOPED_TABLES = [
  'personas',
  'messages',
  'memories',
  'relationship_logs',
  'emotional_bank',
  'events',
  'personality_signals',
  'personality_logs',
  'attachment_signals',
  'attachment_logs',
  'conflict_logs',
  'proactive_messages',
  'turn_effects',
  'agent_daily_events',
  'life_state_logs',
  'intimacy_preferences',
  'intimacy_aftercare',
  'ongoing_events',
  'life_arcs',
  'conversation_turns',
  'message_generations',
  'analysis_jobs',
  'turn_operations',
  'agent_diaries',
  'relationship_state',
  'personality_state',
  'attachment_state',
  'personality_snapshots',
  'daily_summaries',
  'agent_profile',
  'agent_health',
  'agent_psychology',
  'agent_location',
  'agent_activity',
  'shared_world',
  'intimacy_state',
  'intimacy_content_level',
  'world_weekly_snapshots',
  'kb_chunk_embeddings',
  'kb_chunks',
  'kb_docs',
  'companion_cues',
  'reminders',
  'channel_inbound_events',
  'channel_outbox',
] as const;

/** 由 deleteCompanion 的事务调用，保留其他人的私有记录和共享会话历史。 */
export function clearCompanionRows(id: number) {
  // 先清掉依赖 memory_id 的向量，避免留下孤儿
  dbRun('DELETE FROM memory_embeddings WHERE memory_id IN (SELECT id FROM memories WHERE companion_id = ?)', id);
  for (const t of COMPANION_SCOPED_TABLES) dbRun(`DELETE FROM ${t} WHERE companion_id = ?`, id);
  dbRun('DELETE FROM companion_relations WHERE a_id = ? OR b_id = ?', id, id);
  dbRun('DELETE FROM companion_events WHERE companion_id = ?', id);
  dbRun('DELETE FROM group_members WHERE companion_id = ?', id);
  dbRun('DELETE FROM activity_participants WHERE companion_id = ?', id);
  dbRun('DELETE FROM counters WHERE key LIKE ?', '%#c' + id);
  dbRun('DELETE FROM settings WHERE key LIKE ?', '%#c' + id);
}
