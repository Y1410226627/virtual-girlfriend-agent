// QQ 指令：/状态 /记忆 /日记 /提醒 /关系 /帮助 只读；/模型 用于查看/切换已保存的模型档案。
// 设计：除 /模型 外不写任何数据、不调模型；/模型 也只允许在已保存档案之间切换，不接受任意 URL/Key。
import { cAll } from '@/lib/db';
import { withCompanion } from '@/lib/companion-context';
import { isBridgeAuthorized, qqCompanionId, qqOwnerOpenId } from '@/lib/qq/auth';
import { getRelationshipState } from '@/lib/relationship';
import { stageOf } from '@/lib/stages';
import { computeDoki } from '@/lib/doki';
import { getActivity, getLocation, getActiveEvent } from '@/lib/life';
import { listReminders } from '@/lib/reminders';
import { ftsMemoryHits } from '@/lib/memory-fts';
import { activeProfile, applyProfile, listProfiles } from '@/lib/profiles';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HELP = [
  '她 · 可用指令',
  '/状态 她现在在做什么、心情如何',
  '/记忆 关键词 查一件她记得的事（不带词看最近的）',
  '/日记 她最近写的日记',
  '/提醒 她答应过你的提醒',
  '/关系 关系阶段与心动指数',
  '/模型 查看/切换对话模型：/模型 2',
  '/帮助 这条说明',
].join('\n');

function clip(text: string, max: number): string {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

function replyModels(arg: string): string {
  try {
    const profiles = listProfiles();
    if (!profiles.length) return '还没有保存任何模型档案，请先到网页设置里添加。';
    const active = activeProfile();
    if (!arg) {
      return [
        '可切换的模型：',
        ...profiles.map(
          (p, i) => `${i + 1}. ${clip(p.label, 30)}（${clip(p.chat_model, 40)}）${active?.id === p.id ? ' ← 当前' : ''}`
        ),
        '',
        '发送 /模型 序号 切换，例如 /模型 2',
      ].join('\n');
    }
    let target: (typeof profiles)[number] | null = null;
    if (/^\d+$/.test(arg)) {
      target = profiles[Number(arg) - 1] || null;
    } else {
      const exact = profiles.filter((p) => p.label === arg);
      const partial = profiles.filter((p) => p.label.includes(arg));
      const matches = exact.length ? exact : partial;
      if (matches.length > 1) {
        return `有 ${matches.length} 个档案都匹配「${clip(arg, 20)}」，请用序号切换：\n${profiles
          .map((p, i) => `${i + 1}. ${clip(p.label, 30)}（${clip(p.chat_model, 40)}）`)
          .join('\n')}`;
      }
      target = matches[0] || null;
    }
    if (!target) return `没找到「${clip(arg, 20)}」这个模型档案，发 /模型 看列表。`;
    if (active?.id === target.id) return `当前已经是「${clip(target.label, 30)}」（${clip(target.chat_model, 40)}）。`;
    if (!applyProfile(target.id)) return '切换失败，档案可能已被删除，发 /模型 看列表。';
    return `已切换到「${clip(target.label, 30)}」（${clip(target.chat_model, 40)}）。\n下一条消息开始生效；如果连不上，发 /模型 换回来。`;
  } catch {
    return '模型档案暂时读不出来，晚点再试。';
  }
}

function replyStatus(): string {
  try {
    const rel = getRelationshipState();
    const act = getActivity();
    const loc = getLocation();
    const evt = getActiveEvent();
    const stage = stageOf(rel.stage);
    const lines = [
      `她现在在${clip(loc.current_location || '家', 20)}，${clip(act.current_activity || '发呆', 30)}。`,
      `心情：${rel.mood || '平静'} · 关系阶段：${stage.name}`,
    ];
    if (evt) {
      const end = evt.expected_end_at ? `（预计 ${fmtTime(evt.expected_end_at)} 结束）` : '';
      lines.push(`正在：${clip(evt.activity, 30)}${end}`);
    }
    return lines.join('\n');
  } catch {
    return '她现在有点不方便说状态，晚点再问我吧。';
  }
}

function replyRelation(): string {
  try {
    const rel = getRelationshipState();
    const stage = stageOf(rel.stage);
    const doki = computeDoki({
      intimacy: rel.intimacy,
      trust: rel.trust,
      emotional_balance: rel.emotional_balance,
      repair_credit: rel.repair_credit,
      unresolved_tension: rel.unresolved_tension,
      stage: rel.stage,
    });
    const lines = [
      `你们的关系：${stage.name}（亲密度 ${Math.round(Number(rel.intimacy))} / 信任 ${Math.round(Number(rel.trust))}）`,
      `心动指数：Lv.${doki.level}「${doki.title}」 ${Math.round(doki.score)} 分`,
    ];
    if (rel.conflict_state && rel.conflict_state !== 'none') lines.push('最近有一点小摩擦，哄哄她吧。');
    return lines.join('\n');
  } catch {
    return '关系状态暂时读不出来，晚点再试。';
  }
}

function replyMemories(arg: string): string {
  try {
    if (arg) {
      const ids = [...ftsMemoryHits([arg], cIdSafe(), 10).keys()];
      const byId = ids.length
        ? cAll<{ id: number; type: string; content: string }>(
            `SELECT id, type, content FROM memories
              WHERE companion_id = ? AND status = 'active' AND id IN (${ids.map(() => '?').join(',')})`,
            ...ids
          )
        : [];
      const ordered = ids.map((id) => byId.find((r) => Number(r.id) === id)).filter(Boolean) as Array<{
        id: number;
        type: string;
        content: string;
      }>;
      const rows = ordered.length
        ? ordered.slice(0, 3)
        : cAll<{ id: number; type: string; content: string }>(
            `SELECT id, type, content FROM memories
              WHERE companion_id = ? AND status = 'active' AND content LIKE ? ESCAPE '\\'
              ORDER BY importance DESC, id DESC LIMIT 3`,
            `%${escapeLike(arg)}%`
          );
      if (!rows.length) return `她好像没有关于「${clip(arg, 20)}」的记忆。`;
      return [
        `她记得：`,
        ...rows.map((r) => `· ${clip(r.content, 90)}`),
      ].join('\n');
    }
    const rows = cAll<{ id: number; type: string; content: string }>(
      `SELECT id, type, content FROM memories
        WHERE companion_id = ? AND status = 'active'
        ORDER BY importance DESC, id DESC LIMIT 5`
    );
    if (!rows.length) return '她还没记住什么，跟她多聊聊吧。';
    return ['她最近记得：', ...rows.map((r) => `· ${clip(r.content, 90)}`)].join('\n');
  } catch {
    return '记忆暂时读不出来，晚点再试。';
  }
}

function replyDiary(): string {
  try {
    const rows = cAll<{ date: string; content: string }>(
      'SELECT date, content FROM agent_diaries WHERE companion_id = ? ORDER BY date DESC LIMIT 2'
    );
    if (!rows.length) return '她还没写过日记。';
    const parts: string[] = [];
    for (const r of rows) {
      parts.push(`【${String(r.date).slice(5)}】${clip(r.content, 220)}`);
    }
    return ['她最近的日记：', ...parts].join('\n');
  } catch {
    return '日记暂时读不出来，晚点再试。';
  }
}

function replyReminders(): string {
  try {
    const pending = listReminders().filter((r) => r.status === 'pending');
    if (!pending.length) return '她目前没有答应你的提醒。';
    return [
      '她答应提醒你的事：',
      ...pending.slice(0, 5).map((r) => `· ${fmtTime(r.due_at)} ${clip(r.content, 60)}`),
    ].join('\n');
  } catch {
    return '提醒暂时读不出来，晚点再试。';
  }
}

/** 当前伴侣 id（命令路由固定为主女友/配置的 QQ 伴侣） */
function cIdSafe(): number {
  return qqCompanionId();
}

export async function POST(req: Request) {
  if (!isBridgeAuthorized(req)) {
    return Response.json({ ok: false, error: 'unauthorized' }, { status: 401 });
  }
  let body: { text?: unknown; userOpenId?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ ok: false, error: 'invalid_json' }, { status: 400 });
  }
  const text = String(body.text ?? '').trim();
  const userOpenId = String(body.userOpenId ?? '').trim();
  const owner = qqOwnerOpenId();
  if (owner && userOpenId && userOpenId !== owner) {
    return Response.json({ ok: false, error: 'user_not_allowed' }, { status: 403 });
  }
  if (!text) return Response.json({ ok: false, error: 'empty' }, { status: 400 });

  const normalized = text.replace(/^／/, '/');
  const [rawCmd, ...rest] = normalized.split(/\s+/);
  const cmd = String(rawCmd || '').toLowerCase();
  const arg = rest.join(' ').trim();
  const companionId = qqCompanionId();

  const reply = withCompanion(companionId, () => {
    if (cmd === '/状态' || cmd === '/status') return replyStatus();
    if (cmd === '/记忆' || cmd === '/memory') return replyMemories(arg);
    if (cmd === '/日记' || cmd === '/diary') return replyDiary();
    if (cmd === '/提醒' || cmd === '/remind' || cmd === '/reminders') return replyReminders();
    if (cmd === '/关系' || cmd === '/relation') return replyRelation();
    if (cmd === '/模型' || cmd === '/model') return replyModels(arg);
    if (cmd === '/帮助' || cmd === '/help' || cmd === '/?') return HELP;
    return `不认识的指令。\n\n${HELP}`;
  });

  return Response.json({ ok: true, reply });
}
