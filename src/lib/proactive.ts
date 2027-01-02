import { claimVisit, conversationPolicy, dueVisit, paused } from './companion-cues';
import { boundaryIssue, policyHint } from './dialogue-policy';
import { decideProactiveKind, pickWhyNowMemories, type ProactiveKind, type ProactiveState } from './proactive-rules';
export * from './proactive-rules';
import {contactAllowed, inQuietHours} from './contact-policy';
// 主动消息：定时任务检查是否该由她先开口（不骚扰、有节制、引用记忆、符合阶段）
import { getSetting, getCounter, setCounter, bumpCounter, DEFAULT_USER_ID, dbGet, cRun, cGet, cAll, tx } from './db';
import { ck } from './companion-context';
import { hoursSince, localDateStr, localHour, minutesSince, nowIso, errMsg, truncate } from './utils';
import { chat } from './llm';
import { buildProactiveMessages, type ProactiveWhyNow } from './prompts';
import { retrieveMemories, formatMemoryBlock } from './memory';
import { getRelationshipState, agentName, userName } from './relationship';
import { saveAssistantMessage, recentActionPhrases, recentReplies } from './engine';
import { personalityMap } from './personality';
import { attachmentStyle } from './attachment';
import { humanizeReply } from './humanize';
import { ensureLife, advanceLife, getActivity, getPsychology, getSharedWorld, getActiveEvent, getExpiredEvent, eventLateWindowMinutes, settleExpiredEvent, listDailyEvents, type OngoingEventRow } from './life';
import { advanceIntimacy } from './intimacy';
import { maybeGenerateDailySummary } from './analysis';
import { fadeTension } from './conflict';
import { analyzeProactiveMessage } from './proactive-analysis';
import { enqueueQqDelivery } from './qq/outbox';


export interface ProactiveMessageRow {
  id: number;
  user_id: number;
  kind: string;
  content: string;
  message_id: number | null;
  created_at: string;
}

interface EventRow {
  id: number;
  user_id: number;
  title: string;
  event_date: string;
  repeat_yearly: number;
  kind: string;
  description: string | null;
  created_at: string;
}

/** 早安 / 晚安仪式：早 6-10 点、晚 21-23 点各最多一次（now 作为参数便于测试） */
function ritualSlotNow(now: Date = new Date()): 'morning' | 'night' | null {
  const hour = localHour(now);
  const slot: 'morning' | 'night' | null = hour >= 6 && hour < 10 ? 'morning' : hour >= 21 && hour < 23 ? 'night' : null;
  if (!slot) return null;
  const w = getSharedWorld();
  const hasRitual = (w.rituals || []).some((r: { content?: string; title?: string }) =>
    /早安|晚安|早上|睡前/.test(String(r.content || r.title || ''))
  );
  if (!hasRitual) return null;
  const today = localDateStr(now);
  const sent = cAll<{ created_at: string }>(
    "SELECT created_at FROM proactive_messages WHERE companion_id = ? AND kind = 'ritual' AND date(created_at, 'localtime') = ?",
    today
  );
  const sentHours = sent.map((s) => new Date(s.created_at).getHours());
  if (slot === 'morning' && sentHours.some((h) => h >= 6 && h < 12)) return null;
  if (slot === 'night' && sentHours.some((h) => h >= 20)) return null;
  return slot;
}

const FREQ_LIMITS: Record<string, { perDay: number; minGapHours: number }> = {
  off: { perDay: 0, minGapHours: 999 },
  low: { perDay: 1, minGapHours: 12 },
  medium: { perDay: 2, minGapHours: 6 },
  high: { perDay: 3, minGapHours: 3 },
};

function todayEvent(now: Date = new Date()): EventRow | null {
  const today = localDateStr(now);
  const md = today.slice(5); // MM-DD
  const rows = cAll<EventRow>(
    'SELECT * FROM events WHERE companion_id = ? ORDER BY event_date ASC'
  );
  for (const e of rows) {
    const d = String(e.event_date || '');
    if (d === today) return e;
    if (Number(e.repeat_yearly) === 1 && d.slice(5) === md) return e;
  }
  return null;
}

/** 最后一次用户消息之后是否有她的"主动搭话"没被回应（含日常事件） */
function unansweredProactiveCount(): number {
  const rows = cAll<{ message_id: number | null }>(
    "SELECT message_id FROM proactive_messages WHERE companion_id = ? ORDER BY id DESC LIMIT 3"
  );
  let count = 0;
  for (const p of rows) {
    const mid = Number(p.message_id || 0);
    if (!mid) {
      count++;
      continue;
    }
    const replied = cGet<{ c: number }>(
      "SELECT COUNT(*) AS c FROM messages WHERE companion_id = ? AND id > ? AND role = 'user'",
      mid
    );
    if (Number(replied?.c || 0) > 0) break;
    count++;
  }
  return count;
}

/* ================================================================== */
/* 回应率（她懂得分寸）：记得自己主动后他有没有回，长期不回就温柔收敛     */
/* —— 只自然收敛、不惩罚、不撒娇式讨债，更绝不因此完全停发。            */
/* ================================================================== */
/** 判定窗口：主动消息发出满 12 小时才计入样本（避免"刚发出就判死"） */
export const PROACTIVE_RESPONSE_MATURITY_HOURS = 12;
/** counters 里存放平滑后回应率的键 */
const RESPONSE_RATE_KEY = 'proactive_response_rate';
/** 低回应率阈值：低于它 → 温柔收敛 */
const LOW_RESPONSE_RATE = 0.3;
/** 样本不足时一律按中性处理（不调整） */
const MIN_SAMPLES = 3;

export interface ProactiveResponseSample {
  proactiveId: number;
  /** 其后 12 小时内他回复用了多少小时（null = 未回/超窗） */
  repliedWithinHours: number | null;
  /** 这条消息发出至今多少小时（可选：缺省视为已过判定窗口，兼容旧调用） */
  sentHoursAgo?: number;
}

export interface ProactiveResponseRate {
  rate: number;
  samples: number;
  answered: number;
}

/**
 * 纯函数：由样本算出回应率。
 * 只对"发出去超过 12 小时"的主动消息计入样本（未到 12 小时、又还没回的，无法判定，不算——
 * 他可能只是还没看到）；answered = 已回且回复耗时 <= 12 小时。
 */
export function computeProactiveResponseRate(rows: ProactiveResponseSample[]): ProactiveResponseRate {
  let samples = 0;
  let answered = 0;
  for (const r of rows) {
    const replied = r.repliedWithinHours !== null && r.repliedWithinHours <= PROACTIVE_RESPONSE_MATURITY_HOURS;
    // 已回=结论明确；未回时只有"发出满 12 小时"才算数，否则是样本未成熟
    const mature = replied || r.sentHoursAgo === undefined || r.sentHoursAgo >= PROACTIVE_RESPONSE_MATURITY_HOURS;
    if (!mature) continue;
    samples++;
    if (replied) answered++;
  }
  const rate = samples > 0 ? answered / samples : 0;
  return { rate, samples, answered };
}

/**
 * 纯函数：温柔收敛后的最小间隔。
 * 低回应率且样本足够 → 在配置基础上放宽 1.5 倍；rate >= 0.3（含 0.3~0.6 中性、> 0.6 恢复正常）
 * 或样本不足 → 维持配置值。
 */
export function adjustedGapHours(base: number, rate: number, samples: number): number {
  if (samples < MIN_SAMPLES) return base;
  if (rate < LOW_RESPONSE_RATE) return base * 1.5;
  return base;
}

/** 纯函数：温柔收敛后的每日额度。低回应率时 -1（下限 1，绝不因低回应率完全停发） */
export function adjustedDailyBudget(base: number, rate: number, samples: number): number {
  if (base <= 0) return base; // 主动消息已关闭时不反向开启
  if (samples < MIN_SAMPLES) return base;
  if (rate < LOW_RESPONSE_RATE) return Math.max(1, base - 1);
  return base;
}

/** 纯函数：是否需要为主动消息加一句很轻的语境（低回应率时加；正常/样本不足不加） */
export function shouldAddGentleContext(rate: number, samples: number): boolean {
  return samples >= MIN_SAMPLES && rate < LOW_RESPONSE_RATE;
}

/** 轻语境文案：只谈"他自己忙"，不是抱怨、不是情感绑架 */
export const GENTLE_CONTEXT_HINT = '他最近好像挺忙的，别太频繁打扰他；消息可以更简短自然一点。';

/** 取最近 N 条主动消息，逐条判定"其后 12 小时内是否有他的回复" */
export function loadProactiveResponseSamples(limit = 10, now: Date = new Date()): ProactiveResponseSample[] {
  // 与 unansweredProactiveCount 口径一致："她的事结束了"这类例行提醒不需要他回应，不计入样本
  const rows = cAll<{ id: number; created_at: string }>(
    "SELECT id, created_at FROM proactive_messages WHERE companion_id = ? AND kind != 'event_end' ORDER BY id DESC LIMIT ?",
    limit
  );
  const nowMs = now.getTime();
  const out: ProactiveResponseSample[] = [];
  for (const r of rows) {
    const sentMs = new Date(r.created_at).getTime();
    if (!Number.isFinite(sentMs)) {
      out.push({ proactiveId: r.id, repliedWithinHours: null });
      continue;
    }
    const endIso = new Date(sentMs + PROACTIVE_RESPONSE_MATURITY_HOURS * 3600000).toISOString();
    const reply = cGet<{ created_at: string }>(
      "SELECT created_at FROM messages WHERE companion_id = ? AND role = 'user' AND created_at > ? AND created_at <= ? ORDER BY created_at ASC LIMIT 1",
      r.created_at,
      endIso
    );
    let repliedWithinHours: number | null = null;
    if (reply) {
      const h = (new Date(reply.created_at).getTime() - sentMs) / 3600000;
      if (Number.isFinite(h) && h <= PROACTIVE_RESPONSE_MATURITY_HOURS) repliedWithinHours = Math.round(h * 100) / 100;
    }
    out.push({ proactiveId: r.id, repliedWithinHours, sentHoursAgo: (nowMs - sentMs) / 3600000 });
  }
  return out;
}

/**
 * 计算并把回应率做指数平滑后写入 counters（新值 = 旧值*0.6 + 本次*0.4；首次直接取本次）。
 * 返回平滑后的值供闸门使用。样本为 0 时不写入，避免用"无数据"覆盖已有判断。
 */
export function refreshProactiveResponseRate(limit = 10, now: Date = new Date()): ProactiveResponseRate {
  const current = computeProactiveResponseRate(loadProactiveResponseSamples(limit, now));
  const stored = dbGet<{ value: number }>('SELECT value FROM counters WHERE key = ?', ck(RESPONSE_RATE_KEY));
  const storedVal = stored && Number.isFinite(Number(stored.value)) ? Number(stored.value) : null;
  if (current.samples === 0) {
    return { rate: storedVal ?? 0, samples: 0, answered: 0 };
  }
  const prev = storedVal ?? current.rate; // 首次直接取本次
  const smoothed = prev * 0.6 + current.rate * 0.4;
  setCounter(ck(RESPONSE_RATE_KEY), smoothed);
  return { rate: smoothed, samples: current.samples, answered: current.answered };
}

/** 把轻语境拼进 system 素材（只在需要时加，不改 prompts.ts） */
function appendGentleContext(
  messages: ReturnType<typeof buildProactiveMessages>
): ReturnType<typeof buildProactiveMessages> {
  const first = messages[0];
  if (!first || first.role !== 'system') return messages;
  return [
    { ...first, content: `${first.content}\n\n【分寸感】${GENTLE_CONTEXT_HINT}` },
    ...messages.slice(1),
  ];
}

function unauthorizedVisit(text:string) {
  return /答辩|面试|考试|比赛|演讲|汇报|搬家|旅行/.test(text)&&/你|怎么样|如何|顺利/.test(text);
}

export interface TickResult {
  sent: boolean;
  reason: string;
  kind?: ProactiveKind;
  message?: string;
}

/** 定时检查（由 scheduler 周期性调用，也可手动触发） */
export async function tickProactive(force = false): Promise<TickResult> {
  const skip = (reason: string): TickResult => ({ sent: false, reason });
  // "现在"统一取一次，后续所有时段判断都基于它（便于测试与一致性）
  const now = new Date();

  const rel = getRelationshipState();
  const freq = getSetting('proactive_frequency') || 'medium';
  const limits = FREQ_LIMITS[freq] ?? FREQ_LIMITS.medium!;

  // 她的生活先推进到此刻（按流逝时间推导，幂等）
  ensureLife();
  advanceLife();
  advanceIntimacy();

  // 她懂得分寸：统计"她主动后他回没回"（指数平滑进 counters），低回应率时在下方闸门上温柔收敛
  const responseRate = refreshProactiveResponseRate();

  // 张力自然衰减：每天最多一次（很慢）
  try {
    const fadeKey = `tension_fade_${localDateStr(now)}`;
    if (getCounter(fadeKey) === 0) {
      setCounter(fadeKey, 1);
      fadeTension(-1);
    }
  } catch {
    /* 衰减失败不影响主流程 */
  }

  // 每日摘要（跨天/补漏；失败会自动重试）
  await maybeGenerateDailySummary().catch(() => null);

  // 事件到期：她自己来告诉你"睡醒了 / 洗完澡了 / 吃完了"。
  // 生活照常推进，安静时段静默结算，避免跨时段补发。
  const expired = getExpiredEvent();
  if (expired) {
    const endMs = new Date(expired.expected_end_at || '').getTime();
    const lateMinutes = (Date.now() - endMs) / 60000;
    const lastAnyMsg = cGet<{ created_at: string }>(
      'SELECT created_at FROM messages WHERE companion_id = ? ORDER BY id DESC LIMIT 1'
    );
    const minsSinceMsg = lastAnyMsg ? (Date.now() - new Date(lastAnyMsg.created_at).getTime()) / 60000 : 99999;
    const notifyRetryAfter = getCounter(ck('event_notify_retry_after'));
    // 只有"他会在意"的事才值得一条结束提醒；看剧/游戏/家务/护肤这类日常不打扰（安静地结束掉）
    const REPORTABLE = new Set(['sleep', 'shower', 'meal', 'commute', 'focus']);
    if (!contactAllowed(now) || unansweredProactiveCount() >= 2 || lateMinutes > eventLateWindowMinutes(expired) || minsSinceMsg <= 3 || !REPORTABLE.has(expired.event_type)) {
      // 太久以前到期了 / 用户刚好在旁边 / 日常小事：静默结束，不补提醒
      settleExpiredEvent(expired, false);
    } else if (notifyRetryAfter <= Date.now()) {
      const sent = await notifyEventEnd(expired, false);
      if (sent) {
        settleExpiredEvent(expired, true);
        return { sent: true, reason: `「${expired.activity}」结束了，她来告诉你`, kind: 'event_end', message: sent };
      }
      if (!contactAllowed() || unansweredProactiveCount() >= 2) {
        settleExpiredEvent(expired, false);
        return skip('已静默结束事件');
      }
      // 生成失败（比如模型临时挂了）：不结束事件，10 分钟后再试
      setCounter(ck('event_notify_retry_after'), Date.now() + 10 * 60 * 1000);
      return skip('事件结束提醒生成失败，稍后重试');
    } else {
      return skip('事件结束提醒等待重试');
    }
  }

  const event = todayEvent(now);
  const lastMsg = cGet<{ created_at: string; role: string }>(
    'SELECT created_at, role FROM messages WHERE companion_id = ? ORDER BY id DESC LIMIT 1'
  );
  const hours = hoursSince(lastMsg?.created_at || rel.last_interaction_at);
  const dayKey = `proactive_count_${localDateStr(now)}`;
  const runningEvent = getActiveEvent();
  const BUSY_TYPES = new Set(['sleep', 'focus', 'shower', 'commute', 'out']);
  const act = getActivity();
  const psy = getPsychology();
  const offlineHours = rel.scene_updated_at ? hoursSince(rel.scene_updated_at) : 999;
  const lastProactiveAt = getCounter(ck('last_proactive_ms'));

  // 汇总为纯逻辑状态，交给 decideProactiveKind 判定（各类型独立条件与最小间隔）
  const state: ProactiveState = {
    now,
    force,
    stage: rel.stage,
    unresolvedTension: Number(rel.unresolved_tension),
    pendingStageConfirm: !!rel.pending_stage_confirm,
    pendingRelationshipTalk: !!rel.pending_relationship_talk,
    missingUser: Number(psy.missing_user),
    loneliness: Number(psy.loneliness),
    hasLastInteraction: !!rel.last_interaction_at,
    hoursSinceLastMessage: hours,
    hoursSinceLastProactive: lastProactiveAt > 0 ? (now.getTime() - lastProactiveAt) / 3600000 : Infinity,
    todayCount: getCounter(ck(dayKey)),
    perDay: limits.perDay,
    baseMinGapHours: limits.minGapHours,
    // 低回应率 → 放宽最小间隔 1.5 倍、每日额度 -1（adjustedGapHours(1,...) 返回 1 或 1.5）
    gapScale: adjustedGapHours(1, responseRate.rate, responseRate.samples),
    budgetPenalty: limits.perDay - adjustedDailyBudget(limits.perDay, responseRate.rate, responseRate.samples),
    unanswered: unansweredProactiveCount(),
    frequencyOff: limits.perDay === 0,
    dnd: getSetting('dnd') === 'true'||paused(now),
    quiet: inQuietHours(now),
    offline: (rel.scene || 'online') === 'offline',
    offlineRecent: offlineHours < 12,
    // 她正处在"真的腾不出手"的事里（睡觉/上课/洗澡/通勤/在外面）；轻活动不阻止她想起你
    busy:
      (!!runningEvent && BUSY_TYPES.has(runningEvent.event_type)) ||
      (act.activity_type === 'sleep' && rel.stage < 3),
    ritualSlot: ritualSlotNow(now),
    eventToday: !!event,
    random: Math.random(),
  };

  const policy=conversationPolicy('',now);
  const visit=force||policy.noAsk?undefined:dueVisit(now);
  const approved=visit?decideProactiveKind({...state,stage:Math.max(1,state.stage)}):null;
  const decision = approved?.byKind.greeting.eligible?approved:decideProactiveKind(state);
  if (!decision.kind) return skip(decision.reason);
  const follow=visit && decision.byKind.greeting.eligible ? visit : undefined;
  const kind = follow?'greeting':decision.kind;
  let content = '';
  if(follow){
    content='想起你之前说的'+follow.value+'了。今天感觉怎么样？不急着回。';
  } else {

    // P1-44「为什么是现在」：她此刻在做的事 → 今天/最近经历 → 共享世界约定 → 联想到的记忆 → 情绪
    const todayEvents = listDailyEvents(5)
      .map((e) => String(e.content || '').trim())
      .filter(Boolean)
      .slice(0, 3);
    const world = getSharedWorld();
    const pickWorld = (arr?: { content?: string; title?: string }[]) =>
      (arr || [])
        .map((x) => String(x.content || x.title || '').trim())
        .filter(Boolean)
        .slice(0, 2);
    const sharedWorld = [...pickWorld(world.plans), ...pickWorld(world.rituals), ...pickWorld(world.items)].slice(0, 3);
    const cues = [act.current_activity, ...todayEvents, ...sharedWorld, event?.title || ''].filter(Boolean);

    // 检索记忆作为素材（多查询：主查询 + 当下线索）
    const baseQuery = kind === 'event' && event ? `${event.title} ${event.description || ''}` : cues.join(' ') || rel.mood || '日常';
    const memories = await retrieveMemories(baseQuery, { extraQueries: cues, topK: 6 });
    // 优先选与当下的事相关的记忆；无则回退现有选择顺序
    const ranked = pickWhyNowMemories(memories, cues, 4);
    const memoryBlock = formatMemoryBlock(ranked.length ? ranked : memories);

    const whyNow: ProactiveWhyNow = {
      activity: act.current_activity,
      ongoingEvent: runningEvent?.activity,
      todayEvents,
      sharedWorld,
      memory: ranked[0] ? truncate(String(ranked[0].content || ''), 60) : undefined,
      mood: rel.mood,
    };

    const messages = buildProactiveMessages({
      style: policy.style,
      kind,
      hoursSinceLast: hours,
      memoryBlock,
      recentActions: recentActionPhrases(6),
      whyNow,
    });
    // 分寸感：低回应率时补一句很轻的语境（仪式与特殊日子照常，不加）
    const gentle =
      kind !== 'ritual' && kind !== 'event' && shouldAddGentleContext(responseRate.rate, responseRate.samples);
    messages.push({role:'system',content:policyHint(policy)});
    const promptMessages = gentle ? appendGentleContext(messages) : messages;
    try {
      content = await chat(promptMessages, { maxTokens: 260, temperature: 0.95, thinking: false });
    } catch (e) {
      return skip(`生成失败：${errMsg(e)}`);
    }
  }
  const raw = String(content || '').trim();
  // 主动消息也按当前相处偏好清理语气与动作。
  const h = humanizeReply(raw, {
    policy,
    userName: userName(),
    agentName: agentName(),
    stage: rel.stage,
    personality: personalityMap(),
    attachmentStyle: attachmentStyle(),
    mood: rel.mood,
    recentActions: recentActionPhrases(8),
    recentReplies: recentReplies(5),
    userMessage: '',
  });
  content = h.text;
  if(!follow&&unauthorizedVisit(content))return skip('未获这次回访许可');
  if(boundaryIssue(conversationPolicy(),content))return skip('尊重当前的聊天约定');
  if (!content || content.length < 2) return skip('生成内容为空');

  // 消息落库 + 主动消息记录 + QQ 投递任务必须同一事务：避免"网页有消息、QQ 队列没任务"
  if (!force && (!contactAllowed() || unansweredProactiveCount() >= 2)) return skip('发送前已转为静默');
  const messageId = tx(() => {
    if(follow && dueVisit()?.id!==follow.id)return null;
    const mid = saveAssistantMessage(content, { isProactive: true });
    const res = cRun(
      `INSERT INTO proactive_messages (companion_id, user_id, kind, content, message_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      DEFAULT_USER_ID,
      kind,
      content,
      mid,
      nowIso()
    );
    if(follow&&!claimVisit(follow.id,mid))throw new Error('回访许可已更新');
    if (!force) enqueueQqDelivery(`proactive:${Number(res.lastInsertRowid)}`, mid);
    return mid;
  });
  if(!messageId)return skip('回访已取消');
  bumpCounter(ck(dayKey), 1);
  setCounter(ck('last_proactive_ms'), Date.now());

  // P1-45：她主动说出口的话（自述/计划/承诺/经历/未来打算）也要进长期分析，
  // 否则"我明天想去……"不会变成她自己的记忆。fire-and-forget，绝不阻塞消息发送。
  if(!follow)void analyzeProactiveMessage(messageId, content).catch((e) => {
    console.warn('[proactive] 主动消息分析失败:', errMsg(e));
  });

  return { sent: true, reason: '已发出主动消息', kind, message: content };
}

/** 事件结束后她主动来一条消息（遵守免打扰和未回应上限） */
export async function notifyEventEnd(evt: OngoingEventRow, interrupted = false): Promise<string | null> {
  if (!contactAllowed() || unansweredProactiveCount() >= 2) return null;
  const rel = getRelationshipState();
  let memoryBlock = '';
  try {
    const memories = await retrieveMemories(`${evt.activity} 结束 日常`, 4);
    memoryBlock = formatMemoryBlock(memories);
  } catch {
    /* 没有记忆也能发 */
  }
  const policy=conversationPolicy();
  const messages = buildProactiveMessages({
    style: policy.style,
    kind: 'event_end',
    hoursSinceLast: 0,
    memoryBlock,
    recentActions: recentActionPhrases(6),
    eventActivity: evt.activity,
    eventInterrupted: interrupted,
    // 提醒生成时事件可能还没落定（到期路径先通知后结算）→ 忽略"她正在这件事当中"的注入，
    // 否则 system 里会同时出现"你正在睡觉不要宣布结束"和"你刚结束了睡觉，去告诉他"
    ignoreOngoingEvent: true,
  });
  let content = '';
  try {
    messages.push({role:'system',content:policyHint(policy)});
    content = await chat(messages, { maxTokens: 240, temperature: 0.95, thinking: false });
  } catch (e) {
    console.warn('[event_end] 生成失败:', errMsg(e));
    return null;
  }
  const raw = String(content || '').trim();
  if (!raw) return null;
  const h = humanizeReply(raw, {
    policy,
    userName: userName(),
    agentName: agentName(),
    stage: rel.stage,
    personality: personalityMap(),
    attachmentStyle: attachmentStyle(),
    mood: rel.mood,
    recentActions: recentActionPhrases(8),
    recentReplies: recentReplies(5),
    userMessage: '',
  });
  const text = h.text;
  if (!text || text.length < 2 || unauthorizedVisit(text) || boundaryIssue(conversationPolicy(),text) || !contactAllowed() || unansweredProactiveCount() >= 2) return null;
  const messageId = tx(() => {
    const mid = saveAssistantMessage(text, { isProactive: true });
    const res = cRun(
      'INSERT INTO proactive_messages (companion_id, user_id, kind, content, message_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      DEFAULT_USER_ID, 'event_end', text, mid, nowIso()
    );
    enqueueQqDelivery(`event_end:${Number(res.lastInsertRowid)}`, mid);
    return mid;
  });
  // 注：结束与 notified_at 由调用方 settleExpiredEvent() 处理（提醒失败时不会误标）

  // P1-45：结束提醒同样属于她主动说出的话，进长期分析（fire-and-forget）
  void analyzeProactiveMessage(messageId, text).catch((e) => {
    console.warn('[proactive] 结束提醒分析失败:', errMsg(e));
  });
  return text;
}

/** 供设置页展示当前主动消息状态 */
export function proactiveStatus() {
  const freq = getSetting('proactive_frequency') || 'medium';
  const limits = FREQ_LIMITS[freq] ?? FREQ_LIMITS.medium!;
  const dayKey = `proactive_count_${localDateStr()}`;
  const rows = cAll<{ kind: string; content: string; created_at: string }>(
    'SELECT kind, content, created_at FROM proactive_messages WHERE companion_id = ? ORDER BY id DESC LIMIT 10'
  );
  const last = rows[0]?.created_at;
  return {
    frequency: freq,
    perDay: limits.perDay,
    todayCount: getCounter(ck(dayKey)),
    quietHours: `${getSetting('quiet_start')} - ${getSetting('quiet_end')}`,
    dnd: getSetting('dnd') === 'true',
    inQuietHours: inQuietHours(),
    unanswered: unansweredProactiveCount(),
    lastAt: last || null,
    minutesSinceLast: last ? Math.round(minutesSince(last)) : null,
    recent: rows,
  };
}

export function listProactive(limit = 20) {
  return cAll<ProactiveMessageRow>(
    'SELECT * FROM proactive_messages WHERE companion_id = ? ORDER BY id DESC LIMIT ?',
    limit
  );
}