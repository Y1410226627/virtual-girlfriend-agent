import type { ChatEvent } from './shared';
import { withCompanionQuery } from './companion-query';

interface Progress {
  jobStatus?: 'pending' | 'running' | 'failed' | 'cancelled' | 'done' | 'missing';
  retryAt?: number | null;
  updated?: {mood?: string};
  last?: {ok:boolean; applied?: {
    memories?:number; personalitySignals?:number; conflict?:boolean; repaired?:boolean; stageChanged?:boolean;
  }};
}

export function describeProgress(st: Progress): string {
  if (st.jobStatus === 'failed') return '回复已保存，这轮记忆分析失败，请检查分析模型设置';
  if (st.jobStatus === 'pending' && st.retryAt) return '回复已保存，记忆分析将在后台重试';
  if (st.jobStatus !== 'done' || !st.last?.ok) return '';
  const bits: string[] = [];
  const changes = st.last.applied;
  if (st.updated?.mood) bits.push('心情 · ' + st.updated.mood);
  if (changes?.memories) bits.push('记住 ' + changes.memories + ' 条');
  if (changes?.personalitySignals) bits.push('性格信号 +' + changes.personalitySignals);
  if (changes?.conflict) bits.push('出现了小摩擦');
  if (changes?.repaired) bits.push('关系修复了');
  if (changes?.stageChanged) bits.push('关系阶段提升');
  return bits.join(' · ');
}

// 只追踪当前回复对应的任务，不依赖客户端和服务端的时钟一致，也不等待整个队列排空。
export async function followAnalysis(ids: ChatEvent, companionId: number, signal: AbortSignal): Promise<string> {
  let job = ids.analysisJobId;
  if (!job) {
    const r = await fetch(withCompanionQuery('/api/analyze', companionId), {
      method: 'POST', signal, headers: {'Content-Type':'application/json'},
      body: JSON.stringify({userMessageId:ids.userMessageId, assistantMessageId:ids.assistantMessageId})
    });
    if (!r.ok) return '回复已保存，未能启动记忆分析';
    job = (await r.json()).jobId;
  }
  if (!job) return '';
  const url = withCompanionQuery('/api/analyze?jobId=' + job, companionId);
  while (!signal.aborted) {
    await new Promise<void>(resolve => setTimeout(resolve, 2500));
    if (signal.aborted) break;
    try {
      const r = await fetch(url, {cache:'no-store', signal});
      if (!r.ok) break;
      const st: Progress = await r.json();
      if (st.jobStatus === 'running' || (st.jobStatus === 'pending' && !st.retryAt)) continue;
      return describeProgress(st);
    } catch {
      // 暂时离线时保留轮询，切换角色、离开页面和超时均会中止。
    }
  }
  return '';
}
