import { dbAll, dbGet, dbRun, tx, DEFAULT_USER_ID } from './db';
import { nowIso, clamp } from './utils';
import { getCompanion } from './companion';
import { GROUP_MAX_ROUNDS, getCurrentRun, getRunById, createRun, cancelRun } from './group-run';
import type { GroupRow, GroupMessageRow, GroupRunRow, CompanionRow } from './types';
import { GROUP_MIN_MEMBERS, asId, uniqueIds, companionName } from './group-plan';

/* ------------------------------------------------------------------ */
/* 群读写                                                              */
/* ------------------------------------------------------------------ */
export function getGroup(groupId: number): GroupRow | null {
  const gid = asId(groupId);
  if (!gid) return null;
  return dbGet<GroupRow>('SELECT * FROM groups WHERE id = ?', gid) ?? null;
}

export function isGirlfriend(id: number): boolean {
  const row = dbGet<{ status: string }>('SELECT status FROM companions WHERE id = ?', asId(id));
  return row?.status === 'girlfriend';
}

export function listMemberIds(groupId: number): number[] {
  const gid = asId(groupId);
  if (!gid) return [];
  return dbAll<{ companion_id: number }>('SELECT companion_id FROM group_members WHERE group_id = ? ORDER BY id ASC', gid)
    .map((r) => asId(r.companion_id))
    .filter((n) => n > 0);
}

export function listMessages(groupId: number, limit = 50): GroupMessageRow[] {
  const gid = asId(groupId);
  if (!gid) return [];
  const n = clamp(Math.trunc(Number(limit)) || 50, 1, 500);
  // 取最近 n 条，再按 id 升序返回（保证时间正序）
  return dbAll<GroupMessageRow>(
    `SELECT * FROM (
       SELECT * FROM group_messages WHERE group_id = ? ORDER BY id DESC LIMIT ?
     ) ORDER BY id ASC`,
    gid,
    n
  );
}

/** 每条群消息插入后都刷新群的 last_message_at / updated_at */
export function insertMessage(row: {
  group_id: number;
  companion_id: number | null;
  speaker_type: string;
  speaker_name: string | null;
  content: string;
  reaction: string | null;
  round: number;
  meta?: string | null;
}): GroupMessageRow {
  const now = nowIso();
  const res = dbRun(
    `INSERT INTO group_messages (group_id, companion_id, speaker_type, speaker_name, content, reaction, round, meta, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    row.group_id,
    row.companion_id,
    row.speaker_type,
    row.speaker_name,
    row.content,
    row.reaction,
    Math.max(0, Math.trunc(Number(row.round)) || 0),
    row.meta ?? null,
    now
  );
  dbRun('UPDATE groups SET last_message_at = ?, updated_at = ? WHERE id = ?', now, now, row.group_id);
  const created = dbGet<GroupMessageRow>('SELECT * FROM group_messages WHERE id = ?', res.lastInsertRowid);
  if (!created) throw new Error('GROUP_MESSAGE_INSERT_FAILED');
  return created;
}

export interface GroupSummary {
  group: GroupRow;
  memberIds: number[];
  memberNames: string[];
  lastMessageId: number;
}

export function listGroups(): GroupSummary[] {
  const groups = dbAll<GroupRow>('SELECT * FROM groups ORDER BY COALESCE(last_message_at, created_at) DESC, id DESC');
  return groups.map((g) => {
    const memberIds = listMemberIds(Number(g.id));
    const lastRow = dbGet<{ m: number | null }>('SELECT MAX(id) AS m FROM group_messages WHERE group_id = ?', Number(g.id));
    return {
      group: g,
      memberIds,
      memberNames: memberIds.map((id) => companionName(id)),
      lastMessageId: Number(lastRow?.m ?? 0),
    };
  });
}

export interface GroupMemberLite {
  id: number;
  name: string;
  avatar_url: string | null;
  identity: string | null;
  age: number;
}

export interface GroupDetail {
  group: GroupRow;
  memberIds: number[];
  members: GroupMemberLite[];
  messages: GroupMessageRow[];
  run: GroupRunRow | null;
}

export function getGroupDetail(groupId: number): GroupDetail | null {
  const group = getGroup(groupId);
  if (!group) return null;
  const gid = Number(group.id);
  const memberIds = listMemberIds(gid);
  const members: GroupMemberLite[] = memberIds.map((id) => {
    const c: CompanionRow | null = getCompanion(id);
    return {
      id,
      name: c?.name ? String(c.name) : `角色${id}`,
      avatar_url: c?.avatar_url ?? null,
      identity: c?.identity ?? null,
      age: Number(c?.age ?? 0),
    };
  });
  return { group, memberIds, members, messages: listMessages(gid, 100), run: getCurrentRun(gid) };
}

/* ------------------------------------------------------------------ */
/* 建群 / 改群 / 解散 / 中止                                            */
/* ------------------------------------------------------------------ */
export interface GroupOpResult {
  ok: boolean;
  code?: string;
  error?: string;
  group?: GroupRow;
}

function validateNewMembers(ids: number[]): { ok: true } | { ok: false; code: string; error: string } {
  const bad = ids.filter((id) => !getCompanion(id));
  if (bad.length) return { ok: false, code: 'COMPANION_NOT_FOUND', error: '有角色不存在' };
  return validateMemberStatuses(ids);
}

/**
 * @deprecated 旧的成员资格错误码（只有 girlfriend 可入群）。资格已放宽为「认识及以上」
 * （status NOT IN ('stranger','closed')）；保留此导出仅为兼容既有引用，勿在新代码中使用。
 */
export const PERMISSION_ONLY_GIRLFRIEND = 'PERMISSION_ONLY_GIRLFRIEND';

/**
 * 成员资格校验（群聊 / 活动共用）：认识及以上即可入群（status NOT IN ('stranger','closed')）。
 * - 陌生人（stranger）→ PERMISSION_NOT_ACQUAINTED（还没认识，不能同群）
 * - 已关闭（closed）→ COMPANION_CLOSED
 * - 其余状态（acquaintance/ambiguous/pursuing/girlfriend/cold/rejected）均放行。
 */
export function validateMemberStatuses(ids: number[]): { ok: true } | { ok: false; code: string; error: string } {
  for (const id of ids) {
    const row = dbGet<{ status: string }>('SELECT status FROM companions WHERE id = ?', asId(id));
    const status = row?.status ?? '';
    if (status === 'stranger') {
      return { ok: false, code: 'PERMISSION_NOT_ACQUAINTED', error: '还没认识的角色不能入群（先认识再说）' };
    }
    if (status === 'closed') {
      return { ok: false, code: 'COMPANION_CLOSED', error: '该角色已关闭，不能入群' };
    }
  }
  return { ok: true };
}

/** 建群：≥2 名【认识及以上】（见 validateMemberStatuses）；人数**无硬上限** */
export function createGroup(name: string, topic: string | null, memberIds: number[]): GroupOpResult {
  const nm = String(name ?? '').trim().slice(0, 30);
  if (!nm) return { ok: false, code: 'INVALID_INPUT', error: '群名不能为空' };
  const ids = uniqueIds(memberIds);
  if (ids.length < GROUP_MIN_MEMBERS) {
    return { ok: false, code: 'INVALID_INPUT', error: `群聊至少需要 ${GROUP_MIN_MEMBERS} 名已晋升女友` };
  }
  const v = validateNewMembers(ids);
  if (!v.ok) return { ok: false, code: v.code, error: v.error };

  const now = nowIso();
  const gid = Number(
    dbRun(
      'INSERT INTO groups (user_id, name, topic, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      DEFAULT_USER_ID,
      nm,
      topic ? String(topic).slice(0, 60) : null,
      'active',
      now,
      now
    ).lastInsertRowid
  );
  for (const id of ids) {
    dbRun('INSERT OR IGNORE INTO group_members (group_id, companion_id, joined_at) VALUES (?, ?, ?)', gid, id, now);
  }
  const group = getGroup(gid);
  return group ? { ok: true, group } : { ok: false, code: 'DB_ERROR', error: '建群失败' };
}

export interface UpdateGroupPatch {
  name?: string;
  topic?: string | null;
  add?: number[];
  remove?: number[];
}

/** 改群名 / 话题 / 增删成员（PATCH）。成员总数下限为 2，**无上限**；新增者必须是已晋升女友。 */
export function updateGroup(groupId: number, patch: UpdateGroupPatch): GroupOpResult {
  const gid = asId(groupId);
  const group = getGroup(gid);
  if (!group) return { ok: false, code: 'GROUP_NOT_FOUND', error: '群不存在' };

  const current = listMemberIds(gid);
  const currentSet = new Set(current);
  const toRemove = uniqueIds(patch.remove ?? []).filter((id) => currentSet.has(id));
  const removeSet = new Set(toRemove);
  const remaining = current.filter((id) => !removeSet.has(id));
  const toAdd = uniqueIds(patch.add ?? []).filter((id) => !currentSet.has(id) && !removeSet.has(id));

  const total = remaining.length + toAdd.length;
  if (total < GROUP_MIN_MEMBERS) {
    return { ok: false, code: 'INVALID_INPUT', error: `群聊至少保留 ${GROUP_MIN_MEMBERS} 名成员` };
  }
  if (toAdd.length) {
    const v = validateNewMembers(toAdd);
    if (!v.ok) return { ok: false, code: v.code, error: v.error };
  }

  const now = nowIso();
  tx(() => {
    if (patch.name !== undefined) {
      const nm = String(patch.name).trim().slice(0, 30);
      if (nm) dbRun('UPDATE groups SET name = ?, updated_at = ? WHERE id = ?', nm, now, gid);
    }
    if (patch.topic !== undefined) {
      dbRun(
        'UPDATE groups SET topic = ?, updated_at = ? WHERE id = ?',
        patch.topic ? String(patch.topic).slice(0, 60) : null,
        now,
        gid
      );
    }
    for (const id of toAdd) {
      dbRun('INSERT OR IGNORE INTO group_members (group_id, companion_id, joined_at) VALUES (?, ?, ?)', gid, id, now);
    }
    for (const id of toRemove) {
      dbRun('DELETE FROM group_members WHERE group_id = ? AND companion_id = ?', gid, id);
    }
    dbRun('UPDATE groups SET updated_at = ? WHERE id = ?', now, gid);
  });

  return { ok: true, group: getGroup(gid) ?? undefined };
}

/** 解散群（连同成员/消息/run 一并清除） */
export function deleteGroup(groupId: number): { ok: boolean; code?: string; error?: string } {
  const gid = asId(groupId);
  const group = getGroup(gid);
  if (!group) return { ok: false, code: 'GROUP_NOT_FOUND', error: '群不存在' };
  tx(() => {
    dbRun('DELETE FROM group_messages WHERE group_id = ?', gid);
    dbRun('DELETE FROM group_runs WHERE group_id = ?', gid);
    dbRun('DELETE FROM group_members WHERE group_id = ?', gid);
    dbRun('DELETE FROM groups WHERE id = ?', gid);
  });
  return { ok: true };
}

/** 中止当前 run（用户点「停止」）：status='cancelled'，随后 planSpeakers 返回空即停止。 */
export function abort(groupId: number): { ok: boolean; code?: string; error?: string; run: GroupRunRow | null } {
  const gid = asId(groupId);
  const group = getGroup(gid);
  if (!group) return { ok: false, code: 'GROUP_NOT_FOUND', error: '群不存在', run: null };
  const run = getCurrentRun(gid);
  if (run) cancelRun(Number(run.id), 'user_abort');
  return { ok: true, run: run ? getRunById(Number(run.id)) : null };
}

/** 开启一个新 run（「继续」/首条消息）。已有 running 的 run 则原样返回。 */
export function startRun(groupId: number, maxRounds = GROUP_MAX_ROUNDS): GroupRunRow | null {
  const gid = asId(groupId);
  if (!getGroup(gid)) return null;
  return getCurrentRun(gid) ?? createRun(gid, { maxRounds });
}
