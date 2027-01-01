// LLM 客户端公共入口
export { usageToday, lastUsedTarget, routePreview } from './llm-core';
export { chat, chatJson, testTarget } from './llm-request';
export { cleanContent } from './llm-stream';

// 对外保持原样：类型与子模块导出的函数仍可从 '@/lib/llm' 取得
export type { ChatMessage, ChatOptions, MessageContentPart, TextContentPart, ImageUrlContentPart } from './llm-core';
export { contentText, hasImageParts, stripImagesToText, IMAGE_PLACEHOLDER } from './llm-core';
export { chatStream, filterThinkDelta } from './llm-stream';
export type { ThinkDeltaState } from './llm-stream';
export { localEmbedding, embed, embedOne, embeddingMode } from './llm-embedding';
