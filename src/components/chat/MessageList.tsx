'use client';
import { LocalText, useTranslate } from '@/components/Locale';

import MessageBubble from './MessageBubble';
import type { Msg, Sticker } from './shared';

const SUGGESTIONS = ['今天过得怎么样？', '我今天遇到一件挺烦的事', '你刚才在忙什么呀？', '有点想你了'];

interface MessageListProps {
  companionId: number;
  listRef: React.RefObject<HTMLDivElement | null>;
  loadErr: string | null;
  retryLoad: () => void;
  messages: Msg[];
  onboard: boolean;
  sending: boolean;
  typing: boolean;
  busyNote: string | null;
  waitHint: string | null;
  lastMsgId: number;
  playingId: number | null;
  ttsEnabled?: boolean;
  stickers?: Sticker[];
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void | Promise<void>;
  setInput: React.Dispatch<React.SetStateAction<string>>;
  onConfigure?: () => void;
  onRequestDelete: (m: Msg) => void;
  onPlayTts: (m: Msg) => void;
  onRegenerate: () => void;
  onWithdraw: (m: Msg) => void;
  nameDraft: { user_name: string; agent_name: string };
  setNameDraft: React.Dispatch<React.SetStateAction<{ user_name: string; agent_name: string }>>;
  onSaveOnboard: () => void;
  onSkipOnboard: () => void;
}

export default function MessageList({
  companionId,
  listRef,
  loadErr,
  retryLoad,
  messages,
  onboard,
  sending,
  typing,
  busyNote,
  waitHint,
  lastMsgId,
  playingId,
  ttsEnabled,
  stickers,
  hasOlder,
  loadingOlder,
  onLoadOlder,
  setInput,
  onConfigure,
  onRequestDelete,
  onPlayTts,
  onRegenerate,
  onWithdraw,
  nameDraft,
  setNameDraft,
  onSaveOnboard,
  onSkipOnboard,
}: MessageListProps) {
  const translate=useTranslate();
  return (
    <div ref={listRef} className="chat-feed flex-1 overflow-y-auto px-4 py-3 md:px-8 md:py-4">
      {loadErr ? (
        <div className="mx-auto max-w-md rounded-2xl border line accent-soft px-4 py-3 text-xs acc">
          {loadErr} <button className="btn-ghost" disabled={sending} onClick={retryLoad}>重新加载</button>
        </div>
      ) : null}

      {onConfigure && (
        <div className="connect-model">
          <div><strong><LocalText value="连接聊天模型" /></strong><p className="mt-1 text-xs ink-2"><LocalText value="消息会发给你选择的服务，连接后就能聊天。" /></p></div>
          <button className="btn shrink-0" onClick={onConfigure}><LocalText value="去配置" /></button>
        </div>
      )}

      {!loadErr && messages.length === 0 && !onboard ? (
        <div className="greeting">
          <div className="intro">
            <div className="greeting-photo" aria-hidden />
            <div><h2><LocalText value="从一句你好开始" /></h2><p><LocalText value="点一句填入输入框，改成自己的口吻再发。" /></p></div>
          </div>
          <div className="flex flex-wrap gap-2 p-5">
            {SUGGESTIONS.map(translate).map((s) => (
              <button
                key={s}
                className="btn-ghost !py-1.5 text-xs"
                onClick={() => {
                  if (sending) return;
                  setInput((cur) => (cur.trim() ? cur : s));
                  document.getElementById('chat-draft')?.focus();
                }}
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {onboard ? (
        <div className="greeting animate-fade-up">
          <div className="intro">
            <div className="greeting-photo" aria-hidden />
            <div><h2><LocalText value="初次见面，你好呀" /></h2><p><LocalText value="先交换彼此的称呼吧。以后也可以在关系页修改。" /></p></div>
          </div>
          <div className="space-y-3 p-5">
            <div>
              <label className="label" htmlFor="my-name"><LocalText value="怎么称呼你？" /></label>
              <input id="my-name"
                className="input"
                placeholder={translate("比如：小明")}
                value={nameDraft.user_name}
                onChange={(e) => setNameDraft((s) => ({ ...s, user_name: e.target.value }))}
              />
            </div>
            <div>
              <label className="label" htmlFor="her-name"><LocalText value="给她起个名字（选填）" /></label>
              <input id="her-name"
                className="input"
                placeholder={translate("比如：小满")}
                value={nameDraft.agent_name}
                onChange={(e) => setNameDraft((s) => ({ ...s, agent_name: e.target.value }))}
              />
            </div>
            <div className="flex gap-2">
              <button className="btn" onClick={onSaveOnboard}>
                <LocalText value="就这么定了" />
              </button>
              <button className="btn-ghost" onClick={onSkipOnboard}>
                <LocalText value="先跳过" />
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <div className="mx-auto max-w-3xl space-y-3">
        {hasOlder ? (
          <div className="flex justify-center">
            <button className="btn-ghost !py-1.5 text-xs" disabled={loadingOlder} onClick={() => void onLoadOlder?.()}>
              {loadingOlder ? '正在加载更早的消息…' : '加载更早的消息'}
            </button>
          </div>
        ) : null}
        {waitHint ? (
          <div className="text-center text-[11px] ink-3" role="status" aria-live="polite">
            {waitHint}
          </div>
        ) : null}
        {messages.map((m) => (
          <MessageBubble
            companionId={companionId}
            key={m.id}
            m={m}
            stickers={stickers}
            ttsEnabled={ttsEnabled}
            playingId={playingId}
            lastMsgId={lastMsgId}
            sending={sending}
            onRequestDelete={onRequestDelete}
            onPlayTts={onPlayTts}
            onRegenerate={onRegenerate}
            onWithdraw={onWithdraw}
          />
        ))}

        {typing ? (
          <div className="flex justify-start" role="status" aria-live="polite">
            <div className="bubble-agent flex items-center gap-1 border line surf px-4 py-3 shadow-bubble">
              <span className="dot-1 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
              <span className="dot-2 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
              <span className="dot-3 h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
              <span className="ml-2 text-[11px] ink-3">{busyNote || '对方正在输入…'}</span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}