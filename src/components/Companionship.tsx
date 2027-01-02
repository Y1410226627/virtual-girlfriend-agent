'use client';
import { LocalText } from '@/components/Locale';

import { useState } from 'react';
import { Card, useApi, fmtTime } from './ui';
import type { preferences } from '@/lib/companion-cues';
import type { stories } from '@/lib/shared-stories';

type Choice={companionId:number};
type Data=ReturnType<typeof preferences>;
type Book={stories:ReturnType<typeof stories>;arc:{title:string;day:number;description:string}|null};

function usePanel<T>(id:number,book=false) {
  const url='/api/companionship?companionId='+id+(book?'&stories=1':'');
  const {data,error,reload}=useApi<T>(url);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  async function save(action:string,fields:Record<string,unknown>={}) {
    if(busy)return false;
    setBusy(true);
    setMessage('');
    try {
      const res=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...fields})});
      if(!res.ok)throw Error();
      await reload();
      setMessage('已保存');
      return true;
    } catch {
      setMessage('没有保存成功，请检查输入或刷新后重试。');
      return false;
    } finally {setBusy(false);}
  }
  const status=<div aria-live="polite" className="dim mt-2">{error?<button className="btn-ghost" onClick={reload}>读取失败，点击重试</button>:busy?'正在保存…':data?message:'正在读取…'}</div>;
  return {data,busy,save,status};
}
const styles=[
  ['natural','自然聊天','跟着话题走，偶尔有动作'],
  ['plain','纯文字','省去括号动作和旁白'],
  ['story','沉浸叙事','保留神态与场景细节'],
] as const;
const when=(ms:number)=>new Date(ms).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});

export function CompanionshipCard({companionId}:Choice) {
  const {data,busy,save,status}=usePanel<Data>(companionId);
  const [word,setWord]=useState('');
  return <Card title="相处偏好" right={<span className="chip-plain"><LocalText value="仅当前角色" /></span>}>
    {data&&<fieldset disabled={busy} className="min-w-0 space-y-5">
      <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label="回复风格">
        {styles.map(([v,label,hint])=><button key={v} type="button" aria-pressed={v===data.style}
          onClick={()=>save('style',{value:v})} className={'rounded-2xl p-3 text-left border line transition '+(v===data.style?'accent-soft acc':'surf-2')}>
          <span className="text-sm font-medium"><LocalText value={label}/>{v===data.style?' ✓':''}</span><span className="mt-1 block text-xs ink-2">{hint}</span>
        </button>)}
      </div>
      <form key={JSON.stringify([data.preferredName,data.avoidName])} className="grid items-end gap-2 sm:grid-cols-[1fr_1fr_auto]" onSubmit={e=>{
        e.preventDefault();
        const f=new FormData(e.currentTarget);
        void save('names',{value:f.get('name'),avoid:f.get('avoid')});
      }}>
        <label className="text-sm">希望她怎么叫你<input className="input mt-1" name="name" maxLength={12} defaultValue={data.preferredName} placeholder="沿用角色设定" /></label>
        <label className="text-sm">别这样叫我<input className="input mt-1" name="avoid" maxLength={12} defaultValue={data.avoidName} placeholder="一个称呼" /></label>
        <button className="btn-soft"><LocalText value="保存称呼" /></button>
      </form>
      <p className="dim">这里保存的称呼持续生效。也可以直接说「今天先别叫我宝宝」，到本地午夜恢复。</p>
      {(data.noAsk||data.noAdvice)&&<div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        当前约定 · {[data.noAsk?'不追问':'',data.noAdvice?'不给建议':''].filter(Boolean).join('、')}
        <button className="btn-soft" onClick={()=>save('reset')}>解除约定</button>
      </div>}
      <div className="rounded-2xl surf-2 p-4 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm font-medium">{data.paused?'已暂停主动联系'+(data.pauseEnd?'至 '+when(data.pauseEnd):''):'主动联系与回访'}</span>
          <button className="btn-soft" onClick={()=>save(data.paused?'resume':'pause')}>{data.paused?'恢复主动联系':'暂停一天'}</button>
        </div>
        <p className="dim">沿用全局免打扰和频率设置。定时提醒单独控制。</p>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={data.allowReminders} onChange={e=>save("allowReminders",{value:e.target.checked})}/>接收我设置的定时提醒</label>
        <p className="dim">开启时免打扰期间也会提醒。关闭后暂停发送，重新开启会补发已到期的任务。</p>
        <p className="dim">试试「周三下午答辩，结束后可以问问我」。当天 19 点后有机会轻问一次，过夜作废。</p>
        {data.visits.map(r=><div key={r.id} className="flex items-center justify-between text-sm">
          {r.topic} · {when(r.due!)} 后<button className="btn-ghost" onClick={()=>save('cancel',{id:r.id})}>取消回访</button>
        </div>)}
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input className="mt-1" type="checkbox" checked={data.shareWithGroups} onChange={e=>save('share',{value:e.target.checked})}/>
        <span>允许她在群聊里使用私聊记忆<span className="dim block mt-1">默认关闭。开启后她在所有群里的发言都可能提到你们私下聊过的事。</span></span>
      </label>
      <div>
        <label className="label" htmlFor="hide-topic">别再提这个话题</label>
        <form className="flex gap-2" onSubmit={async e=>{e.preventDefault();if(await save('hide',{value:word}))setWord('');}}>
          <input id="hide-topic" className="input min-w-0" value={word} required minLength={2} maxLength={40} onChange={e=>setWord(e.target.value)} placeholder="输入有辨识度的关键词" />
          <button className="btn-soft shrink-0">隐藏</button>
        </form>
        <p className="dim mt-2">按原词匹配，最多 30 个。会过滤记忆检索、遮盖发给模型的同名文字。近义词可能漏掉，原记录和导出仍保留。</p>
        <div className="flex flex-wrap gap-2 mt-2">{data.hidden.map(r=><button className="btn-ghost break-all" key={r.id} onClick={()=>save('restore',{id:r.id})}>{r.word} · 恢复</button>)}</div>
      </div>
    </fieldset>}
    {status}
  </Card>;
}

export function StoryBook({companionId}:Choice) {
  const {data,busy,save,status}=usePanel<Book>(companionId,true);
  const [title,setTitle]=useState('');
  const [value,setValue]=useState('');
  const [confirm,setConfirm]=useState('');
  return <Card className="md:col-span-2" title="一起写下的故事" right={<span className="chip-plain">私聊专属</span>}>
    {data?.arc&&<div className="rounded-2xl surf-2 p-4 mb-4">
      <p className="dim">她的虚构日常 · 第 {data.arc.day} 天</p>
      <p className="font-medium my-1">{data.arc.title}</p><p className="text-sm ink-2">{data.arc.description}</p>
    </div>}
    <p className="dim">给一件小事起个暗号，下一次提到时，她就能接上。续写会保留前文，完结后停止引用。最多 24 个故事，每个 60 段。</p>
    {data&&<fieldset className="min-w-0 space-y-3 mt-4" disabled={busy}>
      <form className="space-y-2" onSubmit={async e=>{
        e.preventDefault();if(await save('chapter',{title,value})){setValue('');setTitle('');}
      }}>
        <input className="input" aria-label="故事暗号" required minLength={2} maxLength={12} placeholder="故事暗号，如「瀑布工程」" value={title} onChange={e=>setTitle(e.target.value)} />
        <textarea className="input" aria-label="故事进展" rows={2} required maxLength={180} placeholder="今天给薄荷换了个花盆，结果水从侧边漏出来了。" value={value} onChange={e=>setValue(e.target.value)} />
        <button className="btn-soft">{data.stories.some(r=>r.title===title.trim())?'续写这段故事':'记下这一页'}</button>
      </form>
      {data.stories.map(r=><details key={r.title} className="rounded-2xl surf-2 p-3">
        <summary className="cursor-pointer text-sm font-medium">{r.title} · {r.closed?'已完结':r.entries.length+' 段'}</summary>
        <ol className="my-3 space-y-3 border-l line pl-4">{[...r.entries].reverse().map(e=><li key={e.id}>
          <span className="dim">{fmtTime(e.date)}</span><p className="text-sm break-words">{e.text}</p>
        </li>)}</ol>
        <div className="flex flex-wrap gap-2">
          <button className="btn-soft" onClick={()=>{setTitle(r.title);document.querySelector<HTMLTextAreaElement>('[aria-label="故事进展"]')?.focus();}}>续写</button>
          {!r.closed&&<button className="btn-ghost" onClick={()=>save('finish',{title:r.title})}>完结</button>}
          {confirm===r.title?<><button className="btn-ghost" onClick={()=>setConfirm('')}><LocalText value="取消" /></button>
            <button className="btn-ghost" onClick={async()=>{await save('deleteStory',{title:r.title});setConfirm('');}}>确认删除全部段落</button></>:
          <button className="btn-ghost" onClick={()=>setConfirm(r.title)}>删除故事</button>}
        </div>
      </details>)}
    </fieldset>}
    {status}
  </Card>;
}
