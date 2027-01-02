import { preferences } from './companion-cues';
import { dbGet } from './db';
import { clamp, safeJson } from './utils';
import type { ChatMessage } from './llm';
import { withCompanion } from './companion-context';
import { memoriesByType } from './memory';
import { buildGroupSystemPrompt, type GroupPublicCard } from './prompts';
import type { GroupMessageRow } from './types';
import { companionName, GROUP_PROMPT_CARD_LIMIT, GROUP_USER_LABEL, asId, uniqueIds } from './group-plan';

/** 从文本里解析 @ 提及（匹配群成员显示名） */
export function parseMentions(text: string, members: number[]): number[] {
  const t = String(text ?? '');
  if (!t) return [];
  const found: number[] = [];
  for (const id of uniqueIds(members)) {
    const name = companionName(id);
    if (name && t.includes('@' + name)) found.push(id);
  }
  return found;
}

/* ------------------------------------------------------------------ */
/* 公开角色卡（★只取 companions 公开字段，绝不触碰私密记忆/画像★）        */
/* ------------------------------------------------------------------ */

/**
 * 读取一名伴侣的【公开】角色卡。
 * ★只 SELECT companions 的 name/identity/personality_tags/intro 四列★
 * —— 不查 personas.self_story、不查 memories、不查 messages、不查 settings.user_profile。
 */
function publicCardOf(id: number): GroupPublicCard {
  const row =
    dbGet<{ name: string; identity: string | null; personality_tags: string | null; intro: string | null }>(
      'SELECT name, identity, personality_tags, intro FROM companions WHERE id = ?',
      asId(id)
    ) ?? null;
  const name = row?.name ? String(row.name).trim() : `角色${asId(id)}`;
  let tags: string[] = [];
  if (row?.personality_tags) {
    const v = safeJson<unknown>(row.personality_tags, []);
    if (Array.isArray(v)) tags = v.map((x) => String(x)).slice(0, 8);
  }
  return { name: name || `角色${asId(id)}`, identity: row?.identity ?? null, personalityTags: tags, intro: row?.intro ?? null };
}

/* ------------------------------------------------------------------ */
/* buildGroupPrompt（★隐私红线★）                                       */
/* ------------------------------------------------------------------ */
/**
 * 当前发言者「自己」记得的事（她与用户的共同经历摘要）。
 *  ★隐私不变量（三条，缺一不可）：
 *   1. 只读**该发言者自己**作用域下的 memories（`withCompanion(speakerId)`）；
 *   2. 其他成员的任何数据（记忆/关系数值/私聊）绝不进入本 prompt；
 *   3. 群聊**只读不写**——不产生新记忆，避免把群聊内容混进各人的个人记忆库。
 *  用于「女友之间根据各自的记忆聊起来」：她说的是她和你的事，别人只听到她说出口的那句。
 *  v16：类型加入 'shared'（共域记忆，source_group_id 指向共处群）——她们能聊起「上次共处时…」；
 *  不变量依旧：只读该发言者自己的行（withCompanion 作用域），别人的记忆绝不进 prompt。 */
export function memoryLinesFor(speakerId: number, limit = 6, groupId?:number): string[] {
  try {
    return withCompanion(speakerId, () => {
      const rules=preferences();
      const scoped=groupId!==undefined&&!rules.shareWithGroups;
      // 真实写入的类型是 semantic/episodic/relationship（见 analysis-parse 的白名单）+ shared；
      // 'fact'/'preference' 是历史遗留类型，保留读取以兼容旧库里的存量记忆
      return memoriesByType(scoped?['shared']:['semantic', 'episodic', 'relationship', 'shared', 'fact', 'preference'], limit)
        .filter(m=>!scoped||m.source_group_id===groupId)
        .filter(m=>!rules.hidden.some(r=>m.content.includes(r.word))&&(!rules.avoidName||!m.content.includes(rules.avoidName)))
        .map((m) => String(m.content || '').trim())
        .filter(Boolean)
        .map((s) => (s.length > 120 ? `${s.slice(0, 120)}…` : s));
    });
  } catch {
    return [];
  }
}

export interface BuildGroupPromptOptions {
  speakerId: number;
  memberIds: number[];
  history: GroupMessageRow[];
  topic?: string | null;
  userName?: string;
  maxHistory?: number;
  /** 本拍被 @ 的成员（角色卡裁剪优先级最高；可选） */
  mentionIds?: number[];
  /** 最近发言者 id（角色卡裁剪优先级；可选） */
  recentSpeakerIds?: number[];
  /**
   * **当前发言者自己**记得的事（她与用户的共同经历摘要）。
   * ★隐私不变量：只允许传该发言者自己作用域下的记忆——其他人的记忆/关系数值
   * 绝不进入 prompt。群聊只读不写（不产生新记忆，避免把群聊内容混进个人记忆库）。
   */
  speakerMemories?: string[];
}

/**
 * 选择「哪些成员展开完整公开角色卡」——人数很多时做**纯上下文裁剪**（不阻塞任何人参与）：
 * 优先级：当前发言人 → 被 @ 的 → 最近发言的（新→旧）→ 名字出现在话题里的 → 其余按成员顺序。
 * 取前 `limit`（默认 {@link GROUP_PROMPT_CARD_LIMIT}）名为「完整角色卡」，其余进「仅列名」。
 */
export function selectPromptMembers(input: {
  memberIds: number[];
  speakerId: number;
  mentionIds?: number[];
  recentSpeakerIds?: number[];
  topic?: string | null;
  limit?: number;
}): { cardIds: number[]; nameOnlyIds: number[] } {
  const members = uniqueIds(input.memberIds);
  const memberSet = new Set(members);
  const limit = clamp(
    Math.trunc(Number(input.limit ?? GROUP_PROMPT_CARD_LIMIT)) || GROUP_PROMPT_CARD_LIMIT,
    1,
    1000
  );
  const ordered: number[] = [];
  const push = (id: number): void => {
    if (id && memberSet.has(id) && !ordered.includes(id)) ordered.push(id);
  };
  push(input.speakerId); // ① 当前发言人（必须完整）
  for (const id of uniqueIds(input.mentionIds ?? [])) push(id); // ② 被 @ 的
  for (const id of uniqueIds(input.recentSpeakerIds ?? []).reverse()) push(id); // ③ 最近发言的（新→旧）
  const topic = String(input.topic ?? '');
  if (topic) {
    for (const id of members) if (topic.includes(companionName(id))) push(id); // ④ 名字出现在话题里
  }
  for (const id of members) push(id); // ⑤ 其余按成员顺序
  const cardIds = ordered.slice(0, limit);
  const cardSet = new Set(cardIds);
  return { cardIds, nameOnlyIds: members.filter((id) => !cardSet.has(id)) };
}

/** 把一条群内历史格式化成一行（reaction 显示为（emoji）） */
export function formatHistoryLine(m: GroupMessageRow): string {
  const who = m.speaker_name || (m.speaker_type === 'user' ? '你' : '系统');
  if (m.speaker_type === 'system') return `— ${m.content}`;
  if (m.speaker_type === 'reaction' || m.reaction) return `${who}：（${m.reaction || m.content}）`;
  return `${who}：${m.content}`;
}

/**
 * 组装群聊的完整 messages（投给同一个 chat()）。
 * 只使用 companions 公开角色卡 + group_messages 群内历史；
 * 群内历史【只】来自 group_messages（各角色私聊 messages 不得进入群上下文）。
 * 人数很多时，仅对优先的至多 {@link GROUP_PROMPT_CARD_LIMIT} 名成员展开完整角色卡，
 * 其余成员只以名单形式出现（`群成员还有：…`）——纯裁剪，不阻塞参与。
 */
export function buildGroupPrompt(opts: BuildGroupPromptOptions): ChatMessage[] {
  const speakerCard = publicCardOf(opts.speakerId);
  const memberIds = uniqueIds(opts.memberIds);
  const { cardIds, nameOnlyIds } = selectPromptMembers({
    memberIds,
    speakerId: opts.speakerId,
    mentionIds: opts.mentionIds,
    recentSpeakerIds: opts.recentSpeakerIds,
    topic: opts.topic ?? null,
  });
  const cards = cardIds.map((id) => publicCardOf(id));

  const sys = buildGroupSystemPrompt({
    speakerName: speakerCard.name,
    memberNames: memberIds.map((id) => companionName(id)),
    topic: opts.topic ?? null,
    cards,
    nameOnlyMembers: nameOnlyIds.map((id) => companionName(id)),
    userName: opts.userName ?? GROUP_USER_LABEL,
    speakerMemories: opts.speakerMemories,
  });

  const history = opts.history.slice(-(opts.maxHistory ?? 16));
  const lines = history.map((m) => formatHistoryLine(m));
  const userMsg = [
    history.length ? `【群内历史】\n${lines.join('\n')}` : '【群内历史】（暂无）',
    '',
    `（现在请你以「${speakerCard.name}」的身份，只说出 ta 这一刻要说的一句话：1-2 句、口语、不带角色名前缀。）`,
  ].join('\n');

  return [
    { role: 'system', content: sys },
    { role: 'user', content: userMsg },
  ];
}
