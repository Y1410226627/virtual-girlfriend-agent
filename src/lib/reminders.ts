import { conversationPolicy, remindersAllowed } from './companion-cues';
import { boundaryIssue, policyHint } from './dialogue-policy';
// 提醒：她答应的"到点提醒你"——解析 → 落库 → 到点由调度器生成她的口吻消息
// 设计参考 AstrBot 的 cron（定时任务落库、启动后同步）+ agent 工具意图：不引入工具循环，
// 用确定性的本地解析识别「提醒我…」，把结果交给我们已有的调度器执行。
import { cAll, cRun, dbAll, dbRun, tx } from './db';
import { cId } from './companion-context';
import { errMsg, nowIso } from './utils';
import { chat } from './llm';
import { buildProactiveMessages } from './prompts';
import { retrieveMemories, formatMemoryBlock } from './memory';
import { getRelationshipState, agentName, userName } from './relationship';
import { saveAssistantMessage, recentActionPhrases, recentReplies } from './engine';
import { personalityMap } from './personality';
import { attachmentStyle } from './attachment';
import { humanizeReply } from './humanize';
import { analyzeProactiveMessage } from './proactive-analysis';
import { formatDueLabel, parseReminder } from './reminder-parse';
import { enqueueQqDelivery } from './qq/outbox';

export interface ReminderRow {
  id: number;
  content: string;
  due_at: string;
  status: string;
  created_at: string;
  sent_at: string | null;
  message_id: number | null;
}

/** 设置页展示：待提醒（按时间升序）+ 最近已提醒 */
export function listReminders(limit = 50): ReminderRow[] {
  const pending = cAll<ReminderRow>(
    `SELECT id, content, due_at, status, created_at, sent_at, message_id FROM reminders
     WHERE companion_id = ? AND status = 'pending' ORDER BY due_at ASC LIMIT ?`,
    limit
  );
  const sent = cAll<ReminderRow>(
    `SELECT id, content, due_at, status, created_at, sent_at, message_id FROM reminders
     WHERE companion_id = ? AND status = 'sent' ORDER BY sent_at DESC LIMIT ?`,
    20
  );
  return [...pending, ...sent];
}

/** 到点未发（调度器每轮取前 3 条；单条失败留到下轮重试） */
export function listDueReminders(now: string = nowIso(), limit = 3): ReminderRow[] {
  return dbAll<ReminderRow>(
    `SELECT id, content, due_at, status, created_at, sent_at, message_id FROM reminders
     WHERE companion_id = ? AND status = 'pending' AND due_at <= ? ORDER BY due_at ASC LIMIT ?`,
    cId(),
    now,
    limit
  );
}

/**
 * 从用户消息创建提醒（幂等：同一条消息重复提交/重新生成不会重复创建）。
 * 返回新提醒 id；不是提醒意图/已存在 → null。
 */
export function createReminderFromMessage(
  userMessageId: number | null | undefined,
  text: string,
  now: Date = new Date()
): number | null {
  return createParsedReminder(userMessageId, parseReminder(text, now));
}

// 和提示词共用同一时间点，避免模型响应耗时导致相对提醒延后。
export function createParsedReminder(userMessageId: number | null | undefined, parsed: ReturnType<typeof parseReminder>) {
  if (!userMessageId || !parsed) return null;
  const res = tx(() => cRun(
    `INSERT OR IGNORE INTO reminders (companion_id, content, due_at, status, source_message_id, created_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`,
    parsed.content,
    parsed.due.toISOString(),
    userMessageId,
    nowIso()
  ));
  return res.changes ? Number(res.lastInsertRowid) : null;
}

export function saveReminder(input: {id?: unknown; content?: unknown; dueAt?: unknown}, now = Date.now()) {
  const content = typeof input?.content === 'string' ? input.content.trim() : '';
  const due = typeof input?.dueAt === 'string' ? Date.parse(input.dueAt) : NaN;
  if (!content || content.length > 80) throw new RangeError('请填写 1 到 80 个字符的提醒内容');
  if (!Number.isFinite(due) || due - now < 30000 || due - now > 30 * 86400000)
    throw new RangeError('请选择 30 秒后、30 天内的提醒时间');
  const id = input.id;
  if (id !== undefined && (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0))
    throw new RangeError('无效的提醒编号');
  const iso = new Date(due).toISOString();
  return tx(() => {
    if (id !== undefined) {
      const res = dbRun("UPDATE reminders SET content = ?, due_at = ? WHERE companion_id = ? AND id = ? AND status = 'pending'",
        content, iso, cId(), id);
      return res.changes ? id : null;
    }
    const res = cRun("INSERT INTO reminders (companion_id, content, due_at, status, created_at) VALUES (?, ?, ?, 'pending', ?)",
      content, iso, nowIso());
    return Number(res.lastInsertRowid);
  });
}

/** 取消一条待提醒；返回 false=不存在/已发送/已取消（避免前端谎报成功） */
export function cancelReminder(id: number): boolean {
  const res = tx(() => cRun(
    "UPDATE reminders SET status = 'cancelled' WHERE companion_id = ? AND id = ? AND status = 'pending'",
    id
  ));
  return res.changes > 0;
}

/** 到点的提醒：用她平时的语气生成一条消息并落库（失败不标记，下轮重试）。
 *  chatFn 仅供测试注入（默认走真实模型链），便于回归"发送后状态流转"而不依赖网络。 */
export async function tickReminders(chatFn: typeof chat = chat): Promise<number> {
  if(!remindersAllowed())return 0;
  const due = listDueReminders();
  let sent = 0;
  for (const r of due) {
    try {
      if(!remindersAllowed())break;
      const text = await composeReminderMessage(r.content, r.due_at, chatFn);
      if (!text || !remindersAllowed()) continue;
      // 消息落库 + 提醒状态流转 + QQ 投递任务同一事务：任何一步失败整体回滚，提醒保持 pending
      const messageId = tx(() => {
        const mid = saveAssistantMessage(text, { isProactive: true });
        // 注意：这里必须用 dbRun 而不是 cRun —— cRun 会把 cId() 注入到第一个占位符，
        // 而本语句第一个占位符在 SET 里，会把 sent_at 写成伴侣 id 并让 WHERE 永不命中（提醒永远 pending）
        const upd = dbRun(
          "UPDATE reminders SET status = 'sent', sent_at = ?, message_id = ? WHERE companion_id = ? AND id = ? AND status = 'pending' AND due_at = ? AND content = ?",
          nowIso(),
          mid,
          cId(),
          r.id, r.due_at, r.content
        );
        if (!upd.changes) throw new Error('reminder_race_or_cancelled'); // 并发下已被别的实例发掉 → 整体回滚
        enqueueQqDelivery(`reminder:${r.id}`, mid);
        return mid;
      });
      void analyzeProactiveMessage(messageId, text).catch((e) => {
        console.warn('[reminders] 分析失败:', errMsg(e));
      });
      sent++;
    } catch (e) {
      // 单条失败不影响其它提醒；保持 pending，下个 tick 重试
      console.warn('[reminders] 发送失败，稍后重试:', errMsg(e));
    }
  }
  return sent;
}

async function composeReminderMessage(content: string, dueAt: string, chatFn: typeof chat): Promise<string> {
  const rel = getRelationshipState();
  let memoryBlock = '';
  try {
    const memories = await retrieveMemories(`${content} 提醒 说好的事`, 3);
    memoryBlock = formatMemoryBlock(memories);
  } catch {
    /* 没有相关记忆也能提醒 */
  }
  const policy=conversationPolicy();
  const messages = buildProactiveMessages({
    style:policy.style,
    kind: 'reminder',
    hoursSinceLast: 0,
    memoryBlock,
    recentActions: recentActionPhrases(6),
    reminderContent: content,
    reminderDueText: formatDueLabel(new Date(dueAt)),
    ignoreOngoingEvent: true,
  });
  let raw = '';
  try {
    messages.push({role:'system',content:policyHint(policy)});
    raw = await chatFn(messages, { maxTokens: 220, temperature: 0.95, thinking: false });
  } catch (e) {
    console.warn('[reminders] 生成失败:', errMsg(e));
    return '';
  }
  const body = String(raw || '').trim();
  if (!body) return '';
  const h = humanizeReply(body, {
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
  if(boundaryIssue(conversationPolicy(),h.text))return '你之前设置的提醒到时间啦。';
  return String(h.text || '').trim();
}
