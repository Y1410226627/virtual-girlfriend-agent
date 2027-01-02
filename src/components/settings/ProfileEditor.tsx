'use client';
import { LocalText, useTranslate } from '@/components/Locale';

import { useState } from 'react';
import { chatBaseError, providerBase } from '@/lib/provider-url';
import type { ProfileForm, ProfilePostResult, ProfileTestResult, SetToast } from './shared';

const blank = { label: '', base_url: '', api_key: '', chat_model: '', analysis_model: '', note: '' };
const fields = [
  ['base_url', '接口地址 · Base URL', '服务商地址，通常以 /v1 结尾'],
  ['chat_model', '聊天模型', '准确填写模型 ID'],
  ['api_key', 'API Key', '本机服务无需密钥时可留空'],
  ['label', '档案名称', '可选，默认使用模型名'],
  ['analysis_model', '后台分析模型', '可选，默认跟随聊天模型'],
  ['note', '备注', '可选，方便区分多个服务'],
] as const;

export function ProfileEditor({ editingId, pf, setPf, setEditingId, first, profilePost, setToast }: {
  editingId: number | null;
  pf: ProfileForm;
  setPf: React.Dispatch<React.SetStateAction<ProfileForm>>;
  setEditingId: React.Dispatch<React.SetStateAction<number | null>>;
  first: boolean;
  profilePost: (body: Record<string, unknown>, reloadAfter?: boolean) => Promise<ProfilePostResult>;
  setToast: SetToast;
}) {
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [result, setResult] = useState<ProfileTestResult | null>(null);
  const base = providerBase(pf.base_url);
  const clear = () => {
    setEditingId(null);
    setPf(blank);
    setResult(null);
  };
  const submit = async (test: boolean) => {
    const error = chatBaseError(pf.base_url);
    if (error || !pf.chat_model.trim()) {
      setResult({ error: error || '请输入聊天模型名' });
      return;
    }
    const draft = { ...pf, base_url: base, chat_model: pf.chat_model.trim(), api_key: pf.api_key.trim(),
      label: pf.label.trim() || pf.chat_model.trim(), analysis_model: pf.analysis_model?.trim() || pf.chat_model.trim() };
    setBusy(test ? 'test' : 'save');
    setResult(null);
    try {
      if (test) {
        const j = await profilePost({ ...draft, action: 'test_profile', timeoutMs: 15000 }, false);
        setResult(j.result || { error: j.error || '测试失败' });
      } else {
        const j = await profilePost({ ...draft, action: editingId ? 'update_profile' : 'save_profile', id: editingId });
        if (!j.ok) {
          setResult({ error: j.error || '保存失败' });
          return;
        }
        setToast(first ? '配置已启用，可返回聊天' : editingId ? '已保存修改' : '档案已保存，选择「设为当前」即可启用');
        clear();
      }
    } finally {
      setBusy(null);
    }
  };

  const translate=useTranslate();
  const field = ([key, label, hint]: typeof fields[number]) => (
    <label key={key} className="min-w-0">
      <span className="label">{translate(label)}</span>
      <input id={'pf_' + key} className="input" type={key === 'api_key' ? 'password' : 'text'}
        autoComplete={key === 'api_key' ? 'new-password' : 'off'} spellCheck={false}
        placeholder={editingId && key === 'api_key' ? '保持不变请留空' : translate(hint)} value={pf[key] || ''}
        onChange={(e) => { setPf({ ...pf, [key]: e.target.value }); setResult(null); }} />
    </label>
  );
  return (
    <fieldset disabled={!!busy} className="mt-4 min-w-0 rounded-2xl border line surf p-4">
      <legend className="px-1 text-sm font-semibold ink-1">{translate(editingId ? '编辑档案' : first ? '连接第一个模型' : '新增档案')}</legend>
      <p className="mb-3 text-xs leading-relaxed ink-2">
        <LocalText value="选择支持 Chat Completions 的服务。聊天上下文、相关记忆和知识库片段会发送给所选服务，后台分析也可能计费。" />
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        {fields.slice(0, 3).map(field)}
      </div>
      <details className="mt-3 text-sm ink-2" open={!!editingId || !first}>
        <summary className="cursor-pointer py-1"><LocalText value="档案名称、分析模型与备注（可选）" /></summary>
        <div className="mt-2 grid gap-3 md:grid-cols-2">{fields.slice(3).map(field)}</div>
      </details>
      {base ? <p className="mt-3 break-all text-xs ink-2">请求目标 · {base}/chat/completions</p> : null}
      {base.startsWith('http:') && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname) ?
        <p className="mt-2 text-sm text-amber-700 dark:text-amber-300">当前使用明文 HTTP。远程服务建议使用 HTTPS。</p> : null}
      <div className="mt-4 flex flex-wrap gap-2">
        {!editingId && <button className="btn-ghost" onClick={() => submit(true)}>{translate(busy === 'test' ? '连接中…' : '先测试连接')}</button>}
        <button className="btn" onClick={() => submit(false)}>{translate(busy === 'save' ? '保存中…' : editingId ? '保存修改' : first ? '保存并启用' : '保存档案')}</button>
        {editingId ? <button className="btn-ghost" onClick={clear}>取消编辑</button> : !first ? (
          <button className="btn-ghost" onClick={async () => {
            const j = await profilePost({ action: 'save_current' });
            setToast(j.error || '已把当前设置存为新档案');
          }}>复制当前配置</button>
        ) : null}
      </div>
      {!editingId && <p className="dim mt-2"><LocalText value="测试只发送固定短句，不会保存配置或附带聊天记录，服务商可能收费。" /></p>}
      <div role="status" className="mt-2 text-sm ink-1">
        {result?.ok ? '连接成功 · ' + result.ms + ' ms，保存后生效' : result?.error}
      </div>
    </fieldset>
  );
}
