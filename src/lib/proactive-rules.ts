export type ProactiveKind = 'greeting' | 'memory' | 'event' | 'relationship_talk' | 'stage_confirm' | 'ritual' | 'miss' | 'event_end' | 'reminder';
/* ================================================================== */
/* 主动消息资格判定（纯逻辑：给定状态 + 时间 → 各类型独立判定）           */
/* 各类型有自己的触发条件与最小间隔，不再让所有类型共享同一个全局 gap。   */
/* ================================================================== */
export interface ProactiveState {
  /** 当前时刻（由调用方传入，便于测试） */
  now: Date;
  /** 手动触发：跳过静默 / 间隔 / 额度限制（仍保留各类型的语义条件） */
  force: boolean;
  // 关系 / 心理
  stage: number;
  unresolvedTension: number;
  pendingStageConfirm: boolean;
  pendingRelationshipTalk: boolean;
  missingUser: number;
  loneliness: number;
  // 时间 / 频率
  hasLastInteraction: boolean;
  hoursSinceLastMessage: number;
  hoursSinceLastProactive: number;
  todayCount: number;
  perDay: number;
  baseMinGapHours: number;
  unanswered: number;
  /** 温柔收敛：低回应率时最小间隔的放大系数（缺省 1，不影响旧行为） */
  gapScale?: number;
  /** 温柔收敛：低回应率时扣减的每日额度（缺省 0） */
  budgetPenalty?: number;
  // 开关 / 场景
  frequencyOff: boolean;
  dnd: boolean;
  quiet: boolean;
  offline: boolean;
  offlineRecent: boolean;
  busy: boolean;
  // 仪式 / 特殊日子
  ritualSlot: 'morning' | 'night' | null;
  eventToday: boolean;
  /** 用于"要不要发 memory 类"的随机数（0~1） */
  random: number;
}

export interface KindEligibility {
  eligible: boolean;
  reason: string;
}

interface KindRule {
  /** 距上次"主动消息"的最小间隔（小时） */
  minGapHours: number;
  /** 是否再叠加全局频率的 minGap（baseMinGapHours） */
  usesGlobalGap: boolean;
  /** 距上次聊天的最小间隔（小时） */
  minChatGapHours: number;
  /** 是否消耗每日额度 */
  usesDailyBudget: boolean;
  /** 与间隔无关的语义触发条件 */
  wants: (st: ProactiveState) => boolean;
}

/** 各类型的独立规则（event_end 由 tickProactive 的独立路径处理，不参与这里的择优） */
export const PROACTIVE_RULES: Record<ProactiveKind, KindRule> = {
  greeting: { minGapHours: 0, usesGlobalGap: true, minChatGapHours: 6, usesDailyBudget: true, wants: () => true },
  memory: { minGapHours: 0, usesGlobalGap: true, minChatGapHours: 6, usesDailyBudget: true, wants: (st) => st.random < 0.45 },
  event: { minGapHours: 0, usesGlobalGap: true, minChatGapHours: 3, usesDailyBudget: true, wants: (st) => st.eventToday },
  ritual: {
    minGapHours: 0,
    usesGlobalGap: false,
    minChatGapHours: 6,
    usesDailyBudget: false,
    // 仪式不受每日额度与最小间隔限制，但同样不能在"等他确认关系/当天有特殊日子"时抢占
    wants: (st) => !st.force && st.ritualSlot !== null && !st.pendingStageConfirm && !st.eventToday,
  },
  relationship_talk: {
    minGapHours: 24,
    usesGlobalGap: false,
    minChatGapHours: 6,
    usesDailyBudget: true,
    wants: (st) => st.pendingRelationshipTalk || st.unresolvedTension > 50,
  },
  // 关系确认一旦触发会一直挂着，直到被回应；用 24h 抑制"一天内反复确认"，又不至于拖太久
  stage_confirm: { minGapHours: 24, usesGlobalGap: false, minChatGapHours: 6, usesDailyBudget: true, wants: (st) => st.pendingStageConfirm },
  miss: { minGapHours: 12, usesGlobalGap: false, minChatGapHours: 6, usesDailyBudget: true, wants: (st) => st.missingUser > 70 || st.loneliness > 65 },
  event_end: { minGapHours: 0, usesGlobalGap: false, minChatGapHours: 0, usesDailyBudget: false, wants: () => false },
  // 提醒由 reminders.tickReminders 的独立路径处理（只发出他明确交代过的那条），不参与这里的择优
  reminder: { minGapHours: 1e9, usesGlobalGap: false, minChatGapHours: 1e9, usesDailyBudget: false, wants: () => false },
};

/** 择优顺序（对应 tickProactive 里的 if-else 优先级） */
export const PROACTIVE_KIND_ORDER: ProactiveKind[] = [
  'stage_confirm',
  'event',
  'ritual',
  'relationship_talk',
  'miss',
  'memory',
  'greeting',
];

export const ALL_PROACTIVE_KINDS: ProactiveKind[] = [
  'greeting',
  'memory',
  'event',
  'relationship_talk',
  'stage_confirm',
  'ritual',
  'miss',
  'event_end',
];

/** 该类型当前是否满足自己的条件与最小间隔（纯逻辑） */
export function evaluateProactiveKind(kind: ProactiveKind, st: ProactiveState): KindEligibility {
  const rule = PROACTIVE_RULES[kind];
  if (!rule.wants(st)) return { eligible: false, reason: '不满足该类型的触发条件' };
  if (st.force) return { eligible: true, reason: '' };
  // 温柔收敛（低回应率）：放宽最小间隔 / 扣减每日额度；仪式与特殊日子（生日/纪念日）照常，不受影响
  const exempt = kind === 'ritual' || kind === 'event';
  const scale = !exempt && st.gapScale && st.gapScale > 1 ? st.gapScale : 1;
  const waitGap = Math.max(rule.minGapHours * scale, rule.usesGlobalGap ? st.baseMinGapHours * scale : 0);
  if (st.hoursSinceLastProactive < waitGap) {
    return { eligible: false, reason: `距上次主动才 ${st.hoursSinceLastProactive.toFixed(1)} 小时（需 ${waitGap}）` };
  }
  // 当天有特殊日子时，各类的"聊天间隔"门槛统一放宽到 3 小时（与原 needHours 口径一致）
  const chatGap = st.eventToday ? Math.min(rule.minChatGapHours, 3) : rule.minChatGapHours;
  if (st.hoursSinceLastMessage < chatGap) {
    return { eligible: false, reason: `上次聊天才 ${st.hoursSinceLastMessage.toFixed(1)} 小时前（需 ${chatGap}）` };
  }
  const budget = st.perDay - (!exempt ? st.budgetPenalty ?? 0 : 0);
  if (rule.usesDailyBudget && st.todayCount >= budget) {
    return { eligible: false, reason: `今天她已经主动 ${st.todayCount} 次了` };
  }
  return { eligible: true, reason: '' };
}

export interface ProactiveDecision {
  kind: ProactiveKind | null;
  reason: string;
  /** 每个类型的独立判定结果（便于测试逐条断言） */
  byKind: Record<ProactiveKind, KindEligibility>;
}

/** 综合全局约束（静默/开关/场景）与各类型独立条件，决定这一轮该发哪一种（纯逻辑） */
export function decideProactiveKind(st: ProactiveState): ProactiveDecision {
  const byKind = {} as Record<ProactiveKind, KindEligibility>;
  for (const k of ALL_PROACTIVE_KINDS) byKind[k] = { eligible: false, reason: '' };

  if (!st.force) {
    if (st.frequencyOff) return { kind: null, reason: '主动消息已关闭', byKind };
    if (st.dnd) return { kind: null, reason: '免打扰已开启', byKind };
    if (st.quiet) return { kind: null, reason: '现在是免打扰时段（夜间）', byKind };
    if (st.stage < 1) return { kind: null, reason: '关系还在初识期，她不会先开口', byKind };
    if (!st.hasLastInteraction) return { kind: null, reason: '你们还没聊过，等她先被搭话', byKind };
    if (st.busy) return { kind: null, reason: '她正忙着自己的事，先不打扰', byKind };
    if (st.offline && st.offlineRecent) return { kind: null, reason: '你们正在一起（线下相处），她不需要给你发消息', byKind };
    if (st.unanswered >= 2) return { kind: null, reason: '她已经主动过、你没回，她在等你先说话', byKind };
  }

  for (const k of PROACTIVE_KIND_ORDER) byKind[k] = evaluateProactiveKind(k, st);
  for (const k of PROACTIVE_KIND_ORDER) {
    if (byKind[k].eligible) return { kind: k, reason: '已发出主动消息', byKind };
  }
  return { kind: null, reason: '当前没有适合主动开口的时机', byKind };
}

/**
 * 纯函数（P1-44）：在候选记忆里挑出与"当下的事"（当前活动 / 今天经历 / 共享世界约定）最相关的。
 * 命中线索越多排越前；全不命中时保持原顺序（回退到现有选择）。
 */
export function pickWhyNowMemories<T extends { content: string }>(memories: T[], cues: string[], limit = 3): T[] {
  const cleaned = cues.map((c) => String(c || '').trim()).filter(Boolean);
  if (!cleaned.length) return memories.slice(0, limit);
  const grams = (s: string): Set<string> => {
    const set = new Set<string>();
    const t = s.replace(/\s+/g, '');
    for (let i = 0; i <= t.length - 2; i++) set.add(t.slice(i, i + 2));
    return set;
  };
  const cueGrams = cleaned.map(grams);
  const scored = memories.map((m, i) => {
    const mg = grams(String(m.content || ''));
    let hit = 0;
    for (const cg of cueGrams) {
      for (const g of cg) {
        if (mg.has(g)) {
          hit++;
          break;
        }
      }
    }
    return { m, hit, i };
  });
  scored.sort((a, b) => b.hit - a.hit || a.i - b.i);
  return scored.slice(0, limit).map((s) => s.m);
}
