import type { ChatEvent } from './shared';

// 本应用在回复写入数据库后才发送 final。delta 只是预览，连接中断时不能把预览当成成功。
export async function readChatEvents(
  stream: ReadableStream<Uint8Array>,
  onEvent: (event: ChatEvent) => void | Promise<void>
) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let committed = false;
  const dispatch = async (frame: string) => {
    const payload = frame.split(/\r?\n/).filter(s => s.startsWith('data:')).map(s => s.slice(5).trim()).join('\n');
    if (!payload) return;
    let event: ChatEvent;
    try { event = JSON.parse(payload); } catch { return; }
    if (!event || typeof event.type !== 'string') return;
    if (event.type === 'final' && event.text) committed = true;
    if (event.type === 'done' && !committed) return;
    if (committed && event.type === 'error') return;
    await onEvent(event);
  };
  try {
    for (;;) {
      const packet = await reader.read().catch(() => {
        if (!committed) throw Error('连接中断，请检查聊天记录后再重试');
        return {done: true, value: undefined} as const;
      });
      buffer += decoder.decode(packet.value, {stream: !packet.done});
      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() || '';
      for (const frame of parts) await dispatch(frame);
      if (packet.done) break;
    }
    if (buffer.trim()) await dispatch(buffer);
    if (!committed) throw Error('未收到完整回复，请检查聊天记录后再重试');
  } finally {
    reader.releaseLock();
  }
}
