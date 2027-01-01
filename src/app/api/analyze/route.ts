// 后台分析接口：入队即返回（不阻塞聊天），前端轮询 GET 看进度
import { enqueueAnalysis, analysisQueueStatus } from '@/lib/analysisQueue';
import { getRelationshipState } from '@/lib/relationship';
import { getAttachmentState, attachmentStyle } from '@/lib/attachment';
import { personalityMap } from '@/lib/personality';
import { ATTACHMENT_STYLES } from '@/lib/types';
import { round1 } from '@/lib/utils';
import { cGet } from '@/lib/db';
import { withRequestCompanion } from '@/lib/companion';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** 请求体：兼容旧客户端（只信消息 id，文本参数一律忽略） */
type ReqBody = {
  userMessage?: unknown;
  assistantMessage?: unknown;
  userMessageId?: unknown;
  assistantMessageId?: unknown;
};

/** 当前状态快照（给前端提示用） */
function snapshot() {
  const rel = getRelationshipState();
  const att = getAttachmentState();
  return {
    mood: rel.mood,
    stage: rel.stage,
    intimacy: round1(rel.intimacy),
    emotional_balance: round1(rel.emotional_balance),
    unresolved_tension: round1(rel.unresolved_tension),
    repair_credit: round1(rel.repair_credit),
    conflict_state: rel.conflict_state,
    attachment_style: ATTACHMENT_STYLES[attachmentStyle()] || attachmentStyle(),
    anxiety: round1(att.anxiety),
    avoidance: round1(att.avoidance),
    personality: personalityMap(),
  };
}

export async function GET(req: Request) {
  // T02 收尾 D2：按请求所指伴侣返回分析进度 + 状态快照
  return withRequestCompanion(req, () => {
    const raw = new URL(req.url).searchParams.get('jobId');
    const jobId = raw === null ? undefined : Number(raw);
    if (jobId !== undefined && (!Number.isSafeInteger(jobId) || jobId <= 0))
      return Response.json({ error:'无效的分析任务编号' }, {status:400});
    const st = analysisQueueStatus(jobId);
    return Response.json(jobId && st.jobStatus !== 'done' ? st : {...st, updated:snapshot()},
      {headers:{'Cache-Control':'private, no-store'}});
  });
}

export async function POST(req: Request) {
  return withRequestCompanion(req, async () => {
    let body: ReqBody = {};
    try {
      body = await req.json();
    } catch {
      return Response.json({ error: '无效请求' }, { status: 400 });
    }
    // 兼容旧客户端：只信 userMessageId/assistantMessageId，文本参数忽略（分析时从 messages 表读真实文本）。
    // 缺 id 一律 400；无 turn/generation 的旧任务由队列侧放宽为"assistant 消息存在即可"。
    const rawUid = body?.userMessageId;
    const rawAid = body?.assistantMessageId;
    const userMessageId = rawUid != null && Number.isInteger(Number(rawUid)) ? Number(rawUid) : null;
    const assistantMessageId = rawAid != null && Number.isInteger(Number(rawAid)) ? Number(rawAid) : null;
    if (!userMessageId || !assistantMessageId || userMessageId < 0 || assistantMessageId < 0) {
      return Response.json({ error: '缺少 userMessageId / assistantMessageId' }, { status: 400 });
    }

    // 重试复用原任务，防止再次应用同一轮的记忆和关系变化。
    const existing = cGet<{id:number}>(
      'SELECT id FROM analysis_jobs WHERE companion_id = ? AND user_message_id = ? AND assistant_message_id = ? ORDER BY id DESC LIMIT 1',
      userMessageId, assistantMessageId
    );
    if (existing) return Response.json({queued:true, jobId:existing.id, pending:analysisQueueStatus().pending});
    const binding = cGet<{turnId:number; generationId:number; userId:number}>(
      `SELECT t.id turnId, g.id generationId, t.user_message_id userId FROM message_generations g
       JOIN conversation_turns t ON t.id = g.turn_id AND t.companion_id = g.companion_id
       WHERE g.companion_id = ? AND g.assistant_message_id = ?`, assistantMessageId
    );
    if (binding && binding.userId !== userMessageId) return Response.json({error:'消息不属于同一轮对话'}, {status:400});
    if (!binding && !cGet(
      `SELECT 1 FROM messages a JOIN messages u ON a.companion_id = u.companion_id
       WHERE a.companion_id = ? AND a.id = ? AND a.role = 'assistant' AND u.id = ? AND u.role = 'user'
       AND u.id = (SELECT max(id) FROM messages WHERE companion_id = a.companion_id AND role = 'user' AND id < a.id)`,
      assistantMessageId, userMessageId
    )) return Response.json({error:'找不到对应对话'}, {status:400});
    const { pending, jobId } = enqueueAnalysis({userMessageId, assistantMessageId, turnId:binding?.turnId, generationId:binding?.generationId});
    return Response.json({queued:true, pending, jobId});
  });
}
