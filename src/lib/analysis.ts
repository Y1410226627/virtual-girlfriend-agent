import { maskTopics } from './topic-filter';
import { protectsBoundary, conversationPolicy, temporaryPreference } from './companion-cues';
// 后台抽取流水线：每轮对话后调用 LLM 抽取记忆 / 关系变化 / 情感银行 / 冲突 / 性格信号 / 依恋信号
// 应用阶段（事务化的本地写入 + 操作账本）已拆到 analysis-apply.ts（analysis.ts → analysis-apply 单向依赖）。
import { getCounter, setCounter, boolSetting, customModeOn, tx, cAll, cGet } from './db';
import { cId, ck } from './companion-context';
import { localDateStr, truncate, errMsg } from './utils';
import { chat, chatJson } from './llm';
import { buildAnalysisMessages, buildAttachmentAnalysisMessages, buildDailySummaryMessages } from './prompts';
import { prepareMemoryBatch, prepareCorrection } from './memory-write';
import { forgetSweep, saveDailySummary, recentMessagesForSummary } from './memory';
import { logRelationship, agentName, userName } from './relationship';
import { signalProgress } from './personality';
import { shouldRunAttachmentAnalysis } from './attachment';
import { renderContentForModel } from './stickers';
import { recordOperation } from './turnOps';
import type { AnalysisResult } from './types';
import {
  normalize,
  parseMemoryCorrections,
  transcript,
  snapshotForUndo,
  maxId,
  type RawAnalysis,
  type RawAttachmentAnalysis,
} from './analysis-parse';
import { applyAnalysisResult } from './analysis-apply';
import { noteTurnAndMaybeCheck } from './response-hints';

// 应用阶段与其上下文的对外导出面保持不变（实现见 analysis-apply.ts）
export { applyAnalysisResult } from './analysis-apply';
export type { ApplyAnalysisContext, ApplyOutcome } from './analysis-apply';

export interface AnalyzeOutcome {
  ok: boolean;
  cancelled?: boolean;
  error?: string;
  result?: AnalysisResult;
  applied: {
    memories: number;
    personalitySignals: number;
    conflict: boolean;
    repaired: boolean;
    stageChanged: boolean;
    attachmentAnalyzed: boolean;
    /** 本轮有生活/心理状态变化 */
    life?: boolean;
    /** 本轮进入事后状态 */
    aftercare?: boolean;
  };
}

/**
 * 主入口：分析一轮对话并落库。
 * 注意：性格修改绝不在这里直接发生 —— 只记录信号，由三层机制（runConfirmLayer）处理。
 *
 * 结构（P0-07 原子化）：
 *   1) 网络阶段全部前置：主分析 / 依恋分析 / 记忆向量计算；
 *   2) 应用阶段在 tx 内再次验证任务版本后同步执行，内部无 await；
 *      中途失败 → 关系/银行/冲突/性格/依恋/生活等一律零写入（包含记忆和纠正）。
 */
export async function analyzeTurn(params: {
  userMessage: string;
  assistantMessage: string;
  userMessageId?: number | null;
  assistantMessageId?: number | null;
  turnId?: number | null;
  generationId?: number | null;
  canApply?: () => boolean;
}): Promise<AnalyzeOutcome> {
  const outcome: AnalyzeOutcome = {
    ok: false,
    applied: { memories: 0, personalitySignals: 0, conflict: false, repaired: false, stageChanged: false, attachmentAnalyzed: false },
  };

  try {
    const turn = getCounter(ck('turn_count'));
    // 自定义模式：数值直控——只保留记忆/场景/生活叙事，冻结一切自动数值改写
    const policy=conversationPolicy(params.userMessage);
    if(policy.direct||policy.hidden?.some(w=>params.userMessage.includes(w)))return {...outcome,ok:true};
    const protect=protectsBoundary(params.userMessage);
    const custom = customModeOn() || protect;
    const temporary=temporaryPreference(params.userMessage);
    const led = { turnId: params.turnId ?? null, generationId: params.generationId ?? null };

    /* ---------------- 网络阶段（全部前置） ---------------- */
    const messages = buildAnalysisMessages({
      userMessage: truncate(renderContentForModel(params.userMessage), 1200),
      assistantMessage: truncate(renderContentForModel(params.assistantMessage), 1200),
      // P1-12：transcript 排除当前回合消息 id，避免当前回合被重复放大（消息先落库）
      recentTranscript: transcript(10, [params.userMessageId, params.assistantMessageId].filter(
        (x): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0
      )),
      turnCount: turn,
    });

    const raw = await chatJson<RawAnalysis>(messages, {
      maxTokens: 2600,
      temperature: 0.25,
      thinking: boolSetting('analysis_thinking', false),
    });
    if (!raw) {
      outcome.error = '分析模型未返回有效 JSON（本轮已跳过，不影响聊天）';
      return outcome;
    }

    const result = normalize(raw);
    outcome.result = result;

    // 依恋分析：输入只依赖 transcript(20)+turn，可提前到网络阶段（条件与结果不变）
    let attShouldRun = false;
    let attRaw: RawAttachmentAnalysis | null = null;
    if (!custom) {
      const lastAttachmentTurn = getCounter(ck('last_attachment_analysis_turn'));
      attShouldRun = shouldRunAttachmentAnalysis(turn, lastAttachmentTurn);
      if (attShouldRun) {
        try {
          attRaw = await chatJson<RawAttachmentAnalysis>(buildAttachmentAnalysisMessages(transcript(20), turn), {
            maxTokens: 900,
            temperature: 0.2,
            thinking: boolSetting('analysis_thinking', false),
          });
        } catch (e) {
          // 依恋分析失败不影响主流程，但要留痕，避免依恋系统长期静默不更新
          console.warn('[依恋分析] 失败（不影响主流程）:', errMsg(e));
        }
      }
    }

    // 等待所有模型和向量结果后，在同一事务内重新确认来源，再执行同步写入。
    if (params.canApply && !params.canApply()) return { ...outcome, cancelled: true };
    const updates = result.memory_updates.filter(m=>{
      if(temporary && (m.type==='semantic'||m.fact_key))return false;
      if(m.type==='semantic'&&/室友|同事|我姐|我妹|我朋友/.test(params.userMessage)&&
         /喜欢|爱喝|爱吃|偏好/.test(m.content)&&!/我(?:也|很|更|最|比较)?(?:爱喝|爱吃|喜欢|偏好)/.test(params.userMessage))return false;
      return !policy.hidden?.some(w=>m.content.includes(w));
    });
    const extractedCount=updates.length;
    const shared = raw.shared_world_update?.new_memory;
    if (shared && !temporary) updates.push({ type: 'relationship', content: String(shared).slice(0, 300), importance: 7, emotion: '温暖', expires_at: null });
    const commitBatch = await prepareMemoryBatch(updates, params.assistantMessageId ?? null);
    const corrections: Array<Awaited<ReturnType<typeof prepareCorrection>>> = [];
    for (const c of temporary ? [] : parseMemoryCorrections(raw)) {
      corrections.push(await prepareCorrection(c.old_hint, c.new_fact, params.userMessageId ?? null, c.old_fact_key));
    }
    const applied = tx(() => {
      if (params.canApply && !params.canApply()) return false;
      const before = snapshotForUndo();
      const maxBefore = maxId('memories');
      const ids = commitBatch();
      outcome.applied.memories = ids.slice(0, extractedCount).filter(Boolean).length;
      for (const commit of corrections) commit();
      // 只记本事务新建的行，去重、纠正和共享记忆都使用实际入库值。
      for (const m of cAll<{ id: number; type: string; content: string }>(
        'SELECT id, type, content FROM memories WHERE companion_id = ? AND id > ? ORDER BY id', maxBefore
      )) {
        recordOperation({
          ...led, operationType: 'memory.create', targetTable: 'memories', targetId: m.id,
          after: { type: m.type, content: m.content },
        });
      }
      applyAnalysisResult(raw, result, {
        turn,
        custom: custom || customModeOn(),
        userMessage: params.userMessage,
        userMessageId: params.userMessageId ?? null,
        assistantMessageId: params.assistantMessageId ?? null,
        turnId: params.turnId ?? null,
        generationId: params.generationId ?? null,
        before, attShouldRun, attRaw,
      }, outcome);
      return true;
    });
    if (!applied) return { ...outcome, cancelled: true };

    // 10.5) T03 调度钩子：每 PURSUIT_CHECK_EVERY 个回合检查一次攻略状态机。
    //      主女友 / 已晋升女友 / 已关闭均 no-op（零写库），单女友默认流程零行为变化。
    if(!protect)noteTurnAndMaybeCheck();

    // 11) 偶尔做一次遗忘清理（记忆归档，append-only，放事务外）
    if (turn % 20 === 0) {
      const archived = forgetSweep();
      if (archived > 0) logRelationship('milestone', `记忆整理：归档 ${archived} 条低价值记忆`, null, null, '定期遗忘机制');
    }

    outcome.ok = true;
    return outcome;
  } catch (e) {
    outcome.error = errMsg(e);
    return outcome;
  }
}

/** 每日摘要：跨天后生成昨天的摘要；错过多天会逐天补齐；失败会自动重试 */
export async function maybeGenerateDailySummary(force = false): Promise<string | null> {
  // 失败后 30 分钟内不再重试，避免后台每次 tick 都打模型
  const retryAfter = getCounter(ck('summary_retry_after'));
  if (!force && retryAfter > Date.now()) return null;

  const today = localDateStr();
  let target = today; // force：直接生成今天的
  if (!force) {
    // 最近一天"聊过（≥4 条）但还没有摘要"的日子，最多回看 14 天
    const row = cGet<{ d: string }>(
      `SELECT d FROM (
         SELECT date(created_at, 'localtime') AS d, COUNT(*) AS c FROM messages
         WHERE companion_id = ? AND date(created_at, 'localtime') < ?
         GROUP BY d HAVING c >= 4 ORDER BY d DESC LIMIT 14
       )
       WHERE d NOT IN (SELECT date FROM daily_summaries WHERE companion_id = ?)
       ORDER BY d DESC LIMIT 1`,
      today,
      cId()
    );
    if (!row?.d) return null;
    target = row.d;
  }

  const rows = recentMessagesForSummary(target);
  const lifeEvents = cAll<{ event_type: string; content: string; created_at: string }>(
    "SELECT event_type, content, created_at FROM agent_daily_events WHERE companion_id = ? AND date(created_at, 'localtime') = ? ORDER BY id ASC",
    target
  );
  const lifeLogs = cAll<{ field: string; new_value: string; reason: string | null; created_at: string }>(
    "SELECT field, new_value, reason, created_at FROM life_state_logs WHERE companion_id = ? AND date(created_at, 'localtime') = ? AND field IN ('activity', 'illness', 'care', 'shared_plan', 'shared_ritual', 'shared_place', 'shared_item') ORDER BY id ASC",
    target
  );
  if (rows.length < 4 && !lifeEvents.length && !lifeLogs.length) return null;
  const conversation = rows
    .map((r) => `${r.role === 'user' ? userName() : agentName()}：${truncate(r.content, 300)}`)
    .join('\n');
  const lifeText = [
    ...lifeEvents.map((e) => `她的生活事件（${e.event_type}）：${e.content}`),
    ...lifeLogs.map((l) => `她的生活变化（${l.field}）：${l.new_value}${l.reason ? `；${l.reason}` : ''}`),
  ].join('\n');
  const text = [conversation, lifeText ? `【她自己的日常】\n${lifeText}` : ''].filter(Boolean).join('\n\n');

  try {
    const plain = await chat(buildDailySummaryMessages(text, target), {
      maxTokens: 800,
      temperature: 0.3,
      thinking: false,
      kind: 'analysis',
    });
    if (plain && plain.length > 10) {
      saveDailySummary(target, maskTopics(plain.slice(0, 800)), { messages: rows.length, lifeEvents: lifeEvents.length, lifeChanges: lifeLogs.length });
      logRelationship('milestone', `生成 ${target} 的每日摘要`, null, null, '每日摘要把对话压缩为长期记忆');
      return maskTopics(plain);
    }
  } catch {
    /* 失败：下面统一安排重试 */
  }
  setCounter(ck('summary_retry_after'), Date.now() + 30 * 60 * 1000);
  return null;
}

/** 供前端展示：当前累积层进度（性格页） */
export function personalitySignalSnapshot() {
  return signalProgress();
}