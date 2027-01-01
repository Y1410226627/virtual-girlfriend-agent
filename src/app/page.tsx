'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Toast } from '@/components/ui';
import { CompanionSwitcher } from '@/components/companions/CompanionSwitcher';
import ChatHeader from '@/components/chat/ChatHeader';
import EventBar from '@/components/chat/EventBar';
import CopresenceBar from '@/components/chat/CopresenceBar';
import MessageList from '@/components/chat/MessageList';
import Composer from '@/components/chat/Composer';
import StickerPanel from '@/components/chat/StickerPanel';
import PhotoModal from '@/components/chat/PhotoModal';
import DeleteModal from '@/components/chat/DeleteModal';
import { useChatState } from '@/components/chat/use-chat-state';
import { useChatStream } from '@/components/chat/use-chat-stream';
import { useChatTts } from '@/components/chat/use-chat-tts';
import { usePhoto } from '@/components/chat/use-photo';
import { useDeleteFlow } from '@/components/chat/use-delete-flow';
import { useEventBar } from '@/components/chat/use-event-bar';
import { useSticker } from '@/components/chat/use-sticker';
import { useOnboarding } from '@/components/chat/use-onboarding';

export default function ChatPage() {
  const router = useRouter();
  const [input, setInput] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const visitAtRef = useRef<number>(Date.now()); // "你这次进来"的时间（用于记录 lastVisitAt）
  // P1-50："她等了你多久"要按"当前时间"实时计算（而不是你进页面那一刻），每分钟刷新一次
  const [nowTs, setNowTs] = useState(() => Date.now());
  // 多女友：当前聊天对象（切换器用）。读 URL ?companionId= 或本地记忆；缺省主女友。
  // 说明：真正的按伴侣取数由 T02 的数据层负责，这里只负责把切换器接入并保持选择一致。
  // 惰性初始化：首帧就带上正确的 companionId，避免先按主女友拉一遍数据再切换（D9）。
  const [companionId, setCompanionId] = useState(() => {
    if (typeof window === 'undefined') return 1;
    try {
      const q = new URLSearchParams(window.location.search).get('companionId');
      const ls = window.localStorage.getItem('companionId');
      return Math.trunc(Number(q || ls || 1)) || 1;
    } catch {
      return 1;
    }
  });

  const { state, onboard, setOnboard, loadState, setSceneMode } = useChatState(setToast, companionId);
  const {
    messages,
    setMessages,
    sending,
    typing,
    busyNote,
    recalling,
    loadErr,
    hasOlder,
    loadingOlder,
    listRef,
    loadMessages,
    loadOlder,
    send,
    regenerate,
    withdraw,
  } = useChatStream({ state, loadState, setToast, input, setInput, companionId });
  const { playingId, playTts } = useChatTts(setToast);
  const { photoOpen, setPhotoOpen, photoLoading, photoSrc, photoCaption, openPhoto } = usePhoto(companionId);
  const { delTarget, setDelTarget, delCascade, setDelCascade, deleting, delCancelRef, doDelete } = useDeleteFlow({
    setMessages,
    loadState,
    setToast,
    companionId,
  });
  const {
    evBusy,
    evCustomOpen,
    evMin,
    evImmediateOpen,
    evHours,
    setEvMin,
    setEvHours,
    setEvImmediateOpen,
    setEvCustomOpen,
    eventAction,
  } = useEventBar({ state, loadMessages, loadState, setToast, companionId });
  const { stickerOpen, setStickerOpen, stickerPanelRef, stickerBtnRef, insertSticker } = useSticker(setInput);
  const { nameDraft, setNameDraft, saveOnboard } = useOnboarding({ setOnboard, loadState, setToast, companionId });

  /* 记录"你这次进来"的时间（用于 lastVisitAt） */
  useEffect(() => {
    visitAtRef.current = Date.now();
    try {
      window.localStorage.setItem('lastVisitAt', String(visitAtRef.current));
    } catch {
      /* ignore */
    }
  }, []);

  /* P1-50：每分钟刷新"当前时间"，让"她等了你多久"实时增长（卸载时清理定时器） */
  useEffect(() => {
    const t = setInterval(() => setNowTs(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  /* 初始化「当前聊天对象」：优先 URL 参数（切换器跳转携带），其次本地记忆，最后主女友。
     在 effect 内读取，避免 SSR/水合不一致。 */
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('companionId');
      const ls = window.localStorage.getItem('companionId');
      const id = Math.trunc(Number(q || ls || 1)) || 1;
      setCompanionId(id);
    } catch {
      /* ignore */
    }
  }, []);

  const her = state?.persona?.agent_name || '她';
  const mood = state?.relationship?.mood || '平静';
  const stageName = state?.relationship?.stageName || '初识';
  const intimacy = Number(state?.relationship?.intimacy || 0);
  const scene = state?.relationship?.scene === 'offline' ? 'offline' : 'online';
  const sceneMode = (state?.relationship?.sceneMode || 'auto') as 'auto' | 'online' | 'offline';

  // 最后一条消息（仅它显示重新生成/撤回按钮）
  const lastMsg = messages.length ? messages[messages.length - 1] : null;
  const lastMsgId = lastMsg?.id || 0;

  // "她等了你 X 小时"：她最后一条（你还没回的）消息，距今 ≥ 1 小时
  const waitHint = (() => {
    if (!lastMsg || lastMsg.role !== 'assistant' || lastMsg.streaming) return null;
    const ts = new Date(lastMsg.created_at).getTime();
    if (!isFinite(ts)) return null;
    // P1-50：用"当前时间"（每分钟刷新）而不是进页面那一刻，让等待时长实时增长
    const ms = nowTs - ts;
    if (ms < 3600_000) return null;
    const h = Math.floor(ms / 3600_000);
    return h >= 24 ? `她等了你 ${Math.floor(h / 24)} 天` : `她等了你 ${h} 小时`;
  })();

  return (
    // h-dvh：手机浏览器地址栏会让 100vh 比可见区域高，用动态视口高度保证输入区不被顶到屏幕外；
    // -mb-24：抵消 layout 里 main 为固定底栏预留的 pb-24（本页输入区自己已给导航留空隙），避免整页多出 96px 滚动
    <div className="flex h-dvh flex-col -mb-24 md:mb-0">
      {/* 顶部状态 */}
      <ChatHeader
        her={her}
        mood={mood}
        stageName={stageName}
        intimacy={intimacy}
        scene={scene}
        sceneMode={sceneMode}
        state={state}
        typing={typing}
        onOpenPhoto={openPhoto}
        onSetSceneMode={setSceneMode}
        companionId={companionId}
      >
        {/* 多女友：伴侣切换器（选择后写本地记忆并携 ?companionId= 跳转） */}
        <div className="mt-2 flex items-center gap-2">
          <CompanionSwitcher currentId={companionId} onOpenRoster={() => router.push('/companions')} />
        </div>
        <EventBar
          ongoingEvent={state?.life?.ongoingEvent}
          evBusy={evBusy}
          evImmediateOpen={evImmediateOpen}
          evCustomOpen={evCustomOpen}
          evMin={evMin}
          evHours={evHours}
          setEvMin={setEvMin}
          setEvHours={setEvHours}
          setEvImmediateOpen={setEvImmediateOpen}
          setEvCustomOpen={setEvCustomOpen}
          onEventAction={eventAction}
        />
        {/* 同场感知：有人在当前伴侣身边时显示提示条；无人在场时零渲染 */}
        <CopresenceBar companionId={companionId} setToast={setToast} />
        {recalling ? (
          <div className="mt-2 text-[11px] acc animate-pulse-soft">她在回味刚才的对话…（更新记忆、性格信号、关系数值）</div>
        ) : null}
      </ChatHeader>

      {state?.modelConfigured === false && (
        <div className="mx-4 mt-3 flex items-center justify-between gap-3 rounded-2xl accent-soft px-4 py-3">
          <div className="text-sm ink-1">
            <strong>先连接一个聊天模型</strong>
            <p className="mt-1 text-xs ink-2">可用本机模型或你信任的兼容服务。聊天和记忆分析都需要它。</p>
          </div>
          <button className="btn shrink-0" onClick={() => router.push('/settings#models')}>去配置</button>
        </div>
      )}

      {/* 消息列表 */}
      <MessageList
        listRef={listRef}
        loadErr={loadErr}
        messages={messages}
        onboard={onboard}
        sending={sending}
        typing={typing}
        busyNote={busyNote}
        waitHint={waitHint}
        lastMsgId={lastMsgId}
        playingId={playingId}
        ttsEnabled={state?.ttsEnabled}
        stickers={state?.stickers}
        hasOlder={hasOlder}
        loadingOlder={loadingOlder}
        onLoadOlder={loadOlder}
        setInput={setInput}
        send={send}
        onRequestDelete={(m) => {
          setDelTarget(m);
          setDelCascade(false);
        }}
        onPlayTts={playTts}
        onRegenerate={regenerate}
        onWithdraw={withdraw}
        nameDraft={nameDraft}
        setNameDraft={setNameDraft}
        onSaveOnboard={saveOnboard}
        onSkipOnboard={() => setOnboard(false)}
      />

      {/* 输入框固定到底部；移动端为固定底部导航（Nav）留出它自身的空间（含 iPhone 安全区），
          桌面端无底部导航，改回 md:pb-3。数值与 Nav 的移动端实际高度（约 53px + 安全区）对齐 */}
      <div className="sticky bottom-0 border-t line surf px-4 pb-[calc(64px+env(safe-area-inset-bottom))] pt-3 backdrop-blur md:px-8 md:pb-3">
        <StickerPanel
          open={stickerOpen}
          stickers={state?.stickers}
          onInsert={insertSticker}
          onClose={() => setStickerOpen(false)}
          panelRef={stickerPanelRef}
        />
        <Composer
          input={input}
          setInput={setInput}
          sending={sending}
          onSend={() => send()}
          stickerOpen={stickerOpen}
          onToggleSticker={() => setStickerOpen((v) => !v)}
          stickerBtnRef={stickerBtnRef}
        />
      </div>

      <DeleteModal
        target={delTarget}
        cascade={delCascade}
        setCascade={setDelCascade}
        deleting={deleting}
        stickers={state?.stickers}
        cancelRef={delCancelRef}
        onCancel={() => setDelTarget(null)}
        onDelete={doDelete}
      />

      <PhotoModal
        open={photoOpen}
        loading={photoLoading}
        src={photoSrc}
        caption={photoCaption}
        onClose={() => setPhotoOpen(false)}
        companionId={companionId}
      />

      {toast ? <Toast text={toast} onClose={() => setToast(null)} /> : null}
    </div>
  );
}