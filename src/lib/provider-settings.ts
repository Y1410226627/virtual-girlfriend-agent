import { getSetting, looksLikeMask } from './db';
import { addressError, chatBaseError, providerBase, sameOrigin } from './provider-url';

const services = { llm: '聊天', embedding: '向量', tts: '朗读', asr: '语音识别', img: '图片' };

// 先校验整组地址和凭据，再写入。避免新 Key 落到旧 URL 或旧 Key 被带到新服务。
export function providerSettingsError(values: Record<string, unknown>, clear: Set<string>): string | null {
  const current = getSetting('llm_base_url') || process.env.LLM_BASE_URL || '';
  const next = String(values.llm_base_url ?? current).trim() || process.env.LLM_BASE_URL || '';
  for (const [kind, label] of Object.entries(services)) {
    const address = kind + '_base_url';
    const secret = kind + '_api_key';
    const old = getSetting(address) || '';
    const changedUrl = address in values;
    const url = changedUrl ? String(values[address] ?? '').trim() : old;
    if (changedUrl && (typeof values[address] !== 'string' || (kind === 'llm' && !url && current && !next))) {
      return label + '接口 · ' + addressError;
    }
    if (changedUrl && url) {
      const error = kind === 'llm' ? chatBaseError(url) : providerBase(url) ? null : addressError;
      if (error) return label + '接口 · ' + error;
    }
    const before = kind === 'llm' ? current : old || (kind === 'embedding' ? current : '');
    const after = kind === 'llm' ? next : url || (kind === 'embedding' ? next : '');
    const key = String(values[secret] ?? '').trim();
    if (clear.has(secret) || key === '__clear__' || (key && !looksLikeMask(key))) continue;
    if (before !== after && !sameOrigin(before, after) && getSetting(secret)) {
      return label + '服务地址已变化，请重新填写对应 Key 或先清除旧 Key。本次没有保存任何改动。';
    }
  }
  return null;
}
