// 设置：模型档案（随时切换 + 自动备用链）/ 主动频率 / 场景 / 隐私
import { getAllSettings, llmConfig, wipeAllData, cAll, tx, maskSecret, maskSettingsForClient, customModeOn } from '@/lib/db';
import { getPersona, getRelationshipState, saveRelationshipState, logRelationship } from '@/lib/relationship';
import { clamp } from '@/lib/utils';
import { STAGES } from '@/lib/stages';
import { embeddingMode, lastUsedTarget, testTarget, usageToday } from '@/lib/llm';
import {
  listProfiles,
  applyProfile,
  upsertProfile,
  deleteProfile,
  moveProfile,
  saveCurrentAsProfile,
  activeProfile,
  setFallback, fallbackAllowed, profileEditError, getProfile, isUnusedExample,
  healthSnapshot,
  resolveTestTarget,
  keyHostFor,
} from '@/lib/profiles';
import { getPersonalityRows, manualAdjust } from '@/lib/personality';
import { getAttachmentState, setAttachmentAxes } from '@/lib/attachment';
import { setIntimacyState } from '@/lib/intimacy';
import { backfillEmbeddings } from '@/lib/memory';
import { updateSettings } from '@/lib/settings-update';
import { modelConfigured } from '@/lib/llm-core';
import { envChatKey } from '@/lib/provider-url';
import { withRequestCompanion } from '@/lib/companion';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// 对外返回设置：全部敏感 Key 由 db 的统一清单掩码（模型 / 向量 / 语音合成 / 生图 / 语音识别）
const maskedSettings = (settings: Record<string, string>) => maskSettingsForClient(settings);

// 对外返回的模型档案一律打码，避免明文 Key 泄露
const maskedProfiles = () =>
  listProfiles().map((p) => ({
    ...p,
    fallbackAllowed: fallbackAllowed(p),
    example: isUnusedExample(p),
    api_key: maskSecret(p.api_key),
    embedding_api_key: maskSecret(p.embedding_api_key),
  }));

export async function GET(req: Request) {
  // T02 收尾 D2：settings 表本身是全局的（getAllSettings/setSetting 不随伴侣变化），
  // 但 persona 等按伴侣隔离的数据需落到请求所指伴侣，故整体包裹在伴侣上下文内。
  return withRequestCompanion(req, () => {
  const settings = getAllSettings();
  const cfg = llmConfig();
  const persona = getPersona();
  return Response.json({
    settings: maskedSettings(settings),
    persona,
    effective: {
      baseUrl: cfg.baseUrl,
      model: cfg.model,
      analysisModel: cfg.analysisModel,
      embeddingModel: cfg.embeddingModel,
      embeddingBaseUrl: cfg.embeddingBaseUrl,
      hasKey: !!cfg.apiKey,
      configured: modelConfigured(),
      keyFromEnv: !settings.llm_api_key && !!cfg.apiKey,
      baseUrlFromEnv: !settings.llm_base_url && !!process.env.LLM_BASE_URL,
      embeddingMode: embeddingMode(),
      analysisThinking: cfg.analysisThinking,
      activeProfile: activeProfile()?.label || null,
      lastUsed: lastUsedTarget(),
      // Key 归属 host（P0-13）：前端据此在"改了 URL 但没重输 Key"时给出提示
      keyHost: keyHostFor('llm'),
      embeddingKeyHost: keyHostFor('embedding'),
    },
    profiles: maskedProfiles(),
    usage: usageToday(),
    health: healthSnapshot(),
  });
  });
}

export async function PUT(req: Request) {
  return withRequestCompanion(req, async () => {
  const body = await req.json().catch(() => ({}));
  const incoming = body?.settings && typeof body.settings === 'object' ? body.settings : body;
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) {
    return Response.json({ error: '设置格式无效' }, { status: 400 });
  }
  const result = updateSettings(incoming, body?.clear_keys);
  if ('error' in result) return Response.json(result, { status: 400 });
  return Response.json({
    ok: true,
    ...result,
    settings: maskedSettings(getAllSettings()),
    profiles: maskedProfiles(),
  });
  });
}

export async function POST(req: Request) {
  return withRequestCompanion(req, async () => {
  const body = await req.json().catch(() => ({}));
  const action = String(body?.action || '');

  if (action === 'set_fallback') {
    const ok = typeof body.allow === 'boolean' && setFallback(Number(body.id), body.allow);
    return Response.json(ok ? { ok } : { error: '请先完善档案' }, { status: ok ? 200 : 400 });
  }

  if (action === 'apply_profile') {
    const id = Number(body.id);
    const ok = applyProfile(id);
    return Response.json({
      ok,
      message: ok ? `已切换到「${activeProfile()?.label}」，立即生效` : '档案不存在',
      profiles: maskedProfiles(),
      effective: {
        baseUrl: llmConfig().baseUrl,
        model: llmConfig().model,
        analysisModel: llmConfig().analysisModel,
        embeddingMode: embeddingMode(),
      },
    });
  }

  if (action === 'save_profile' || action === 'update_profile') {
    const label = String(body.label || '').trim();
    const baseUrl = String(body.base_url || '').trim();
    const chatModel = String(body.chat_model || '').trim();
    if (!label || !baseUrl || !chatModel) return Response.json({ error: '名称、接口地址、模型名都不能为空' }, { status: 400 });
    const previous = body.id ? getProfile(Number(body.id)) : undefined;
    if ((body.id || action === 'update_profile') && !previous) return Response.json({ error: '档案不存在' }, { status: 404 });
    const draft = {
      id: body.id ? Number(body.id) : undefined,
      label,
      base_url: baseUrl.replace(/\/+$/, ''),
      api_key: String(body.api_key || '').trim(),
      chat_model: chatModel,
      analysis_model: String(body.analysis_model || chatModel),
      embedding_base_url: body.embedding_base_url !== undefined ? String(body.embedding_base_url) : undefined,
      embedding_api_key: body.embedding_api_key !== undefined ? String(body.embedding_api_key) : undefined,
      embedding_model: body.embedding_model !== undefined ? String(body.embedding_model) : undefined,
      note: body.note !== undefined ? String(body.note) : undefined,
    };
    const error = profileEditError(previous, draft);
    if (error) return Response.json({ error }, { status: 400 });
    const first = !modelConfigured();
    const id = tx(() => {
      const saved = upsertProfile(draft);
      if (saved && first) applyProfile(saved, true);
      return saved;
    });
    if (!id) return Response.json({ error: '档案保存失败' }, { status: 400 });
    return Response.json({ ok: true, id, profiles: maskedProfiles() });
  }

  if (action === 'save_current') {
    const label = String(body.label || '').trim() || `当前配置 ${new Date().toLocaleDateString('zh-CN')}`;
    const id = saveCurrentAsProfile(label, body.note ? String(body.note) : undefined);
    if (!id) return Response.json({ error: '请先配置有效的聊天接口' }, { status: 400 });
    return Response.json({ ok: true, id, profiles: maskedProfiles() });
  }

  if (action === 'delete_profile') {
    const ok = deleteProfile(Number(body.id));
    return Response.json({ ok, profiles: maskedProfiles(), activeProfile: activeProfile()?.label || null });
  }

  if (action === 'move_profile') {
    moveProfile(Number(body.id), Number(body.dir) < 0 ? -1 : 1);
    return Response.json({ ok: true, profiles: maskedProfiles() });
  }

  if (action === 'test_profile') {
    // P1-58：传了 id 但找不到档案 → 404，绝不退化成"测试当前配置"（否则用户以为测的是该档案）
    let src: { baseUrl: unknown; apiKey: unknown; model: unknown; label: unknown };
    if (body.id) {
      const p = listProfiles().find((x) => x.id === Number(body.id));
      if (!p) return Response.json({ error: '档案不存在' }, { status: 404 });
      src = { baseUrl: p.base_url, apiKey: p.is_default && p.base_url === llmConfig().baseUrl ? llmConfig().apiKey : p.api_key || envChatKey(p.base_url), model: p.chat_model, label: p.label };
    } else {
      src = { baseUrl: body.base_url, apiKey: body.api_key, model: body.chat_model, label: body.label };
    }
    // 统一走纯函数校验：地址必须是合法的 http(s) URL；
    // 自定地址且未带 Key 时不回落服务端保存的 Key（防止真实 Key 被发往任意地址）
    if (!body.id && 'base_url' in body && !String(body.base_url || '').trim()) {
      return Response.json({ error: '请输入接口地址' }, { status: 400 });
    }
    const resolved = resolveTestTarget(src, {
      baseUrl: llmConfig().baseUrl,
      apiKey: llmConfig().apiKey,
      model: llmConfig().model,
    });
    if (!resolved.ok) return Response.json({ ok: false, error: resolved.error }, { status: 400 });
    const r = await testTarget(resolved.target, { timeoutMs: Math.min(30000, Math.max(1000, Number(body.timeoutMs) || 15000)) });
    return Response.json({ ok: r.ok, result: r });
  }

  if (action === 'rebuild_embeddings') {
    // 换向量模型/接口后，把全部记忆向量按当前模型重算（也补齐缺失的）
    const limit = Math.min(2000, Math.max(50, Number(body.limit) || 400));
    let total = 0;
    for (let i = 0; i < 40; i++) {
      const n = await backfillEmbeddings(50);
      total += n;
      if (n < 50 || total >= limit) break;
    }
    return Response.json({ ok: true, count: total, limit });
  }

  if (action === 'custom_values') {
    // 只有开启自定义模式才允许数值直控
    if (!customModeOn()) return Response.json({ error: '先打开自定义模式' }, { status: 400 });
    // 自定义模式：数值直控（全部钳制到合法范围；不改动任何开关与配置）
    const v = (body.values && typeof body.values === 'object' ? body.values : {}) as Record<string, unknown>;
    const numOr = (x: unknown, d: number) => {
      // 空 = 保持原值：Number('') === 0，若不先拦下会把数值静默归零
      if (x === '' || x === null || x === undefined) return d;
      if (typeof x === 'string' && x.trim() === '') return d;
      const n = Number(x);
      return isFinite(n) ? n : d;
    };
    const rel = getRelationshipState();
    if (v.intimacy !== undefined) rel.intimacy = clamp(numOr(v.intimacy, Number(rel.intimacy)), 0, 100);
    if (v.trust !== undefined) rel.trust = clamp(numOr(v.trust, Number(rel.trust)), 0, 100);
    if (v.emotional_balance !== undefined) rel.emotional_balance = clamp(numOr(v.emotional_balance, Number(rel.emotional_balance)), -100, 100);
    if (v.unresolved_tension !== undefined) rel.unresolved_tension = clamp(numOr(v.unresolved_tension, Number(rel.unresolved_tension)), 0, 100);
    if (v.repair_credit !== undefined) rel.repair_credit = clamp(numOr(v.repair_credit, Number(rel.repair_credit)), 0, 100);
    if (v.mood !== undefined && String(v.mood).trim()) rel.mood = String(v.mood).trim().slice(0, 12);
    if (v.stage !== undefined) {
      const st = clamp(Math.round(numOr(v.stage, Number(rel.stage))), 0, STAGES.length - 1);
      if (st !== Number(rel.stage)) {
        rel.stage = st;
        rel.stage_entered_at = new Date().toISOString();
        rel.stage_cap_since = null;
        rel.pending_stage_confirm = 0;
        rel.pending_relationship_talk = 0;
      }
      // 阶段与亲密度区间保持一致：把亲密度钳制到目标阶段 [min,max]
      rel.intimacy = clamp(Number(rel.intimacy), STAGES[st]!.min, STAGES[st]!.max);
    }
    saveRelationshipState(rel);

    const pv = (v.personality && typeof v.personality === 'object' ? v.personality : {}) as Record<string, unknown>;
    const personalityRows = getPersonalityRows();
    for (const dim of ['warmth', 'playfulness', 'romance', 'directness', 'independence', 'emotional_intensity']) {
      if (pv[dim] === undefined) continue;
      // 空值保持"当前值"（而非硬编码 50），与"空 = 不修改"的语义一致
      const cur = Number(personalityRows.find((r) => r.dimension === dim)?.value ?? 50);
      manualAdjust(dim, numOr(pv[dim], cur), '自定义模式：数值直控');
    }

    if (v.anxiety !== undefined || v.avoidance !== undefined) {
      const cur = getAttachmentState();
      setAttachmentAxes(
        numOr(v.anxiety, Number(cur.anxiety)),
        numOr(v.avoidance, Number(cur.avoidance)),
        '自定义模式：数值直控',
        '用户在设置页手动设定'
      );
    }

    if (v.libido !== undefined || v.intimacy_need !== undefined || v.sexual_satisfaction !== undefined || v.sexual_stress !== undefined) {
      // setIntimacyState 内部的 Number('')===0 会把清空的框归零：这里先剔除空值，只提交真正填写过的字段
      const iv: Parameters<typeof setIntimacyState>[0] = {};
      for (const k of ['libido', 'intimacy_need', 'sexual_satisfaction', 'sexual_stress'] as const) {
        const raw = v[k];
        if (raw === undefined || (typeof raw === 'string' && raw.trim() === '')) continue;
        const n = Number(raw);
        if (isFinite(n)) iv[k] = n;
      }
      if (Object.keys(iv).length) setIntimacyState(iv);
    }

    logRelationship('milestone', '自定义模式：数值已按设定更新', null, null, '用户在设置页直控');
    return Response.json({ ok: true });
  }

  if (action === 'reset') {
    if (body.confirm !== 'RESET') return Response.json({ error: '缺少确认（confirm=RESET）' }, { status: 400 });
    const keepSettings = body.keepSettings !== false;
    wipeAllData(keepSettings);
    return Response.json({ ok: true, message: keepSettings ? '已清空记忆、性格、依恋、关系与聊天记录（设置保留）' : '已恢复初始状态（包含设置）' });
  }

  if (action === 'export') {
    const data: Record<string, unknown> = {
      schema_version: 1,
      exported_at: new Date().toISOString(),
      persona: getPersona(),
      user: { name: getAllSettings().user_name },
      relationship_state: getRelationshipState(),
      attachment_state: getAttachmentState(),
      personality_state: getPersonalityRows(),
      // 导出的文件可能被分享：Key 同样只给掩码
      settings: maskedSettings(getAllSettings()),
      model_profiles: listProfiles().map((p) => ({
        ...p,
        api_key: maskSecret(p.api_key),
        embedding_api_key: maskSecret(p.embedding_api_key),
      })),
    };
    for (const t of [
      'agent_diaries',
      'companion_cues',
      'reminders',
      'kb_docs',
      'kb_chunks',
      'messages',
      'memories',
      'relationship_logs',
      'emotional_bank',
      'daily_summaries',
      'events',
      'personality_logs',
      'personality_signals',
      'personality_snapshots',
      'attachment_logs',
      'attachment_signals',
      'conflict_logs',
      'proactive_messages',
    ]) {
      data[t] = cAll(`SELECT * FROM ${t} WHERE companion_id = ?`);
    }
    return Response.json({ ok: true, data });
  }

  return Response.json({ error: '未知操作' }, { status: 400 });
  });
}