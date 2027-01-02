import { dbGet } from './db';
import { clamp } from './utils';
import { getRelation } from './companion-relations';
import { readRecentSpeakers, readSpokeCounts } from './group-run';
import type { GroupRunRow } from './types';

/* ------------------------------------------------------------------ */
/* 常量                                                                */
/* ------------------------------------------------------------------ */
/**
 * 群成员【软上限】——仅用于 prompt/UI 的提示与预算控制，**不再阻塞任何人**。
 * 产品要求：女友数量 / 群成员数 / 活动参与人数均无硬上限。
 */
export const GROUP_SOFT_MEMBER_LIMIT = 30;
/**
 * @deprecated 旧名（原名是 6 的【硬上限】，会拒绝建群/加人）。硬上限已废弃：
 * 保留此导出仅为兼容既有引用（如 api 层 `max: GROUP_MAX_MEMBERS` 展示），
 * 现语义 = {@link GROUP_SOFT_MEMBER_LIMIT}（软上限，不阻塞）。
 */
export const GROUP_MAX_MEMBERS = GROUP_SOFT_MEMBER_LIMIT;
/** 群成员下限（群聊至少两人） */
export const GROUP_MIN_MEMBERS = 2;
/**
 * 群聊 prompt 中最多展开【完整公开角色卡】的成员数。
 * 人数超过此值时，其余成员只以名单形式出现（`群成员还有：…`）——**纯上下文裁剪，不阻塞任何人参与**。
 */
export const GROUP_PROMPT_CARD_LIMIT = 12;
/** reaction 代替发言的概率 */
export const REACTION_CHANCE = 0.25;
/** 单次用户发言后，最多推进的「轮」数（每轮选 1–2 人 → 支撑"AI 互聊 2–4 句"） */
export const MAX_ROUNDS_PER_TURN = 3;
/** 单次用户发言后，最多产生的 AI 正式发言（LLM 调用）条数 */
export const MAX_UTTERANCES_PER_TURN = 4;
/** 单个 run 的 LLM 调用上限（防止上下文成本失控） */
export const MAX_LLM_CALLS_PER_RUN = 40;
/** 每次群发言的 LLM 调用超时（毫秒） */
export const GROUP_CALL_TIMEOUT_MS = 30000;
/** 群发言的 maxTokens */
export const GROUP_MAX_TOKENS = 300;

/* ------------------------------------------------------------------ */
/* 自由发言模型（planBeat）的规则常量                                   */
/* ------------------------------------------------------------------ */
/** 每名成员每个「拍」的基础开口概率（temperature 可整体缩放） */
const BEAT_BASE_P = 0.45;
/** 名字被最近一条消息（话题）点到 → 更想接话 */
const BEAT_TOPIC_MENTION_BOOST = 2.2;
/** 刚发过言（最近 1 条内）→ 明显收敛 */
const BEAT_JUST_SPOKE_DECAY = 0.25;
/** 很久没发言（最近 members.length*2 条里都没出现）→ 想补位 */
const BEAT_NEW_FACE_BOOST = 1.5;
/** 与上一位发言者关系好（value>0）→ 更可能接话 */
const BEAT_RELATION_GOOD_BOOST = 1.3;
/** 与上一位发言者关系差（value<0）→ 更可能沉默 */
const BEAT_RELATION_BAD_DECAY = 0.7;
/** 上一拍冷场 → 本拍升温 */
const BEAT_SILENT_BOOST = 1.6;
/** 单个「拍」最多几人开口（@ 强制者不受此上限约束） */
export const GROUP_BEAT_MAX_SPEAKERS = 3;
/** 连续多少拍为空 → 本轮自然结束（不空跑 LLM） */
export const MAX_SILENT_BEATS = 2;

/** reaction 用的 emoji 池 */
export const REACTION_EMOJIS = ['👍', '😄', '😂', '🤔', '👀', '😮', '🙌', '😊', '👏', '🤭', '😅', '🥺'];

/**
 * 群聊中用户的显示标签。
 * ★隐私选择★：群聊里一律以「我」称呼用户，绝不加载/注入用户的真实姓名与画像
 * （对齐架构 §3.4 的上下文示例「…以及「我」（用户）」，也是隐私红线的一部分）。
 */
export const GROUP_USER_LABEL = '我';

/**
 * 群聊自然收尾词（集中定义于此，对齐架构 §7）。
 * 命中即结束本 run（含用户消息与 AI 发言）。
 */
export const END_PHRASES = [
  '再见',
  '拜拜',
  '88',
  '晚安',
  '困了',
  '我先睡了',
  '睡了',
  '不聊了',
  '下线',
  '先走',
  '溜了',
  '撤了',
  '先忙',
  '改天聊',
];

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */
export function asId(v: unknown): number {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** 去重 + 只保留正整数，保持出现顺序 */
export function uniqueIds(ids: unknown[]): number[] {
  const seen = new Set<number>();
  const out: number[] = [];
  for (const raw of ids) {
    const id = asId(raw);
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ------------------------------------------------------------------ */
/* 收尾判定                                                            */
/* ------------------------------------------------------------------ */
/**
 * 需要收紧边界的收尾词（其余按子串匹配）。
 * - '88'：只在整个句子就是 8 的连写时才算，避免「这件衣服 88 块」把群聊判死；
 * - '先忙'：不允许后面跟「完」——「我先忙完这阵再陪你」是继续聊，不是收尾。
 */
const END_PHRASE_PATTERNS: Record<string, RegExp> = {
  '88': /^8{2,}[~～!！。.…]*$/,
  // 「先忙」「先走」只有收句语气（了/啦/…/句末）才算收尾：
  // 「我先忙完这阵再陪你」「我先走到地铁站」都是继续聊
  先忙: /先忙(?=$|[了啦哈啊哦呀咯~～。！!…，,])/,
  先走: /先走(?=$|[了啦哈啊哦呀咯~～。！!…，,])/,
};

/** 文本是否命中收尾词 */
export function hitsEndPhrase(text: string): boolean {
  const t = String(text ?? '').trim();
  if (!t) return false;
  return END_PHRASES.some((p) => {
    const re = END_PHRASE_PATTERNS[p];
    return re ? re.test(t) : t.includes(p);
  });
}

/** 该 run 是否应当自然结束（命中收尾词 或 达到轮数上限） */
export function shouldEnd(run: GroupRunRow, text: string): boolean {
  return hitsEndPhrase(text) || Number(run.round) >= Number(run.max_rounds);
}

/* ------------------------------------------------------------------ */
/* 发言者调度（纯函数 + 可注入 RNG）                                     */
/* ------------------------------------------------------------------ */
/** 由 recent_speakers 求某人在尾部连续出现的次数（禁三连击依据） */
function consecutiveStreak(recent: number[], id: number): number {
  let n = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    if (recent[i] === id) n++;
    else break;
  }
  return n;
}

/** 平衡选择：优先取 spoke_counts 最小者；同分时用 rng 选（轮转场景传 () => 0 即取最靠前者） */
function pickByBalance(pool: number[], counts: Record<number, number>, rng: () => number): number | null {
  if (!pool.length) return null;
  let min = Infinity;
  for (const id of pool) min = Math.min(min, counts[id] ?? 0);
  const ties = pool.filter((id) => (counts[id] ?? 0) === min);
  if (!ties.length) return null;
  const idx = Math.min(ties.length - 1, Math.max(0, Math.floor(rng() * ties.length)));
  return ties[idx] ?? ties[0] ?? null;
}

export interface PlanSpeakersOptions {
  /** 注入的 RNG（返回 [0,1)），便于单测确定性复现 */
  rng: () => number;
  /** @ 提及的 companion id（强制优先） */
  mentions?: number[];
  /** 单轮最多选几人（默认 2） */
  maxSpeakers?: number;
}

/**
 * 发言调度（纯函数，不读写数据库 —— 调度状态由调用方从 run 解析后传入 run 行）：
 *   ① 被 @ 提及者【全部】发言（强制；但过滤掉会触发"三连击"的人）；
 *   ② 否则「上次未发言者」轮转（用 recent_speakers：取最近一轮窗口内未出现者，发言次数最少者优先）；
 *   ③ 否则随机 1–2 人（spoke_counts 平衡，避免抢话）。
 * 返回值：本轮的发言者 id 数组（有序）；无可用发言者时返回空数组。
 *
 * @deprecated 旧的「一人发言 → 全员指派应答」模型。群聊引擎 `runGroupTurn` 已改用
 * {@link planBeat}（情境驱动的自由发挥：谁想接话谁接、可 0 人开口）。此函数**保留导出**
 * 仅为过渡期兼容（部分调用方/测试仍在用）；新代码请使用 `planBeat`。
 */
export function planSpeakers(run: GroupRunRow | null, members: number[], opts: PlanSpeakersOptions): number[] {
  const rng = opts.rng;
  const uniqueMembers = uniqueIds(members);
  if (!uniqueMembers.length) return [];

  const memberSet = new Set(uniqueMembers);
  const maxSpeakers = clamp(Math.trunc(Number(opts.maxSpeakers ?? 2)) || 2, 1, 3);
  const recent = readRecentSpeakers(run);
  // 再说一条就会"三连击"（尾部已连续 2 次）→ 本轮禁选
  const blocked = (id: number) => consecutiveStreak(recent, id) >= 2;

  // ① @ 提及者（强制全部发言，但过滤掉会三连击的人）
  const mentioned = uniqueIds(opts.mentions ?? []).filter((id) => memberSet.has(id) && !blocked(id));
  if (mentioned.length) return mentioned.slice(0, uniqueMembers.length);

  const counts = readSpokeCounts(run);

  // ② 未发言者轮转：最近一轮窗口（长度=成员数）内未出现者
  const window = recent.slice(-uniqueMembers.length);
  const windowSet = new Set(window);
  const unspoken = uniqueMembers.filter((id) => !windowSet.has(id) && !blocked(id));
  if (unspoken.length) {
    // 轮转取确定性：发言次数最少者优先，同分按成员顺序（rng=() => 0 取最靠前者）
    const picked = pickByBalance(unspoken, counts, () => 0);
    return picked ? [picked] : [];
  }

  // ③ 随机 1–2 人（平衡）
  const candidates = uniqueMembers.filter((id) => !blocked(id));
  if (!candidates.length) return [];
  const count = clamp(1 + Math.floor(rng() * 2), 1, Math.min(maxSpeakers, candidates.length));
  const chosen: number[] = [];
  const pool = [...candidates];
  for (let i = 0; i < count; i++) {
    const pick = pickByBalance(pool, counts, rng);
    if (pick == null) break;
    chosen.push(pick);
    const idx = pool.indexOf(pick);
    if (idx >= 0) pool.splice(idx, 1);
  }
  return chosen;
}

/* ------------------------------------------------------------------ */
/* 自由发言模型（planBeat · 情境驱动）                                  */
/* ------------------------------------------------------------------ */
export interface PlanBeatOptions {
  /** 注入的 RNG（返回 [0,1)），便于单测确定性复现 */
  rng: () => number;
  /** 被 @ 提及的 companion id（强制发言，不受概率影响） */
  mentions?: number[];
  /** 整体温度：>1 更活跃、<1 更沉默（默认 1.0，作用于基础概率） */
  temperature?: number;
  /** 本拍最多几人开口（@ 强制者不受此上限约束；默认 GROUP_BEAT_MAX_SPEAKERS） */
  maxSpeakers?: number;
  /** 上一拍是否冷场（0 人开口）→ 本拍整体升温 */
  prevSilent?: boolean;
  /** 最近一条消息文本（用于判断"自己的名字被话题点到"） */
  lastText?: string | null;
  /** 关系取值注入（默认读 companion_relations.value，规范序）；便于单测 */
  relationValue?: (id: number, other: number) => number;
  /** 逐成员权重乘数（默认 1）。用于「主导者优先」场景（如线下约会聚焦对象 ×3.5），
   *  注意这是**加权而非独占**——其他人仍有概率开口，符合"各说各话"。 */
  boost?: Record<number, number>;
}

/**
 * 「一拍」的发言人集合（纯函数 + 可注入 RNG，允许返回**空数组**）。
 *
 * 这是取代「一人发言 → 全员指派应答」的**情境驱动自由发挥**模型：每名成员**独立**判定
 * 是否开口，谁想接话谁接、可以没人接（冷场）、也可以几个人陆续聊起来（AI 互聊）。
 *
 * 规则（最终实现）：
 *   基础概率 base = 0.45 × temperature（默认 1.0）
 *   ├─ 被 @ 提及                        → p = 1（强制；但若会三连击则被硬不变量剔除）
 *   ├─ 名字出现在最近一条消息文本里     → ×2.2（被话题点名）
 *   ├─ 尾部已连续 2 条同一人（三连击）  → p = 0（**硬不变量，不得突破**）
 *   ├─ 刚发过言（最近 1 条内）          → ×0.25
 *   ├─ 很久没发言（最近 members.length*2 条里都没出现）→ ×1.5
 *   ├─ 与上一位发言者关系好（value>0）  → ×1.3；关系差（value<0）→ ×0.7
 *   └─ 上一拍冷场                       → ×1.6（冷场后升温，避免一直没人说话）
 *   每拍最多 maxSpeakers 人（默认 3，避免刷屏）；@ 强制者不计入该上限。
 *
 * 返回值：本拍发言者 id（按成员顺序，稳定有序）；可以为空。
 */
export function planBeat(run: GroupRunRow | null, members: number[], opts: PlanBeatOptions): number[] {
  const rng = opts.rng;
  const uniqueMembers = uniqueIds(members);
  if (!uniqueMembers.length) return [];

  const memberSet = new Set(uniqueMembers);
  const recent = readRecentSpeakers(run);
  const temperature = Number.isFinite(Number(opts.temperature)) ? Number(opts.temperature) : 1.0;
  const base = clamp(BEAT_BASE_P * temperature, 0, 1);
  const maxSpeakers = clamp(
    Math.trunc(Number(opts.maxSpeakers ?? GROUP_BEAT_MAX_SPEAKERS)) || GROUP_BEAT_MAX_SPEAKERS,
    1,
    500
  );

  const mentionSet = new Set(uniqueIds(opts.mentions ?? []).filter((id) => memberSet.has(id)));
  const lastText = String(opts.lastText ?? '');
  const prevSpeaker = recent.slice(-1)[0] ?? null;
  const recentWindow = recent.slice(-(uniqueMembers.length * 2));
  const relationValue =
    opts.relationValue ??
    ((id: number, other: number): number => {
      try {
        return Number(getRelation(id, other)?.value ?? 0);
      } catch {
        return 0;
      }
    });

  // 硬不变量：再说一条就会"三连击"（尾部已连续 2 次）→ 本拍禁开口（@ 也不例外）
  const blocked = (id: number): boolean => consecutiveStreak(recent, id) >= 2;

  // ① @ 强制（过滤掉会三连击者）——不受概率与 maxSpeakers 约束
  const forced = uniqueIds(opts.mentions ?? []).filter((id) => memberSet.has(id) && !blocked(id));

  // ② 其余成员各自独立判定
  const probabilistic: number[] = [];
  for (const id of uniqueMembers) {
    if (blocked(id)) continue;
    if (mentionSet.has(id)) continue; // 已在 forced 中（@ 强制）
    let p = base;
    const boost = Number(opts.boost?.[id]);
    if (Number.isFinite(boost) && boost > 0) p *= boost; // 逐成员加权（如线下焦点优先）
    const name = companionName(id);
    if (name && lastText.includes(name)) p *= BEAT_TOPIC_MENTION_BOOST;
    if (recent.length && recent[recent.length - 1] === id) p *= BEAT_JUST_SPOKE_DECAY;
    else if (recent.length && !recentWindow.includes(id)) p *= BEAT_NEW_FACE_BOOST;
    if (prevSpeaker && prevSpeaker !== id) {
      const v = relationValue(id, prevSpeaker);
      if (v > 0) p *= BEAT_RELATION_GOOD_BOOST;
      else if (v < 0) p *= BEAT_RELATION_BAD_DECAY;
    }
    if (opts.prevSilent) p *= BEAT_SILENT_BOOST;
    p = clamp(p, 0, 1);
    // 仅在概率为"模糊区间"时消耗 RNG（p>=1 必开口、p<=0 必沉默，都短路）
    if (p >= 1 || (p > 0 && rng() < p)) probabilistic.push(id);
  }

  const room = Math.max(0, maxSpeakers - forced.length);
  const chosen = probabilistic.slice(0, room);
  return uniqueMembers.filter((id) => forced.includes(id) || chosen.includes(id));
}

/** reaction 是否发生（概率 REACTION_CHANCE） */
export function maybeReact(rng: () => number, chance = REACTION_CHANCE): boolean {
  return rng() < clamp(chance, 0, 1);
}

/** 从 emoji 池随机取一个 reaction */
export function pickReactionEmoji(rng: () => number): string {
  const idx = Math.min(REACTION_EMOJIS.length - 1, Math.max(0, Math.floor(rng() * REACTION_EMOJIS.length)));
  return REACTION_EMOJIS[idx] ?? REACTION_EMOJIS[0]!;
}

/** 从 clean 文本中清洗出发言内容（去角色名前缀 / 引号 / 代码块，限 1-2 句） */
export function cleanGroupReply(text: string, speakerName: string): string {
  let t = String(text ?? '').trim();
  if (!t) return '';
  t = t.replace(/```[\s\S]*?```/g, ' ').trim();
  const name = String(speakerName ?? '').trim();
  if (name) {
    const re = new RegExp(`^\\s*(?:\\[|【)?\\s*${escapeRegExp(name)}\\s*(?:\\]|】)?\\s*[:：]\\s*`);
    t = t.replace(re, '');
  }
  t = t.replace(/^[\s"'“”‘’「」『』]+|[\s"'“”‘’「」『』]+$/g, '').trim();
  const lines = t
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  t = lines.slice(0, 2).join(' ');
  if (t.length > 200) t = t.slice(0, 200);
  return t.trim();
}

export function companionName(id: number): string {
  const row = dbGet<{ name: string }>('SELECT name FROM companions WHERE id = ?', asId(id));
  const name = row?.name ? String(row.name).trim() : '';
  return name || `角色${asId(id)}`;
}
