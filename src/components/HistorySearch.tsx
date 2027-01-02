'use client';
import { LocalText } from '@/components/Locale';

import { useEffect, useRef, useState } from 'react';
import { withCompanionQuery } from './chat/companion-query';
import { fmtTime } from './ui';
import type { HistoryScope } from '@/lib/history-search';

const tabs = [['messages','聊天'],['memories','记忆'],['diaries','日记']] as const;
const labels: Record<string,string> = { user:'我', assistant:'她', active:'记忆', archived:'已归档' };
type Item = {id:number; label:string; content:string; created_at:string};

function Highlight({text,query}: {text:string;query:string}) {
  const start = text.toLowerCase().indexOf(query.toLowerCase());
  if (start < 0) return text;
  return <>{text.slice(0,start)}<mark className="rounded accent-soft acc">{text.slice(start,start+query.length)}</mark>{text.slice(start+query.length)}</>;
}

export default function HistorySearch({companionId,onClose}:{companionId:number;onClose:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const [scope,setScope]=useState<HistoryScope>('messages');
  const [text,setText]=useState('');
  const [query,setQuery]=useState('');
  const [items,setItems]=useState<Item[]>([]);
  const [before,setBefore]=useState(0);
  const [next,setNext]=useState<number|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [retry,setRetry]=useState(0);

  useEffect(()=>{
    const el=dialog.current!;
    el.showModal();
    el.querySelector('input')?.focus();
    return ()=>el.close();
  },[]);

  function startSearch(term:string, tab:HistoryScope) {
    if(tab===scope && term===query) {setRetry(x=>x+1);return;}
    setItems([]);setBefore(0);setNext(null);setError('');
    setBusy(!!term);setQuery(term);setScope(tab);
  }
  useEffect(()=>{
    if(!query) return;
    const controller=new AbortController();
    setBusy(true);
    setError('');
    fetch(withCompanionQuery('/api/search',companionId),{
      method:'POST', headers:{'Content-Type':'application/json'},signal:controller.signal,
      body:JSON.stringify({scope,query,before}),
    }).then(async r=>{
      if(!r.ok)throw Error();
      const data=await r.json() as {items:Item[];next:number|null};
      if(controller.signal.aborted)return;
      setItems(cur=>before?[...cur.filter(x=>x.id>=before),...data.items]:data.items);
      setNext(data.next);
    }).catch(()=>{if(!controller.signal.aborted)setError('搜索失败，请检查本机服务或重新登录。');})
      .finally(()=>{if(!controller.signal.aborted)setBusy(false);});
    return ()=>controller.abort();
  },[scope,query,before,companionId,retry]);

  return <dialog ref={dialog} className="history-dialog ink-1" aria-labelledby="history-title"
    onCancel={onClose} onClick={e=>{if(e.target===dialog.current)onClose();}}>
    <div className="flex max-h-[82dvh] flex-col p-5">
      <div className="flex items-center justify-between">
        <h2 id="history-title" className="text-lg font-semibold"><LocalText value="搜索过往" /></h2>
        <button className="btn-ghost" onClick={onClose}><LocalText value="关闭" /></button>
      </div>
      <form className="my-4 flex gap-2" onSubmit={e=>{e.preventDefault();startSearch(text.trim(),scope);}}>
        <input className="input min-w-0" type="search" maxLength={80} aria-label="搜索关键词" value={text}
          autoComplete="off" placeholder="输入关键词，例如「乌龙茶」" onChange={e=>{setText(e.target.value);if(!e.target.value.trim())startSearch('',scope);}}/>
        <button className="btn shrink-0" disabled={!text.trim()||busy}><LocalText value="搜索" /></button>
      </form>
      <div className="mb-4 flex gap-2">
        {tabs.map(([id,label])=><button key={id} aria-pressed={id===scope} className={id===scope?'btn-soft':'btn-ghost'}
          onClick={()=>startSearch(text.trim(),id)}>{label}</button>)}
      </div>
      <p aria-live="polite" className="dim mb-2">{error || (busy?'正在查找…':!query?'仅搜索当前角色的本机记录，不调用模型。':items.length?
        '“'+query+'” · 已显示 '+items.length+' 条':'没有匹配的记录，试试更短的关键词。')}</p>
      {error && <button className="btn-soft" onClick={()=>setRetry(x=>x+1)}><LocalText value="重试" /></button>}
      <div key={query+scope} className="overflow-y-auto overscroll-contain">
        {items.map(x=><article key={x.id} className="border-t line py-3">
          <p className="mb-1 text-xs ink-2">{labels[x.label]||x.label} · {fmtTime(x.created_at)}</p>
          <div className="whitespace-pre-wrap break-words text-sm leading-relaxed"><Highlight text={x.content} query={query}/></div>
        </article>)}
        {next && !error && <button className="btn-ghost w-full" disabled={busy} onClick={()=>setBefore(next)}>更早的记录</button>}
      </div>
    </div>
  </dialog>;
}
