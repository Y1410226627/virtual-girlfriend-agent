'use client';

import { followAnalysis } from './analysis-progress';
import { replyFrames } from './reply-frames';
import { readChatEvents } from './read-chat-events';
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { errMsg } from '@/lib/utils';
import { withCompanionQuery, companionReadKey } from '@/components/chat/companion-query';
import type { Msg, AppState, ChatEvent, ChatRequest } from '@/components/chat/shared';

/** /api/chat 请求体：在既有协议上扩展 images（随消息附带的图片 dataURL） */
type ChatRequestBody = ChatRequest & { images?: string[] };
/** 消息在运行时还带着服务端 meta 列（Msg 类型未声明） */
type MsgWithMeta = Msg & { meta?: string | null };

/* 消息流：消息加载/轮询、/api/chat SSE 消费与流式渲染、发送/重新生成/撤回（原 page.tsx 逻辑原样搬移） */
export function useChatStream(params: {
  state: AppState | null;
  loadState: () => Promise<void>;
  setToast: (v: string | null) => void;
  input: string;
  setInput: Dispatch<SetStateAction<string>>;
  /** 当前聊天对象；所有伴侣作用域的请求都随它变化（缺省 1 = 主女友，零回归）。 */
  companionId: number;
}) {
  const { state, loadState, setToast, input, setInput, companionId } = params;

  const [messages, setMessagesState] = useState<Msg[]>([]);
  // 最新消息快照：regenerate/withdraw 用它确认"最后一条是她"，避免读到渲染期的过期闭包
  const messagesRef = useRef<Msg[]>([]);
  const setMessages = useCallback((updater: SetStateAction<Msg[]>) => {
    setMessagesState((prev) => {
      const next = typeof updater === 'function' ? updater(prev) : updater;
      messagesRef.current = next;
      return next;
    });
  }, []);
  const [sending, setSending] = useState(false);
  const [typing, setTyping] = useState(false);
  const [busyNote, setBusyNote] = useState<string | null>(null); // 她忙时"正在输入"处的小字提示（在场闸门）
  const [recalling, setRecalling] = useState(false);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  // P1-51 历史分页：是否还有更早的消息 / 是否正在加载更早的消息
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const listRef = useRef<HTMLDivElement>(null);
  const lastIdRef = useRef(0);
  const sendingRef = useRef(false);
  const progress = useRef<AbortController | null>(null);
  // 进行中的 /api/chat SSE 请求：切换伴侣时中止，避免旧伴侣的流写入新伴侣的界面
  const streamAbortRef = useRef<AbortController | null>(null);
  // 伴侣代次：切换时自增；异步回写前比对该值，丢弃跨伴侣的迟到写入（草稿/提示不串伴侣）
  const genRef = useRef(0);

  useEffect(() => () => {
    progress.current?.abort();
    progress.current = null;
  }, []);

  const trackAnalysis = (ids: ChatEvent | null) => {
    progress.current?.abort();
    progress.current = null;
    setRecalling(!!ids);
    if (!ids) { void loadState(); return; }
    const controller = new AbortController();
    progress.current = controller;
    const timeout = setTimeout(() => controller.abort(), 120000);
    void followAnalysis(ids, companionId, controller.signal).then(note => {
      if (!controller.signal.aborted && note) setToast(note);
    }).catch(() => {
      if (!controller.signal.aborted) setToast('回复已保存，暂时无法查询记忆分析进度');
    }).finally(() => {
      clearTimeout(timeout);
      if (progress.current !== controller) return;
      progress.current = null;
      setRecalling(false);
      void loadState();
    });
  };

  const scrollToBottom = useCallback((smooth = false, force = false) => {
    const el = listRef.current;
    if (!el) return;
    // 用户正在上滑看历史时不要把他拽回底部（除非是"我自己刚发了一条"这种必须跟随的情况）
    if (!force && el.scrollHeight - el.scrollTop - el.clientHeight > 80) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  // 每次提交不可变的完整快照。React 合批执行更新时，不能再从可变流状态读取文本，
  // 也不能假设上一个气泡已渲染完，否则人味层补上的动作会被追加两遍。
  const showFinal = async (streamId: number, previous: string, final: string) => {
    const parts = replyFrames(previous, final, window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        setTyping(true);
        await new Promise((r) => setTimeout(r, 300 + Math.random() * 600));
        setTyping(false);
      }
      const content = parts[i]!;
      setMessages(prev => prev.map(m => m.id === streamId ? { ...m, content } : m));
      scrollToBottom();
    }
  };

  /* 发起 /api/chat 并把 SSE 逐条回调（正常回复与重新生成共用，避免复制粘贴读流代码） */
  const consumeChatStream = async (body: ChatRequestBody, onEvt: (evt: ChatEvent) => void | Promise<void>) => {
    // 每次请求各持一把 AbortController：切换伴侣时由 reset 效果 abort，立即中断本流
    const controller = new AbortController();
    streamAbortRef.current = controller;
    try {
      const res = await fetch(withCompanionQuery('/api/chat', companionId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j?.error || `请求失败 ${res.status}`);
      }
      await readChatEvents(res.body, onEvt);
    } finally {
      if (streamAbortRef.current === controller) streamAbortRef.current = null;
    }
  };

  /* 标准流式渲染：把她的回复落到一个流式气泡上，收敛后返回 {text, ids, error} */
  const renderChatStream = async (body: ChatRequestBody, streamId: number, userTempId?: number) => {
    const st: { text: string; ids: ChatEvent | null; started: boolean; error: unknown } = {
      text: '',
      ids: null,
      started: false,
      error: null,
    };
    try {
      await consumeChatStream(body, async (evt: ChatEvent) => {
        if (evt.type === 'delta') {
          st.text += evt.text ?? '';
          const content = st.text;
          if (!st.started) {
            st.started = true;
            setTyping(false);
            setMessages((prev) => [
              ...prev,
              { id: streamId, role: 'assistant', content, created_at: new Date().toISOString(), streaming: true },
            ]);
          } else {
            setMessages((prev) => prev.map((m) => (m.id === streamId ? { ...m, content } : m)));
          }
          scrollToBottom();
        } else if (evt.type === 'final') {
          const fin = String(evt.text || '');
          // 服务端在 notes 里标注的降级（如"她暂时看不懂图片"）用现有 toast 提示一下
          const notes = (evt as ChatEvent & { notes?: unknown }).notes;
          if (Array.isArray(notes)) {
            const note = notes.filter((n): n is string => typeof n === 'string' && (n.includes('看不懂图片') || n.includes('提醒'))).join(' · ');
            if (note) setToast(note);
          }
          const prevText = st.text;
          st.text = fin;
          if (!st.started) {
            st.started = true;
            setTyping(false);
            setMessages((prev) => [
              ...prev,
              { id: streamId, role: 'assistant', content: '', created_at: new Date().toISOString(), streaming: true },
            ]);
          }
          await showFinal(streamId, prevText, fin);
        } else if (evt.type === 'done') {
          st.ids = evt;
          const content = st.text;
          // 用服务端真实 id 替换本地临时 id（负 id）：否则删除/撤回会带着负 id 请求服务端
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id === streamId) return { ...m, content, id: evt.assistantMessageId ?? m.id, streaming: false };
              if (userTempId !== undefined && m.id === userTempId && evt.userMessageId)
                return { ...m, id: evt.userMessageId };
              return m;
            })
          );
          lastIdRef.current = Math.max(
            lastIdRef.current,
            evt.assistantMessageId || 0,
            evt.userMessageId || 0
          );
          try { window.localStorage.setItem(companionReadKey(companionId), String(lastIdRef.current)); } catch { /* 隐私模式 */ }
        } else if (evt.type === 'error') {
          throw new Error(evt.message);
        }
      });
    } catch (e) {
      st.error = e;
    }
    return st;
  };

  /* 在场闸门：按她当前状态放大"真人打字感"延迟，并给出"正在输入"处的小字提示 */
  const presenceGate = (): { ms: number; note: string | null } => {
    const et = String(state?.life?.ongoingEvent?.eventType || state?.life?.activityType || '');
    if (et === 'sleep') return { ms: 2500 + Math.random() * 2500, note: '（她好像正睡着，迷迷糊糊地回你）' };
    if (et === 'class' || et === 'study' || et === 'work')
      return { ms: 1500 + Math.random() * 2000, note: '（她正忙着，悄悄回你一句）' };
    if (et === 'shower' || et === 'commute' || et === 'out')
      return { ms: 800 + Math.random() * 1000, note: '（她正忙着，抽空瞄了眼手机）' };
    return { ms: 250 + Math.random() * 500, note: null };
  };

  const loadMessages = useCallback(async () => {
    try {
      const r = await fetch(withCompanionQuery('/api/messages?limit=80', companionId), { cache: 'no-store' });
      const j = await r.json();
      if (!r.ok || !Array.isArray(j?.messages)) throw Error("无法读取聊天记录");
      setLoadErr(null);
      {
        setMessages(j.messages);
        // 一次拿满一页 → 可能还有更早的消息可加载（P1-51）
        setHasOlder(Array.isArray(j.messages) && j.messages.length >= 80);
        lastIdRef.current = j.messages.length ? j.messages[j.messages.length - 1].id : 0;
        // 记录已读位置，供导航栏未读红点使用（按伴侣分别记录）
        if (j.messages.length) {
          try {
            window.localStorage.setItem(companionReadKey(companionId), String(j.messages[j.messages.length - 1].id));
          } catch {
            /* ignore */
          }
        }
        setTimeout(() => scrollToBottom(), 30);
      }
    } catch (e) {
      setLoadErr(errMsg(e));
    }
  }, [companionId, scrollToBottom, setMessages]);

  /* 切换伴侣：作废进行中的流、清空流式/临时状态，避免跨伴侣残留（草稿、正在输入、轮询定时器） */
  const prevCompanionIdRef = useRef(companionId);
  useEffect(() => {
    if (prevCompanionIdRef.current === companionId) return;
    prevCompanionIdRef.current = companionId;
    genRef.current += 1; // 作废所有在途异步回写
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    progress.current?.abort();
    progress.current = null;
    sendingRef.current = false;
    setSending(false);
    setTyping(false);
    setBusyNote(null);
    setRecalling(false);
    setLoadErr(null);
    setHasOlder(false);
    setLoadingOlder(false);
    lastIdRef.current = 0;
    messagesRef.current = [];
    setMessagesState([]);
  }, [companionId]);

  useEffect(() => {
    loadMessages();
    loadState();
  }, [loadMessages, loadState]);

  /* P1-51：加载更早的历史消息（前插，并保持当前滚动位置） */
  const loadOlder = useCallback(async () => {
    const first = messagesRef.current[0];
    if (!first || first.id <= 0 || loadingOlder) return;
    setLoadingOlder(true);
    const el = listRef.current;
    const prevHeight = el?.scrollHeight ?? 0;
    const prevTop = el?.scrollTop ?? 0;
    try {
      const r = await fetch(withCompanionQuery(`/api/messages?beforeId=${first.id}&limit=60`, companionId), { cache: 'no-store' });
      const j = await r.json();
      const older: Msg[] = Array.isArray(j?.messages) ? j.messages : [];
      if (!older.length) {
        setHasOlder(false);
        return;
      }
      setMessages((prev) => {
        const exists = new Set(prev.map((m) => m.id));
        const add = older.filter((m) => !exists.has(m.id));
        return add.length ? [...add, ...prev] : prev;
      });
      if (older.length < 60) setHasOlder(false);
      // 前插后内容变高：把 scrollTop 加上"新增的高度"，视觉上位置不动
      requestAnimationFrame(() => {
        const e = listRef.current;
        if (e) e.scrollTop = prevTop + (e.scrollHeight - prevHeight);
      });
    } catch {
      /* 忽略：下次再试 */
    } finally {
      setLoadingOlder(false);
    }
  }, [companionId, loadingOlder, setMessages]);

  /* 轮询新消息（她会主动发消息） */
  useEffect(() => {
    const t = setInterval(async () => {
      if (sendingRef.current) return;
      try {
        const r = await fetch(withCompanionQuery(`/api/messages?afterId=${lastIdRef.current}`, companionId), { cache: 'no-store' });
        const j = await r.json();
        if (j?.messages?.length) {
          setMessages((prev) => {
            const exists = new Set(prev.map((m) => m.id));
            const add = j.messages.filter((m: Msg) => !exists.has(m.id));
            if (!add.length) return prev;
            return [...prev, ...add];
          });
          lastIdRef.current = j.messages[j.messages.length - 1].id;
          try {
            window.localStorage.setItem(companionReadKey(companionId), String(j.messages[j.messages.length - 1].id));
          } catch {
            /* ignore */
          }
          setTimeout(() => scrollToBottom(true), 60);
        }
        loadState();
      } catch {
        /* ignore */
      }
    }, 15000);
    return () => clearInterval(t);
  }, [companionId, loadState, scrollToBottom, setMessages]);

  const send = async (images: string[] = []): Promise<boolean> => {
    if (state?.modelConfigured === false) {
      setToast('请先在设置中连接聊天模型');
      return false;
    }
    const text = input.trim();
    const gen = genRef.current; // 本次发送所属的伴侣代次：切换后丢弃本轮的迟到回写
    // 用 ref 判定，避免慢设备/输入法下连发两条；文字与图片至少要有一个
    if ((!text && images.length === 0) || sendingRef.current) return false;
    setInput('');
    setSending(true);
    sendingRef.current = true;
    setTyping(true);

    // 先把自己的消息显示出来（带图时把 dataURL 写进 meta，气泡立即能显示缩略图）
    const tempId = -Date.now();
    const optimistic: MsgWithMeta = {
      id: tempId,
      role: 'user',
      content: text,
      created_at: new Date().toISOString(),
      meta: images.length ? JSON.stringify({ images }) : null,
    };
    setMessages((prev) => [...prev, optimistic]);
    setTimeout(() => scrollToBottom(true, true), 30);

    // 在场闸门：她忙时回复更慢，"正在输入…"处显示一行状态小字
    const gate = presenceGate();
    if (gate.note) setBusyNote(gate.note);
    await new Promise((r) => setTimeout(r, gate.ms));
    if (gen !== genRef.current) return false;
    setBusyNote(null);

    const streamId = -Date.now() - 1;
    let ids: ChatEvent | null = null;

    try {
      const st = await renderChatStream(images.length ? { content: text, images } : { content: text }, streamId, tempId);
      if (gen !== genRef.current) return false;
      if (st.error) throw st.error;
      if (!st.text) throw new Error('她这次没说话，再试一次吧');
      ids = st.ids;

      // 没收到 done（连接被中断 / 服务端异常）：也要收敛——复位流式状态，并用服务端数据兜底拿真实 id
      // （否则光标常闪，且 15s 轮询会把同一条落库消息当成新消息再追加一次，出现重复气泡）
      if (!ids) {
        await loadMessages().catch(() => null);
      }

      if (gen === genRef.current) trackAnalysis(ids);
      return true;
    } catch (e) {
      // 已被切走：丢弃本轮的失败提示与草稿回填，避免串到新伴侣
      if (genRef.current === gen) {
        setTyping(false);
        setToast(`发送失败：${errMsg(e)}`);
        // 连自己那条临时消息一起撤掉（服务端失败时也会删掉落库的那条，刷新不会"复活"）
        setMessages((prev) => prev.filter((m) => m.id !== streamId && m.id !== tempId));
        // 把刚打的字还回去（除非用户已经在输入框里写了新内容）
        setInput((cur) => (cur.trim() ? cur : input));
      }
      return false;
    } finally {
      if (gen === genRef.current) {
        setSending(false);
        sendingRef.current = false;
        setTyping(false);
        setBusyNote(null);
      }
    }
  };

  /* 重新生成她最后一条回复（服务端删除后重跑，客户端复用同一套流式渲染） */
  const regenerate = async () => {
    if (sendingRef.current) return;
    // 用 ref 取"当下真正的最后一条"：避免 15s 轮询插入新消息后，闭包里的 messages 已过期
    const last = messagesRef.current[messagesRef.current.length - 1];
    if (!last || last.role !== 'assistant' || last.streaming) return;
    setSending(true);
    sendingRef.current = true;
    const gen = genRef.current;
    progress.current?.abort();
    progress.current = null;
    setRecalling(false);
    // 先撤掉旧气泡，新的会以流式重新出现
    setMessages((prev) => prev.filter((m) => m.id !== last.id));
    const streamId = -Date.now() - 1;
    try {
      const st = await renderChatStream({ regenerate: true }, streamId);
      if (gen !== genRef.current) return;
      if (st.error) throw st.error;
      if (!st.text) throw new Error('她这次没说话，再试一次吧');
      if (!st.ids) await loadMessages().catch(() => null);
      if (gen === genRef.current) trackAnalysis(st.ids);
    } catch (e) {
      if (genRef.current !== gen) return;
      setMessages(prev => [...prev.filter(m => m.id !== streamId && m.id !== last.id), last]);
      setToast(`重新生成失败：${errMsg(e)}`);
      await loadMessages().catch(() => null); // 失败时重新拉回旧回复
    } finally {
      if (gen === genRef.current) {
        setSending(false);
        sendingRef.current = false;
        setTyping(false);
        setBusyNote(null);
      }
    }
  };

  /* 撤回她最后一条回复（只删这一条，不撤销记忆与影响） */
  const withdraw = async (m: Msg) => {
    if (sendingRef.current) return;
    // 以 ref 为准确认要撤回的确实是"最后一条她"：消息列表变动后旧闭包可能已指向过期气泡
    const last = messagesRef.current[messagesRef.current.length - 1];
    if (!last || last.id !== m.id) {
      setToast('只能撤回她最新的一条回复');
      return;
    }
    try {
      const r = await fetch(withCompanionQuery(`/api/messages?id=${m.id}&cascade=0`, companionId), { method: 'DELETE' });
      const j = await r.json();
      if (!j.ok) throw new Error(j?.error || '撤回失败');
      await loadMessages();
      setToast('已撤回她这条回复');
    } catch (e) {
      setToast(`撤回失败：${errMsg(e)}`);
    }
  };

  return {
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
  };
}