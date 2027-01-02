'use client';
import { LocalText } from '@/components/Locale';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Card } from '@/components/ui';
import { withCompanionQuery } from '@/components/chat/companion-query';

interface Reminder {
  id: number;
  content: string;
  due_at: string;
  status: 'pending' | 'sent';
  sent_at: string | null;
}

function localInput(time: number) {
  const d = new Date(time);
  return new Date(time - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function fmt(iso: string) {
  return new Date(iso).toLocaleString('zh-CN', {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit', hour12:false});
}

export function RemindersCard({ companionId }: { companionId: number }) {
  const url = withCompanionQuery('/api/reminders', companionId);
  const [items, setItems] = useState<Reminder[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [failed, setFailed] = useState(false);
  const [edit, setEdit] = useState<number | null>(null);
  const [content, setContent] = useState('');
  const [when, setWhen] = useState('');
  const request = useRef(0);
  const load = useCallback(async () => {
    const seq = ++request.current;
    try {
      const r = await fetch(url, {cache:'no-store'});
      if (!r.ok) throw Error();
      const data = await r.json();
      if (seq === request.current) {
        setItems(data.reminders);
        setFailed(false);
      }
    } catch {
      if (seq === request.current) setFailed(true);
    }
  }, [url]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 60000);
    return () => { clearInterval(timer); };
  }, [load]);

  function start(item?: Reminder) {
    setNotice('');
    setEdit(item?.id ?? 0);
    setContent(item?.content ?? '');
    setWhen(localInput(item ? Date.parse(item.due_at) : Date.now() + 1200000));
  }

  async function save(cancel?: number) {
    if (busy) return;
    if (!cancel && !Number.isFinite(Date.parse(when))) {
      setNotice('请选择提醒时间');
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const r = cancel
        ? await fetch(withCompanionQuery('/api/reminders?id=' + cancel, companionId), {method:'DELETE'})
        : await fetch(url, {
          method:'POST', headers:{'Content-Type':'application/json'},
          body:JSON.stringify({id:edit || undefined, content, dueAt:new Date(when).toISOString()}),
        });
      const result = await r.json();
      if (!r.ok || !result.ok) {
        setNotice(result.error || '保存失败，请重试');
        return;
      }
      setEdit(null);
      setNotice(cancel ? '已取消提醒' : edit ? '已更新提醒' : '已添加提醒');
    } catch {
      setNotice('未收到保存结果，请刷新列表确认');
    } finally {
      await load();
      setBusy(false);
    }
  }

  const pending = items?.filter(x => x.status === 'pending') || [];
  const sent = items?.filter(x => x.status === 'sent') || [];
  return (
    <Card title="提醒" right={edit === null && <button className="btn-soft" disabled={busy} onClick={() => start()}><LocalText value="添加提醒" /></button>}>
      <p className="dim">也可以在聊天里说「20 分钟后提醒我喝水」。请保持电脑唤醒、服务运行和模型可用，离线时提醒会延后。</p>
      {edit !== null && (
        <form className="my-4 space-y-3 rounded-2xl surf-2 p-4" onSubmit={e => {e.preventDefault(); void save();}}>
          <label className="label" htmlFor="reminder-content">{edit ? '修改提醒' : '提醒内容'}</label>
          <input autoFocus id="reminder-content" className="input" required maxLength={80} disabled={busy}
            value={content} placeholder="例如，收阳台上的衣服" onChange={e => setContent(e.target.value)} />
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="reminder-time" className="text-sm ink-2">本地时间</label>
            {[20,60].map(m => <button key={m} type="button" disabled={busy} className="btn-ghost text-xs"
              onClick={() => setWhen(localInput(Date.now() + m * 60000))}>{m === 20 ? '20 分钟后' : '1 小时后'}</button>)}
          </div>
          <input id="reminder-time" type="datetime-local" required className="input min-w-0 max-w-full" disabled={busy}
            value={when} onChange={e => setWhen(e.target.value)} />
          <div className="flex flex-wrap gap-2">
            <button className="btn" disabled={busy || !content.trim()}>{busy ? '正在保存…' : '保存提醒'}</button>
            <button type="button" className="btn-ghost" disabled={busy} onClick={()=>{setEdit(null);setNotice('');}}>放弃编辑</button>
          </div>
        </form>
      )}
      <p role="status" className="my-2 text-sm ink-2">{notice}</p>
      {failed ? <button className="btn-ghost" onClick={()=>void load()}>列表更新失败，点此刷新</button> :
        !items ? <p className="dim">正在读取提醒…</p> : !pending.length && <p className="py-2 text-sm ink-2">暂无待办提醒</p>}
      {pending.map(r => (
        <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 border-t line py-3">
          <div className="min-w-0"><p className="text-sm [overflow-wrap:anywhere]">{r.content}</p>
            <time className="dim" dateTime={r.due_at}>{fmt(r.due_at)}</time></div>
          {edit === null && <div className="flex gap-2">
            <button className="btn-soft text-xs" disabled={busy} onClick={()=>start(r)}>修改</button>
            <button className="btn-ghost text-xs" disabled={busy} onClick={()=>void save(r.id)}>取消提醒</button>
          </div>}
        </div>
      ))}
      {!!sent.length && <details className="mt-2 text-sm ink-2"><summary className="cursor-pointer">最近已提醒 · {sent.length}</summary>
        {sent.map(r => <p key={r.id} className="mt-2 [overflow-wrap:anywhere]">{fmt(r.sent_at || r.due_at)} · {r.content}</p>)}
      </details>}
    </Card>
  );
}
