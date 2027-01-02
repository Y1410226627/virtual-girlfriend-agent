import { hiddenTopics, maskTopics } from './topic-filter';
// LLM 客户端共享内核：目标解析（档案 + 备用链）、请求构造、超时与错误判定、用量计数。
// 说明：本文件被 llm.ts / llm-stream.ts / llm-embedding.ts 共用；只向下依赖 db / profiles，
// 严禁 import 任何 llm-* 文件（否则会与桶文件 llm.ts 形成循环依赖）。
import { llmConfig, getCounter, getSetting, setSetting, setCounter, bumpCounter, tx } from './db';
import { listProfiles, isCooling, fallbackAllowed, isUnusedExample, activeProfile } from './profiles';
import { chatBaseError, envChatKey } from './provider-url';
import { localDateStr } from './utils';

/** 多模态消息的文本片段（OpenAI content parts 协议） */
export interface TextContentPart {
  type: 'text';
  text: string;
}
/** 多模态消息的图片片段：url 接受 dataURL（data:image/...;base64,...） */
export interface ImageUrlContentPart {
  type: 'image_url';
  image_url: { url: string };
}
export type MessageContentPart = TextContentPart | ImageUrlContentPart;

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  /** 纯文本（绝大多数消息）；附图片时为本轮用户消息的 content parts 数组 */
  content: string | MessageContentPart[];
}

/** 取消息的纯文本：多模态消息拼出其中的文本片段（供检索 / 日志 / 降级使用） */
export function contentText(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  return content
    .filter((p): p is TextContentPart => p.type === 'text')
    .map((p) => p.text)
    .join('\n');
}

/** 消息里是否含图片片段 */
export function hasImageParts(messages: ChatMessage[]): boolean {
  return messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'));
}

/** 图片消息退化为纯文本的占位说明（历史上下文 / 视觉不可用降级共用） */
export const IMAGE_PLACEHOLDER = '［他发来一张图片］';

/**
 * 去掉所有图片片段、退回纯文本：模型不支持视觉（调用报错）时的降级重试用。
 * 含图片的消息在文本后补一句占位，保留这段对话的语义。
 */
export function stripImagesToText(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => {
    if (typeof m.content === 'string') return m;
    const text = contentText(m.content);
    const hadImage = m.content.some((p) => p.type === 'image_url');
    return { role: m.role, content: hadImage ? `${text} ${IMAGE_PLACEHOLDER}`.trim() : text };
  });
}

export interface ChatOptions {
  model?: string;
  temperature?: number;
  maxTokens?: number;
  json?: boolean;
  thinking?: boolean; // 是否允许"深度思考"（默认关闭，聊天更快更自然）
  /** 用途：chat=陪聊（默认）；analysis=后台分析（走 analysis_model，可用更快的小模型） */
  kind?: 'chat' | 'analysis';
  timeoutMs?: number;
  noThinkingKwarg?: boolean;
  signal?: AbortSignal;
}

/* ------------------------------------------------------------------ */
/* 目标（一次调用要用的连接与模型）                                     */
/* ------------------------------------------------------------------ */
export interface LlmTarget {
  key: string;
  id: string;
  label: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  fallback?: boolean;
  provider: 'zhipu' | 'openai';
}

function isZhipu(baseUrl: string): boolean {
  return /bigmodel\.cn|zhipuai/i.test(baseUrl || '');
}

/** key 里带上档案 id：避免两个档案 baseUrl+model 相同时共用冷却状态或被视为同一条 */
function makeKey(baseUrl: string, model: string, kind: string, id: string) {
  return `${kind}|${id}|${baseUrl}|${model}`;
}

export function targetOf(
  src: { id: string; label: string; baseUrl: string; apiKey: string; model: string },
  kind: 'chat' | 'analysis'
): LlmTarget {
  const baseUrl = (src.baseUrl || '').replace(/\/+$/, '');
  return {
    key: makeKey(baseUrl, src.model, kind, src.id),
    id: src.id,
    label: src.label,
    baseUrl,
    apiKey: src.apiKey,
    model: src.model,
    provider: isZhipu(baseUrl) ? 'zhipu' : 'openai',
  };
}

/* ------------------------------------------------------------------ */
/* 当前接口与用户逐一授权的备用档案                                      */
/* ------------------------------------------------------------------ */
export function modelConfigured(): boolean {
  const p = activeProfile();
  if (p && isUnusedExample(p)) return false;
  return !chatBaseError(p?.base_url || llmConfig().baseUrl);
}

export function targetsFor(kind: 'chat' | 'analysis', modelOverride?: string): LlmTarget[] {
  const cfg = llmConfig();
  const profiles = listProfiles();
  const act = profiles.find((p) => p.is_default === 1);
  const baseUrl = act && isUnusedExample(act) ? '' : act?.base_url || cfg.baseUrl;
  const model = kind === 'analysis' ? act?.analysis_model || act?.chat_model || cfg.analysisModel : act?.chat_model || cfg.model;
  const main = targetOf({
    id: act ? String(act.id) : 'env', label: act?.label || '当前配置',
    baseUrl, model: modelOverride || model,
    apiKey: act && act.base_url !== cfg.baseUrl ? act.api_key : cfg.apiKey,
  }, kind);
  if (modelOverride || !baseUrl) return [main];
  const list = [main];
  for (const p of profiles) {
    if (p.is_default || !fallbackAllowed(p)) continue;
    const t = targetOf({
      id: String(p.id), label: p.label, baseUrl: p.base_url,
      apiKey: p.api_key || envChatKey(p.base_url),
      model: kind === 'analysis' ? p.analysis_model || p.chat_model : p.chat_model,
    }, kind);
    list.push({ ...t, fallback: true });
  }
  // 健康的优先；正在冷却的排到后面，但不剔除（避免全部冷却时无可用）
  const healthy = list.filter((t) => !isCooling(t.key));
  const cooling = list.filter((t) => isCooling(t.key));
  return [...healthy, ...cooling];
}

/* ------------------------------------------------------------------ */
/* 请求构造                                                            */
/* ------------------------------------------------------------------ */
export function maskMessages(messages: ChatMessage[]): ChatMessage[] {
  const words=hiddenTopics();
  if(!words.length)return messages;
  return messages.map(m=>({...m,content:typeof m.content==='string'?maskTopics(m.content,words):
    m.content.map(p=>p.type==='text'?{...p,text:maskTopics(p.text,words)}:p)}));
}

export function buildBody(target: LlmTarget, messages: ChatMessage[], opts: ChatOptions) {
  const body: Record<string, unknown> = {
    model: target.model,
    messages: maskMessages(messages),
    temperature: opts.temperature ?? 0.85,
    max_tokens: opts.maxTokens ?? 800,
  };
  if (opts.json) body.response_format = { type: 'json_object' };

  if (opts.noThinkingKwarg) return body;
  if (target.provider === 'zhipu') {
    // 智谱：glm-5 系列"始终思考"，只能用 low/high/max 控制强度
    if (/^glm-5/i.test(target.model)) {
      body.thinking = { type: opts.thinking ? 'high' : 'low' };
    } else {
      body.thinking = { type: opts.thinking ? 'enabled' : 'disabled' };
    }
  } else if (!opts.thinking && !opts.noThinkingKwarg) {
    // vLLM / qwen 系列：关闭思考链
    body.chat_template_kwargs = { enable_thinking: false };
  }
  return body;
}

export function headersFor(target: LlmTarget): Record<string, string> {
  return { 'Content-Type': 'application/json', ...(target.apiKey ? { Authorization: `Bearer ${target.apiKey}` } : {}) };
}

export function endpointFor(target: LlmTarget, pathname: string): string {
  if (!target.baseUrl) throw new Error('未配置模型接口地址，请在「设置 → 模型」里选择或填写');
  const error = chatBaseError(target.baseUrl);
  if (error) throw new Error(error);
  return `${target.baseUrl}${pathname}`;
}

const THINKING_UNSUPPORTED_RE =
  /(chat_template_kwargs|enable_thinking|thinking|unexpected keyword|unknown (field|argument)|template.*not (support|found))/i;

class ParameterError extends Error {}

export function isParamError(e: unknown): boolean {
  return e instanceof ParameterError;
}

// 上游错误体可能回显认证信息、请求内容或 HTML，只提取有限的错误类别。
export async function providerError(res: Response): Promise<Error> {
  const status = res.status;
  if (status === 400 || status === 422) {
    const reader = res.body?.getReader();
    const part = await reader?.read();
    void reader?.cancel().catch(() => {});
    if (THINKING_UNSUPPORTED_RE.test(new TextDecoder().decode(part?.value?.subarray(0, 4096)))) {
      return new ParameterError('接口不支持思考参数');
    }
  } else {
    void res.body?.cancel().catch(() => {});
  }
  const messages: Record<number, string> = {
    400: '请检查模型名和接口参数', 401: '请检查 API Key', 402: '请检查账户余额',
    403: '请检查模型访问权限', 404: '请检查接口路径和模型名', 429: '请求过于频繁或额度不足，请稍后重试',
  };
  return new Error('模型接口返回 ' + status + '，' + (messages[status] || '请检查服务状态和接口配置'));
}

// 信号持续到读取响应体结束，避免只收到 HTTP 头后无限等待。
export async function fetchWithTimeout(url: string, init: RequestInit, ms: number, outerSignal?: AbortSignal) {
  const timeout = AbortSignal.timeout(ms);
  const signal = outerSignal ? AbortSignal.any([outerSignal, timeout]) : timeout;
  return fetch(url, { ...init, redirect: 'error', signal });
}

/** 记录最后一次真正使用的模型（设置页/自检展示用） */
declare global {
   
  var __gfLastTarget: { label: string; model: string; baseUrl: string; at: number; fallback: boolean } | undefined;
}

export function noteUsed(target: LlmTarget, fallback: boolean) {
  globalThis.__gfLastTarget = {
    label: target.label,
    model: target.model,
    baseUrl: target.baseUrl,
    at: Date.now(),
    fallback,
  };
  // 备用链切换要留痕：设置页会告诉用户"刚从 A 降级到 B"（否则只会觉得她突然变笨了）
  if (fallback) {
    try {
      tx(() => {
        setSetting('last_fallback_label', `${target.label || target.model}`.trim());
        setCounter('last_fallback_at', Date.now());
      });
    } catch {
      /* 忽略 */
    }
  }
}

/** 今日调用计数（成本透明：设置页显示）。key 用本地日期，避免东八区 0:00-8:00 记到前一天 */
export function bumpUsage(kind: 'chat' | 'analysis' | 'embedding') {
  try {
    const day = localDateStr();
    tx(() => {
      bumpCounter(`llm_calls_${day}`, 1);
      bumpCounter(`llm_calls_${kind}_${day}`, 1);
    });
  } catch {
    /* 计数失败不影响调用 */
  }
}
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
      return targetsFor(kind).filter(t => !!t.baseUrl).map((t) => `${t.label || t.model}·${t.model}`);
    } catch {
      return [] as string[];
    }
  };
  return { chat: pick('chat'), analysis: pick('analysis') };
}
