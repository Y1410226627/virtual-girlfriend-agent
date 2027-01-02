'use client';
import { LocalText } from '@/components/Locale';

import { useState } from 'react';
import { useApi } from '../ui';

type Memory={id:number;content:string};
type Mode='记住'|'记错了'|'别再提';
export function MemoryEditor({id,text,close}:{id:number;text:string;close:()=>void}) {
  const [mode,setMode]=useState<Mode>('记住');
  const [value,setValue]=useState(text.slice(0,300));
  const [record,setRecord]=useState<number>();
  const [status,setStatus]=useState('');
  const [saving,setSaving]=useState(false);
  const url='/api/memories?companionId='+id;
  const {data,loading,error}=useApi<{memories:Memory[]}>(mode==='记错了'?url+'&limit=100':null);
  async function save() {
    if(saving)return;
    setSaving(true);
    try {
      const mute=mode==='别再提';
      const r=await fetch(mute?'/api/companionship?companionId='+id:url,{
        method:mode==='记错了'?'PATCH':'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify(mute?{action:'hide',value}:{id:record,content:value.trim()})
      });
      if(!r.ok||!(await r.json()).ok)throw Error();
      setStatus('已保存');
    } catch { setStatus('保存失败，请核对内容后重试'); }
    finally {setSaving(false);}
  }
  return <dialog aria-label="管理这条消息的记忆" ref={node=>{if(node&&!node.open)node.showModal();}} onCancel={close}
    className="m-auto w-[min(92vw,420px)] max-h-[85dvh] rounded-3xl surf p-5 text-sm shadow-soft backdrop:bg-black/40">
    <div className="flex justify-between items-center mb-3"><strong>关于这条消息</strong><button className="btn-ghost" onClick={close}><LocalText value="关闭" /></button></div>
    <fieldset disabled={saving} className="space-y-4 min-w-0">
      <div className="flex flex-wrap gap-1">{(['记住','记错了','别再提'] as const).map(m=>
        <button key={m} aria-pressed={mode===m} className={mode===m?'btn-soft':'btn-ghost'} onClick={()=>{
          setMode(m);setRecord(undefined);setValue(m==='记住'?text.slice(0,300):'');setStatus('');
        }}>{m}</button>)}</div>
      {mode==='记错了'&&<>
        <select aria-label="选择要纠正的记忆" className="input" value={record??''} onChange={e=>{
          const item=data?.memories.find(m=>m.id===Number(e.target.value));
          setRecord(item?.id);setValue(item?.content??'');setStatus('');
        }}>
          <option value="">{loading?'读取中…':error?'读取失败':'选择最近的记忆'}</option>
          {data?.memories.map(m=><option key={m.id} value={m.id}>{m.content.slice(0,60)}</option>)}
        </select>
        <a className="block underline" href={'/memories?companionId='+id}>查找更早的记忆</a>
      </>}
      <p className="dim">{mode==='别再提'?'填写一个 2 到 40 字的关键词。按原词隐藏，可在相处偏好中恢复。聊天记录和导出仍保留。':
        mode==='记错了'?'直接修改选中的记忆，原聊天记录不变。':'请核对说话人和内容。保存后成为当前角色的长期记忆。'}</p>
      <textarea aria-label="记忆内容" className="input" rows={4} value={value} maxLength={mode==='别再提'?40:mode==='记住'?300:2000}
        onChange={e=>{setValue(e.target.value);setStatus('');}}/>
      <div className="flex items-center gap-2">
        <button className="btn-soft" disabled={status==='已保存'||!value.trim()||(mode==='记错了'&&!record)||(mode==='别再提'&&value.trim().length<2)} onClick={save}>{saving?'保存中…':'保存'}</button>
        <span role="status">{status}</span>
      </div>
    </fieldset>
  </dialog>;
}
