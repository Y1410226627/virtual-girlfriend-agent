// LLM 客户端公共入口
import { getCounter, getSetting } from './db';
import { localDateStr } from './utils';
import { targetsFor } from './llm-core';
export { chat, chatJson, testTarget } from './llm-request';
export { cleanContent } from './llm-stream';

// 对外保持原样：类型与子模块导出的函数仍可从 '@/lib/llm' 取得
export type { ChatMessage, ChatOptions, MessageContentPart, TextContentPart, ImageUrlContentPart } from './llm-core';
export { contentText, hasImageParts, stripImagesToText, IMAGE_PLACEHOLDER } from './llm-core';
export { chatStream, filterThinkDelta } from './llm-stream';
export type { ThinkDeltaState } from './llm-stream';
export { localEmbedding, embed, embedOne, embeddingMode } from './llm-embedding';

export function usageToday() {
  // 与 bumpUsage 一致，用本地日期 key（东八区 0:00-8:00 不能记到前一天）
  const day = localDateStr();
  const chat = getCounter(`llm_calls_chat_${day}`);
  const analysis = getCounter(`llm_calls_analysis_${day}`);
  const embedding = getCounter(`llm_calls_embedding_${day}`);
  const fbAt = getCounter('last_fallback_at');
  return {
    day,
    chat,
    analysis,
    embedding,
    total: getCounter(`llm_calls_${day}`),
    lastFallback: fbAt > 0 ? { label: getSetting('last_fallback_label') || '备用模型', at: fbAt } : null,
  };
}

export function lastUsedTarget() {
  return globalThis.__gfLastTarget || null;
}

/** 自检用：当前"陪聊 / 分析"两条链实际会用的模型（验证分析模型是否真的接上了） */
export function routePreview(): { chat: string[]; analysis: string[] } {
  const pick = (kind: 'chat' | 'analysis') => {
    try {
      return targetsFor(kind).map((t) => `${t.label || t.model}·${t.model}`);
    } catch {
      return [] as string[];
    }
  };
  return { chat: pick('chat'), analysis: pick('analysis') };
}

