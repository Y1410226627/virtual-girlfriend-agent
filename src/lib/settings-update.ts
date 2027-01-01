import { getSetting, setSetting, bumpCounter, SECRET_SETTING_KEYS, looksLikeMask, tx } from './db';
import { setUserName, setPersonaField } from './relationship';
import { clamp } from './utils';
import { recordKeyHost, syncActiveProfileFields, seedProfilesIfEmpty } from './profiles';
import { setCycleEnabled } from './life';
import { providerSettingsError } from './provider-settings';

const EDITABLE = new Set([
  'agent_name',
  'user_name',
  'user_profile',
  'agent_story',
  'personality_openness',
  'proactive_frequency',
  'quiet_start',
  'quiet_end',
  'dnd',
  'stage_dwell_days',
  'context_size',
  'memory_top_k',
  'scene_mode',
  'custom_mode',
  'life_enabled',
  'cycle_enabled',
  'life_share_chance',
  'llm_base_url',
  'llm_api_key',
  'llm_model',
  'llm_analysis_model',
  'embedding_model',
  'embedding_base_url',
  'embedding_api_key',
  'analysis_thinking',
  // 语音（TTS）
  'tts_enabled',
  'tts_base_url',
  'tts_api_key',
  'tts_model',
  'tts_voice',
  // 她的照片（图片生成）
  'img_enabled',
  'img_base_url',
  'img_api_key',
  'img_model',
  // 语音输入（ASR：你说话转文字）
  'asr_enabled',
  'asr_base_url',
  'asr_api_key',
  'asr_model',
]);

// 需要"掩码值不回写"保护的敏感键：与回传掩码共用 db 的同一份清单
const SECRET_KEYS = SECRET_SETTING_KEYS;

// 显式"清除已保存 Key"的哨兵值：把某个 Key 传成它（或放进 body.clear_keys）即表示
// "删除已保存的 Key、回退到环境变量"。单独的空串仍然表示"保持不变"（防误清空丢失明文）。
const CLEAR_TOKEN = '__clear__';

export function updateSettings(incoming: Record<string, unknown>, rawClear: unknown) {
  const changed: string[] = [];
  const cleared: string[] = [];
  // 显式"清除已保存 Key"：body.clear_keys = ['llm_api_key']，或对某个 Key 传 CLEAR_TOKEN。
  const clearSet = new Set<string>();
  if (Array.isArray(rawClear)) {
    for (const k of rawClear) if (typeof k === 'string' && SECRET_KEYS.includes(k)) clearSet.add(k);
  }
  const error = providerSettingsError(incoming, clearSet);
  if (error) return { error };
  return tx(() => {
    const RANGE: Record<string, [number, number]> = {
      context_size: [2, 60],
      memory_top_k: [3, 30],
      stage_dwell_days: [0, 30],
      personality_openness: [0, 2],
    };
    for (const [k, v] of Object.entries(incoming || {})) {
      if (!EDITABLE.has(k)) continue;
      // 敏感键三态：清除（CLEAR_TOKEN / clear_keys）→ 保持（空串、掩码值）→ 保存明文。
      // "空 = 保持不变"是为了避免用户清空输入框时把已保存的真实 Key 覆盖成空 → 明文永久丢失；
      // 真正想"改用环境变量"时请显式传 CLEAR_TOKEN 或 clear_keys。
      if (SECRET_KEYS.includes(k)) {
        if (clearSet.has(k) || String(v) === CLEAR_TOKEN) {
          setSetting(k, ''); // 空值 → 回退环境变量（llmConfig 的"空→env"语义）
          changed.push(k);
          cleared.push(k);
          continue;
        }
        if (looksLikeMask(String(v ?? '').trim()) || !String(v ?? '').trim()) continue;
      }
      let value: string;
      if (k in RANGE) {
        // 数值型键：越界钳制，非数字跳过
        const n = Number(v);
        if (!isFinite(n)) continue;
        value = String(clamp(n, RANGE[k]![0], RANGE[k]![1]));
      } else if (k === 'quiet_start' || k === 'quiet_end') {
        const s = String(v ?? '');
        if (!/^\d{1,2}:\d{2}$/.test(s)) continue;
        value = s;
      } else if (k === 'llm_base_url') {
        const s = String(v ?? '').trim();
        if (!s && !process.env.LLM_BASE_URL) continue;
        value = s;
      } else if (k === 'embedding_base_url' || k === 'tts_base_url' || k === 'img_base_url' || k === 'asr_base_url') {
        // 语音/图片/语音输入接口地址：允许留空（= 关闭该功能，走优雅降级），填了才校验协议
        const s = String(v ?? '').trim();
        value = s;
      } else {
        value = typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v ?? '');
      }
      setSetting(k, SECRET_KEYS.includes(k) ? value.trim() : value);
      changed.push(k);
    }
    // 只出现在 clear_keys 里、未出现在 incoming 的键也要清
    for (const k of clearSet) {
      if (cleared.includes(k)) continue;
      setSetting(k, '');
      changed.push(k);
      cleared.push(k);
    }
    if ('agent_name' in (incoming || {})) setPersonaField('agent_name', String(incoming.agent_name || ''));
    if ('agent_story' in (incoming || {})) setPersonaField('self_story', String(incoming.agent_story || ''));
    if ('user_name' in (incoming || {})) setUserName(String(incoming.user_name || ''));

    // P0-13：保存/清除 Key 时记录它的归属 host（URL 与凭据绑定）。
    // 同一次请求同时提交 URL 与 Key 时，"当前 base_url"就是新 URL → 视为用户意图、更新绑定。
    const effLlmBase = getSetting('llm_base_url') || process.env.LLM_BASE_URL || '';
    const effEmbBase = getSetting('embedding_base_url') || effLlmBase;
    if (changed.includes('llm_api_key')) {
      recordKeyHost('llm', cleared.includes('llm_api_key') ? '' : effLlmBase);
    }
    if (changed.includes('embedding_api_key')) {
      recordKeyHost('embedding', cleared.includes('embedding_api_key') ? '' : effEmbBase);
    }

    // 改模型 / 向量相关设置后，让缓存按新配置重建，确保立即生效
    if (changed.some((k) => k.startsWith('llm_') || k.startsWith('embedding_') || k === 'analysis_thinking')) {
      bumpCounter('config_version', 1);
    }
    if ('cycle_enabled' in (incoming || {})) {
      setCycleEnabled(String(incoming.cycle_enabled) === 'true');
    }

    // P1-42 双事实源归一：保存了高级设置（llm_* / embedding_*）且存在激活档案时，
    // 同步写穿到该档案，保证"高级设置"与"当前档案"两边一致（否则 targetsFor 会调用档案里的旧值）。
    const llmTouched = changed.some((k) => k.startsWith('llm_') || k.startsWith('embedding_'));
    if (llmTouched) seedProfilesIfEmpty();
    const syncedProfile = llmTouched ? syncActiveProfileFields(changed) : null;

    return { changed, cleared, syncedProfile };
  });
}
