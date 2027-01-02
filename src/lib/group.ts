// 群聊引擎（T04 · 单模型多角色扮演）。
//
// 设计要点（对齐架构 §3.4 / §3.6 / §3.8）：
// - 群表是【全局表】（跨伴侣），一律用 dbAll/dbGet/dbRun，绝不套 cAll/cGet/cRun。
// - buildGroupPrompt：★隐私红线★ 只取 companions 表的【公开字段】(name/identity/personality_tags/intro)，
//   群内历史只用 group_messages；**绝不**调用 retrieveMemories/stableFacts/recentMessagesForPrompt/
//   buildReplySystemPrompt 等任何会加载私密记忆 / 用户画像的入口。
// - planSpeakers：纯函数 + 可注入 RNG → @ 优先 → 未发言轮转 → 随机 1–2 人（spoke_counts 平衡）。
// - 禁三连击：同一人不得连说 3 条（由 recent_speakers 尾部连续计数判定）。
// - reaction 代替发言：以概率（REACTION_CHANCE）产出一条 speaker_type='reaction' 的 emoji 消息（只看不说）。
// - 自然收尾：命中 END_PHRASES 或 run.round >= max_rounds → status='ended' + 插 system 分隔消息。
// - 可中止：abort(groupId) 置 run.status='cancelled'，随后 planSpeakers 返回空即停止。
// - 感知/关系联动：发言被回应/reaction → 小幅亲近（+1~+3），经 companion-relations.applyDelta 落到
//   companion_relations，其好感闭环由该模块内部经 applyRelationshipDelta 完成（群聊里绝不直接改 emotional_balance）。
// - 并发：群聊运行【只持群锁】（withGroupLock，见 group-run.ts）；对伴侣数据的写入走可重入 tx()（applyDelta 内部），
//   绝不获取伴侣会话锁（叶子锁原则，避免死锁）。
import { conversationPolicy } from './companion-cues';
import { boundaryIssue } from './dialogue-policy';
import { cGet, cRun, DEFAULT_USER_ID } from './db';
import { nowIso, errMsg } from './utils';
import { chat, cleanContent, type ChatMessage } from './llm';
import { applyDelta } from './companion-relations';
import { withCompanion } from './companion-context';
import { GROUP_MAX_ROUNDS, getCurrentRun, getLastRun, getRunById, createRun, updateScheduling, endRun, readRecentSpeakers, readSpokeCounts, totalSpokeCount, withGroupLock } from './group-run';
import type { GroupMessageRow, GroupRunRow } from './types';
import { companionName, GROUP_MIN_MEMBERS, MAX_ROUNDS_PER_TURN, MAX_UTTERANCES_PER_TURN, MAX_LLM_CALLS_PER_RUN, GROUP_CALL_TIMEOUT_MS, GROUP_MAX_TOKENS, GROUP_BEAT_MAX_SPEAKERS, MAX_SILENT_BEATS, GROUP_USER_LABEL, asId, uniqueIds, hitsEndPhrase, planBeat, maybeReact, pickReactionEmoji, cleanGroupReply } from './group-plan';
import { parseMentions, memoryLinesFor, buildGroupPrompt } from './group-context';
import { getGroup, listMemberIds, listMessages, insertMessage } from './group-store';
export * from './group-plan';
export * from './group-context';
export * from './group-store';
/* ------------------------------------------------------------------ */
/* 关系联动（经 applyDelta → 内部 tx → applyRelationshipDelta 唯一写点）  */
/* ------------------------------------------------------------------ */
function applySocialDelta(a: number, b: number, delta: number, reason: string): void {
  const x = asId(a);
  const y = asId(b);
  if (!x || !y || x === y) return;
  try {
    applyDelta(x, y, delta, reason);
  } catch (e) {
    console.warn('[group] 伴侣关系闭环失败:', errMsg(e));
  }
}

/* ------------------------------------------------------------------ */
/* 群聊回合（发言调度 + 生成 + 收尾 + 中止）                             */
/* ------------------------------------------------------------------ */
export type GroupChatFn = (
  messages: ChatMessage[],
  opts: { maxTokens: number; temperature: number; timeoutMs: number; signal?: AbortSignal }
) => Promise<string>;

export interface GroupTurnOptions {
  /** 显式 @ 提及的 companionId（缺省时由 content 中的 @名字 解析） */
  mentions?: number[];
  /** 注入 RNG（测试确定性） */
  rng?: () => number;
  /** 注入的 chat 实现（缺省用 llm.ts 的 chat()） */
  chatFn?: GroupChatFn;
  /** 中止信号 */
  signal?: AbortSignal;
  /** 每产生一条新消息即时回调（SSE 逐条推送用） */
  onMessage?: (m: GroupMessageRow) => void;
  /** 需要新开 run 时用的轮数上限 */
  maxRounds?: number;
  /** true = 强制新开一个 run（「继续」按钮）；false/缺省 = 若上一轮已结束则报 GROUP_ENDED */
  newRun?: boolean;
  /** 覆盖 now（确定性测试） */
  now?: string;
  /**
   * 仅允许这些 companionId 发言（用于线下「轮流聚焦」等单人对场）：
   * 非空时，本轮发言者**只**从该名单里取（成员存在者），完全绕过 planBeat 的
   * @提及/概率/反三连击逻辑——保证除名单外的人一条都不产出（含 reaction）。
   * 缺省 undefined = 不限制，走 planBeat 的自由发言模型。
   */
  onlySpeakers?: number[];
  /**
   * 逐成员权重乘数（默认 1）——**加权而非独占**。
   * 用于「主导者优先」场景：线下约会把被约对象的概率乘以 FOCUS_BOOST，
   * 让她更容易先开口/接话，但其他人仍按情境自然参与（各说各话）。
   */
  boost?: Record<number, number>;
}

export interface GroupTurnResult {
  ok: boolean;
  code?: string;
  error?: string;
  userMessage?: GroupMessageRow;
  /** 本次产生的新消息（用户 + AI + reaction + system 分隔） */
  messages: GroupMessageRow[];
  run: GroupRunRow | null;
  ended: boolean;
  endedReason?: string | null;
  /** 本轮是否「冷场」：没有任何 AI 产出（正式发言与 reaction 都没有） */
  silent?: boolean;
}

/**
 * 处理一次用户发帖（或「继续」）：
 *   1) 取/建 run；若上一轮已结束且未要求新开 → GROUP_ENDED；
 *   2) 落用户消息；
 *   3) 命中收尾词 → 直接结束并插 system 分隔；
 *   4) 否则按 planBeat（自由发言模型）逐「拍」调度 AI 发言 / reaction，直到达到单轮上限、
 *      轮数上限、收尾或中止；一拍可为 0 人（冷场），连续 2 拍冷场 → 本轮自然结束。
 * 整段应在 withGroupLock(groupId, …) 内调用。
 */
export async function runGroupTurn(groupId: number, text: string, opts: GroupTurnOptions = {}): Promise<GroupTurnResult> {
  const gid = asId(groupId);
  const group = getGroup(gid);
  if (!group) {
    return { ok: false, code: 'GROUP_NOT_FOUND', error: '群不存在', messages: [], run: null, ended: false };
  }
  const members = listMemberIds(gid);
  if (members.length < GROUP_MIN_MEMBERS) {
    return { ok: false, code: 'INVALID_INPUT', error: '群成员不足', messages: [], run: getCurrentRun(gid), ended: false };
  }

  const rng = opts.rng ?? Math.random;
  const chatFn: GroupChatFn =
    opts.chatFn ??
    ((messages, o) =>
      chat(messages, { maxTokens: o.maxTokens, temperature: o.temperature, timeoutMs: o.timeoutMs, signal: o.signal }));

  const emitted: GroupMessageRow[] = [];
  const emit = (m: GroupMessageRow): void => {
    emitted.push(m);
    try {
      opts.onMessage?.(m);
    } catch {
      /* 回调异常不影响引擎 */
    }
  };

  // ---- 取/建 run ----
  let run = getCurrentRun(gid);
  if (!run) {
    const last = getLastRun(gid);
    if (last && (last.status === 'ended' || last.status === 'cancelled') && !opts.newRun) {
      return {
        ok: false,
        code: 'GROUP_ENDED',
        error: '本群聊已结束，点「继续」开启新一轮',
        messages: [],
        run: last,
        ended: true,
        endedReason: last.ended_reason,
      };
    }
    run = createRun(gid, { maxRounds: opts.maxRounds, now: opts.now });
  }
  if (run.status !== 'running') {
    return { ok: false, code: 'GROUP_ENDED', error: '本群聊已结束', messages: [], run, ended: true, endedReason: run.ended_reason };
  }

  const cleanText = String(text ?? '').trim().slice(0, 1000);
  const userName = GROUP_USER_LABEL;

  // ---- 落用户消息 ----
  let userMessage: GroupMessageRow | undefined;
  if (cleanText) {
    userMessage = insertMessage({
      group_id: gid,
      companion_id: null,
      speaker_type: 'user',
      speaker_name: userName,
      content: cleanText,
      reaction: null,
      round: run.round,
    });
    emit(userMessage);
  }

  const mentions = opts.mentions && opts.mentions.length ? uniqueIds(opts.mentions) : parseMentions(cleanText, members);

  // ---- 命中收尾词 → 立即结束 ----
  if (cleanText && hitsEndPhrase(cleanText)) {
    endRun(Number(run.id), 'farewell');
    const sep = insertMessage({
      group_id: gid,
      companion_id: null,
      speaker_type: 'system',
      speaker_name: null,
      content: `群聊结束 · 共 ${run.round} 轮`,
      reaction: null,
      round: run.round,
      meta: JSON.stringify({ reason: '自然收尾' }),
    });
    emit(sep);
    return {
      ok: true,
      userMessage,
      messages: emitted,
      run: getRunById(Number(run.id)),
      ended: true,
      endedReason: 'farewell',
      silent: false,
    };
  }

  // ---- 生成 AI 发言 ----
  let endedReason: string | null = null;
  let endByPhrase = false;
  let roundsThisTurn = 0;
  let utterancesThisTurn = 0;
  let prevSpeaker: number | null = readRecentSpeakers(run).slice(-1)[0] ?? null;
  let guard = 0;
  // 自由发言模型：允许一拍 0 人开口（冷场）；连续 2 拍冷场 → 本轮自然结束
  let silentBeats = 0;
  let prevSilent = false;
  let producedAi = 0;
  let recentText = cleanText;

  while (guard++ < 100) {
    if (opts.signal?.aborted) break;
    const fresh = getRunById(Number(run.id));
    if (!fresh || fresh.status !== 'running') {
      endedReason = fresh ? fresh.ended_reason : endedReason;
      break;
    }
    if (fresh.round >= fresh.max_rounds) {
      endedReason = 'max_rounds';
      break;
    }
    if (totalSpokeCount(fresh) >= MAX_LLM_CALLS_PER_RUN) {
      endedReason = 'call_limit';
      break;
    }
    if (roundsThisTurn >= MAX_ROUNDS_PER_TURN) break;
    if (utterancesThisTurn >= MAX_UTTERANCES_PER_TURN) break;

    const speakers =
      opts.onlySpeakers && opts.onlySpeakers.length
        ? uniqueIds(opts.onlySpeakers).filter((id) => members.includes(id))
        : planBeat(fresh, members, {
            rng,
            mentions: roundsThisTurn === 0 ? mentions : [],
            maxSpeakers: GROUP_BEAT_MAX_SPEAKERS,
            prevSilent,
            lastText: recentText,
            boost: opts.boost,
            // run 的第一拍整体升温：刚聚起来的场子总得有人先开口，避免「建群即冷场」的糟糕体验。
            // （@ 强制不受影响；冷场升温机制在后续拍继续兜底。）
            temperature: fresh.round === 0 ? 1.5 : 1.0,
          });

    // 一拍 0 人开口 → 本拍不产出任何消息（这就是「谁想接话谁接、可以没人接」）
    if (!speakers.length) {
      silentBeats++;
      prevSilent = true;
      if (silentBeats >= MAX_SILENT_BEATS) break; // 连续 2 拍冷场 → 本轮自然结束
      continue;
    }
    prevSilent = false;

    let emittedThisBeat = 0;
    for (const sp of speakers) {
      if (opts.signal?.aborted) break;
      const cur = getRunById(Number(run.id));
      if (!cur || cur.status !== 'running') break;
      if (utterancesThisTurn >= MAX_UTTERANCES_PER_TURN) break;

      // —— reaction 代替发言（只看不说）——
      if (maybeReact(rng)) {
        const emoji = pickReactionEmoji(rng);
        const msg = insertMessage({
          group_id: gid,
          companion_id: sp,
          speaker_type: 'reaction',
          speaker_name: companionName(sp),
          content: emoji,
          reaction: emoji,
          round: cur.round + 1,
        });
        emit(msg);
        emittedThisBeat++;
        producedAi++;
        recentText = msg.content;
        if (prevSpeaker && prevSpeaker !== sp) applySocialDelta(sp, prevSpeaker, 1, '群聊 reaction');
        continue;
      }

      // —— 正式发言（LLM）——
      try {
        const history = listMessages(gid, 20);
        const msgs = buildGroupPrompt({
          speakerId: sp,
          memberIds: members,
          history,
          topic: group.topic,
          userName,
          mentionIds: roundsThisTurn === 0 ? mentions : [],
          recentSpeakerIds: readRecentSpeakers(cur),
          // 她「自己」记得的事（只有她自己的记忆进上下文；群聊只读不写）
          speakerMemories: memoryLinesFor(sp,6,gid),
        });
        const raw = await withCompanion(sp,()=>chatFn(msgs, {
          maxTokens: GROUP_MAX_TOKENS,
          temperature: 0.95,
          timeoutMs: GROUP_CALL_TIMEOUT_MS,
          signal: opts.signal,
        }));
        if (opts.signal?.aborted) break;
        const content = cleanGroupReply(cleanContent(raw), companionName(sp));
        if (!content || withCompanion(sp,()=>boundaryIssue(conversationPolicy(),content))) continue;

        const msg = insertMessage({
          group_id: gid,
          companion_id: sp,
          speaker_type: 'companion',
          speaker_name: companionName(sp),
          content,
          reaction: null,
          round: cur.round + 1,
        });
        emit(msg);
        emittedThisBeat++;
        producedAi++;
        utterancesThisTurn++;
        recentText = content;

        // 更新调度状态：recent_speakers（追加）+ spoke_counts（+1）+ last_speaker_id
        const recent = readRecentSpeakers(cur);
        recent.push(sp);
        const counts = readSpokeCounts(cur);
        counts[sp] = (counts[sp] ?? 0) + 1;
        updateScheduling(Number(cur.id), { lastSpeakerId: sp, recentSpeakers: recent, spokeCounts: counts });

        if (prevSpeaker && prevSpeaker !== sp) applySocialDelta(sp, prevSpeaker, 2, '群聊回应');
        prevSpeaker = sp;

        if (hitsEndPhrase(content)) {
          endByPhrase = true;
          break;
        }
      } catch (e) {
        console.warn('[group] 生成失败:', errMsg(e));
        break;
      }
    }

    // 选了人却没有任何产出（LLM 空 / 被中止）→ 视作一拍冷场，避免空转
    if (!emittedThisBeat) {
      silentBeats++;
      prevSilent = true;
      if (silentBeats >= MAX_SILENT_BEATS) break;
      continue;
    }
    silentBeats = 0;

    // 推进一步轮次
    const after = getRunById(Number(run.id));
    if (!after || after.status !== 'running') {
      endedReason = after ? after.ended_reason : endedReason;
      break;
    }
    const nextRound = after.round + 1;
    updateScheduling(Number(after.id), { round: nextRound });
    roundsThisTurn++;

    if (nextRound >= after.max_rounds) {
      endedReason = 'max_rounds';
      break;
    }
    if (endByPhrase) {
      endedReason = 'farewell';
      break;
    }
    if (utterancesThisTurn >= MAX_UTTERANCES_PER_TURN) break;
  }

  // ---- 收尾：结束 run + 插 system 分隔（中止/已结束则不补分隔）----
  const finalRun = getRunById(Number(run.id));
  let ended = false;
  if (finalRun && finalRun.status === 'running' && endedReason) {
    endRun(Number(finalRun.id), endedReason);
    const reasonText = endedReason === 'farewell' ? '自然收尾' : endedReason === 'max_rounds' ? '达到轮数上限' : endedReason;
    const sep = insertMessage({
      group_id: gid,
      companion_id: null,
      speaker_type: 'system',
      speaker_name: null,
      content: `群聊结束 · 共 ${finalRun.round} 轮`,
      reaction: null,
      round: finalRun.round,
      meta: JSON.stringify({ reason: reasonText }),
    });
    emit(sep);
    ended = true;
  } else if (finalRun && (finalRun.status === 'ended' || finalRun.status === 'cancelled')) {
    ended = true;
  }

  const latest = getRunById(Number(run.id));
  return {
    ok: true,
    userMessage,
    messages: emitted,
    run: latest,
    ended,
    endedReason: latest?.ended_reason ?? endedReason,
    silent: producedAi === 0,
  };
}

/* ------------------------------------------------------------------ */
/* 共域记忆（v16 同场感知）                                             */
/* ------------------------------------------------------------------ */
/**
 * 为群内**每个成员**各写一条「自己视角」的共处记忆（type='shared'，source_group_id=群 id）。
 *
 * ★隔离保证★：每人一行、`companion_id` 各自（经 withCompanion 作用域 + cRun 注入），
 * 内容模板相同但归属互斥——任何其他成员的记忆行都绝不包含她人私域记忆。
 *
 * ★幂等取舍（有意为之，简单够用）★：**每群每人只写一条**。写入前检查该成员是否已有
 * `source_group_id=gid` 的记忆行，有则跳过；内容取「截至本次调用时」的群消息摘要。
 * 不做「每满 12 条消息自动续写」——那需要记录消息水位（key 膨胀/重复累积两难），
 * 而共处记忆的价值在「记得有过这段共处」，不在完整流水。触发点：endPresenceGroup 必写、
 * 手动（API）可触发；重复调用零副作用。
 *
 * 摘要为**确定性统计**（不调 LLM）：用户发言句数、成员互动次数、最近一条用户消息前 60 字。
 */
export function writeSharedMemories(groupId: number): number {
  const gid = asId(groupId);
  if (!gid) return 0;
  const members = listMemberIds(gid);
  if (members.length < 1) return 0;

  const msgs = listMessages(gid, 120);
  const userSaid = msgs.filter((m) => m.speaker_type === 'user').length;
  const interacted = msgs.filter((m) => m.speaker_type === 'companion' || m.speaker_type === 'reaction').length;
  const lastUser = [...msgs].reverse().find((m) => m.speaker_type === 'user');
  const lastText = lastUser ? String(lastUser.content || '').trim().slice(0, 60) : '（还没聊到什么）';
  const memberNames = members.map((id) => companionName(id));

  let written = 0;
  const now = nowIso();
  for (const memberId of members) {
    withCompanion(memberId, () => {
      // 幂等：该成员已有本群的共域记忆 → 跳过（每群每人只写一条）
      const exists = cGet<{ id: number }>('SELECT id FROM memories WHERE companion_id = ? AND source_group_id = ?', gid);
      if (exists) return;
      // 自己视角：列「其他人」的名字（不含自己）
      const others = memberNames.filter((n, i) => members[i] !== memberId).map((n) => `「${n}」`).join('');
      const content =
        `【共处】和${others || '大家'}在一起的时候：你说 ${userSaid} 句、她们互动 ${interacted} 次；` +
        `最近聊到：${lastText}`;
      cRun(
        `INSERT INTO memories (companion_id, user_id, type, content, importance, status, source_group_id, created_at, access_count)
         VALUES (?, ?, 'shared', ?, 6, 'active', ?, ?, 0)`,
        DEFAULT_USER_ID,
        content,
        gid,
        now
      );
      written++;
    });
  }
  return written;
}

/* ------------------------------------------------------------------ */
/* 错误码 → HTTP 状态（沿用既有 { error } 风格）                         */
/* ------------------------------------------------------------------ */
export function groupHttpStatus(code: string | undefined): number {
  switch (code) {
    case 'GROUP_NOT_FOUND':
      return 404;
    case 'COMPANION_NOT_FOUND':
      return 404;
    case 'PERMISSION_ONLY_GIRLFRIEND': // deprecated 资格码，保留映射以兼容旧调用方
      return 403;
    case 'PERMISSION_NOT_ACQUAINTED':
      return 400;
    case 'COMPANION_CLOSED':
      return 410;
    case 'GROUP_ENDED':
    case 'GROUP_MEMBER_LIMIT':
      return 409;
    default:
      return 400;
  }
}

export { withGroupLock, GROUP_MAX_ROUNDS };
