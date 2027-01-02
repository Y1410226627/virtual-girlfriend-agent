'use client';
import { LanguagePicker } from '@/components/Locale';

import { SettingsSections, type SettingsSection } from '@/components/settings/SettingsSections';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useApi, PageHeader, Loading, ErrorBox, Toast } from '@/components/ui';
import { errMsg } from '@/lib/utils';
import { withCompanionQuery } from '@/components/chat/companion-query';
import { useCompanionId, CompanionScopeBar } from '@/components/CompanionScopeBar';
import type { SettingsResponse, EffectiveInfo, ProfileForm, ProfileTestResult, CustomValues, PingResult } from '@/components/settings/shared';
import { AppearanceCard } from '@/components/settings/AppearanceCard';
import { DEFAULT_SKIN, isSkinId, type SkinId } from '@/lib/skins';
import { ModelProfileCard } from '@/components/settings/ModelProfileCard';
import { AdvancedApiCard } from '@/components/settings/AdvancedApiCard';
import { CompanionshipCard } from '@/components/Companionship';
import { SceneCard } from '@/components/settings/SceneCard';
import { LifeIntimacyCard } from '@/components/settings/LifeIntimacyCard';
import { CustomModeCard } from '@/components/settings/CustomModeCard';
import { IdentityCard } from '@/components/settings/IdentityCard';
import { ProactiveCard } from '@/components/settings/ProactiveCard';
import { NotificationCard } from '@/components/settings/NotificationCard';
import { VoiceCard } from '@/components/settings/VoiceCard';
import { KnowledgeCard } from '@/components/settings/KnowledgeCard';
import { RemindersCard } from '@/components/settings/RemindersCard';
import { PhotoCard } from '@/components/settings/PhotoCard';
import { PacingCard } from '@/components/settings/PacingCard';
import { PrivacyCard } from '@/components/settings/PrivacyCard';
import { AboutCard } from '@/components/settings/AboutCard';

export default function SettingsPage() {
  // 当前伴侣（URL ?companionId= → localStorage → 缺省主女友）：
  // 只有「伴侣级」取数才带它（她的 persona/名字、/api/state 数值、伴侣级导出、custom_values、
  // 主动消息试一次、只清空本伴侣聊天记录）；LLM/向量/模型档案/语音/自检/恢复出厂等全局配置一律不带。
  const companionId = useCompanionId();
  const [section, setSection] = useState<SettingsSection>('models');
  const { data, loading, error, reload } = useApi<SettingsResponse>(withCompanionQuery('/api/settings', companionId));
  const [form, setForm] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<string | null>(null);
  const [ping, setPing] = useState<PingResult | null>(null);
  const [pinging, setPinging] = useState(false);
  const [saving, setSaving] = useState(false);
  // 用户改过的字段（未保存前，后台 reload 只跳过这些字段，其余照常回填）
  const dirtyRef = useRef<Set<string>>(new Set());
  const [pf, setPf] = useState<ProfileForm>({ label: '', base_url: '', api_key: '', chat_model: '', analysis_model: '', note: '' });
  const [editingId, setEditingId] = useState<number | null>(null);
  const [testing, setTesting] = useState<number | null>(null);
  const [testResults, setTestResults] = useState<Record<number, ProfileTestResult>>({});
  // 自定义模式（数值直控）
  const [cv, setCv] = useState<CustomValues | null>(null);
  // 外观主题：'light' | 'dark'（默认跟随系统，由 layout 的初始化脚本决定）
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  // 配色皮肤（只存本机 localStorage，不进数据库）
  const [skin, setSkin] = useState<SkinId>(DEFAULT_SKIN);
  // 桌面通知开关：null = 尚未在客户端读取（SSR 占位）
  const [notifySupported, setNotifySupported] = useState<boolean | null>(null);
  const [notifyPerm, setNotifyPerm] = useState<NotificationPermission>('default');
  const [notifyOn, setNotifyOn] = useState(false);
  // 语音试听是否进行中
  const [ttsTesting, setTtsTesting] = useState(false);
  // 上一次保存被服务端跳过的"非法值"字段（保留用户输入 + 红色提示，P1-57）
  const [saveErrors, setSaveErrors] = useState<string[]>([]);

  // 客户端读取通知能力 / 权限 / 开关（SSR 安全）
  useEffect(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setNotifySupported(false);
      return;
    }
    setNotifySupported(true);
    setNotifyPerm(Notification.permission);
    try {
      setNotifyOn(window.localStorage.getItem('notify_enabled') === '1' && Notification.permission === 'granted');
    } catch {
      setNotifyOn(false);
    }
  }, []);

  // 读取当前实际生效的主题与皮肤（<html> 上的 class/data-skin 才是真相）
  useEffect(() => {
    setTheme(document.documentElement.classList.contains('dark') ? 'dark' : 'light');
    const saved = document.documentElement.getAttribute('data-skin') ?? window.localStorage.getItem('gf-skin');
    setSkin(isSkinId(saved) ? saved : DEFAULT_SKIN);
  }, []);

  // 立即切换并持久化；下次打开由 layout 的初始化脚本读取
  const applyTheme = (t: 'light' | 'dark') => {
    setTheme(t);
    try {
      window.localStorage.setItem('theme', t);
    } catch {
      /* ignore */
    }
    document.documentElement.classList.toggle('dark', t === 'dark');
  };

  // 切换配色皮肤：立即生效并持久化；默认皮肤移除 data-skin 即可
  const applySkin = (s: SkinId) => {
    setSkin(s);
    try {
      window.localStorage.setItem('gf-skin', s);
    } catch {
      /* ignore */
    }
    if (s === DEFAULT_SKIN) document.documentElement.removeAttribute('data-skin');
    else document.documentElement.setAttribute('data-skin', s);
  };

  // 通知开关：开启时申请权限；关闭时只写本地开关
  const toggleNotify = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setToast('当前浏览器不支持通知');
      return;
    }
    if (notifyOn) {
      try {
        window.localStorage.setItem('notify_enabled', '0');
      } catch {
        /* ignore */
      }
      setNotifyOn(false);
      setToast('已关闭桌面通知');
      return;
    }
    let perm: NotificationPermission = Notification.permission;
    try {
      perm = await Notification.requestPermission();
    } catch {
      /* ignore */
    }
    setNotifyPerm(perm);
    if (perm === 'granted') {
      try {
        window.localStorage.setItem('notify_enabled', '1');
      } catch {
        /* ignore */
      }
      setNotifyOn(true);
      setToast('已开启：她不看页面时发消息会在后台提醒你');
    } else if (perm === 'denied') {
      setToast('浏览器里拒绝了通知权限，需要在浏览器设置里允许');
    } else {
      setToast('还没有授予通知权限');
    }
  };

  const loadCv = useCallback(async () => {
    try {
      // /api/state 返回的是"该伴侣"的关系/性格/依恋/亲密数值 → 伴侣级，必须带 companionId
      const r = await fetch(withCompanionQuery('/api/state', companionId), { cache: 'no-store' });
      const j = await r.json();
      setCv({
        intimacy: j?.relationship?.intimacy ?? 0,
        trust: j?.relationship?.trust ?? 0,
        emotional_balance: j?.relationship?.emotional_balance ?? 0,
        unresolved_tension: j?.relationship?.unresolved_tension ?? 0,
        repair_credit: j?.relationship?.repair_credit ?? 0,
        mood: j?.relationship?.mood ?? '',
        stage: Number(j?.relationship?.stage ?? 0),
        personality: { ...(j?.personality?.values || {}) },
        anxiety: j?.attachment?.anxiety ?? 30,
        avoidance: j?.attachment?.avoidance ?? 30,
        libido: j?.intimacy?.libido ?? 0,
        intimacy_need: j?.intimacy?.need ?? 0,
        sexual_satisfaction: j?.intimacy?.satisfaction ?? 0,
        sexual_stress: j?.intimacy?.stress ?? 0,
      });
    } catch {
      /* ignore */
    }
  }, [companionId]);

  useEffect(() => {
    if (data?.settings) {
      const f: Record<string, string> = { ...data.settings };
      // 名字/共同故事以 personas 为准（settings 里那份是历史镜像，可能恒为空 → 否则"保存"会把名字抹掉）
      if (data.persona?.agent_name) f.agent_name = data.persona.agent_name;
      if (data.persona?.self_story) f.agent_story = data.persona.self_story;
      // 已改过但还没保存的字段保留用户当前输入，其余回填服务端值
      setForm((prev) => {
        const next: Record<string, string> = { ...f };
        for (const k of dirtyRef.current) {
          if (prev[k] !== undefined) next[k] = prev[k];
        }
        return next;
      });
    }
  }, [data]);

  // 切换伴侣：清空"未保存草稿"标记（dirty）与非法值提示，避免把 A 的未保存内容写进 B。
  // 用 prevRef 守卫：初次挂载（companionId=1）与后续取值不变时不触发，零额外渲染/请求、交互不变。
  const prevCompanionRef = useRef(companionId);
  useEffect(() => {
    if (prevCompanionRef.current === companionId) return;
    prevCompanionRef.current = companionId;
    dirtyRef.current.clear();
    setSaveErrors([]);
  }, [companionId]);

  // 切换伴侣后重新读取该伴侣的数值直控面板（loadCv 每次都按当前 companionId 取数）
  useEffect(() => {
    void loadCv();
  }, [loadCv]);

  const set = (k: string, v: string) => {
    dirtyRef.current.add(k);
    setForm((s) => ({ ...s, [k]: v }));
  };

  // 保存：永远只提交该卡片自己负责的字段（keys 由调用方显式给出），
  // overrides 用于提交"目标值"（避开 setState 异步导致的旧值回写）。
  // 返回是否成功，便于调用方决定后续动作。
  const save = async (
    keys: string[],
    msg = '已保存',
    overrides?: Record<string, string>
  ): Promise<boolean> => {
    setSaving(true);
    const payload: Record<string, string> = {};
    for (const k of keys) {
      const v = overrides && Object.prototype.hasOwnProperty.call(overrides, k) ? overrides[k] : form[k];
      if (v === undefined || v === null) continue;
      payload[k] = v;
    }
    try {
      const r = await fetch(withCompanionQuery('/api/settings', companionId), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: payload }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || String(r.status));
      // 服务端对非法值（URL / 时间格式 / 非数字等）会静默跳过，不进 changed。
      // 这里如实提示被跳过的字段，避免"部分保存"被谎报成"已保存"。
      // *_api_key 为空/掩码时按"不修改"处理属预期行为，不视为失败。
      const changed: string[] = Array.isArray(j?.changed) ? j.changed : [];
      const failed = Object.keys(payload).filter((k) => !changed.includes(k) && !k.endsWith('_api_key'));
      setSaveErrors(failed);
      setToast(j?.error ? j.error : failed.length ? `部分设置未保存（格式不正确）：${failed.join('、')}` : msg);
      // P1-57：只对"成功保存"的字段清 dirty；被跳过的非法字段保留用户输入（红色错误提示见页面顶部），
      // 否则 reload() 会用服务端旧值把用户刚填的非法值覆盖掉。
      for (const k of keys) {
        if (!failed.includes(k)) dirtyRef.current.delete(k);
      }
      if (keys.some(k => k.startsWith('llm_') || k.startsWith('embedding_'))) {
        setPing(null);
        setTestResults({});
      }
      reload();
      return failed.length === 0;
    } catch (e) {
      setToast(`保存失败：${errMsg(e)}`);
      return false;
    } finally {
      setSaving(false);
    }
  };

  // 语音试听：调 /api/tts 拿 mp3 直接播（读取的是已保存的配置，所以要先保存再试听）
  const testTts = async () => {
    setTtsTesting(true);
    try {
      const r = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '嗨，能听到我说话吗？我是你的她呀。' }),
      });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        setToast(j?.error || '试听失败');
        return;
      }
      const blob = await r.blob();
      const url = URL.createObjectURL(blob);
      const a = new Audio(url);
      a.onended = () => URL.revokeObjectURL(url);
      a.onerror = () => URL.revokeObjectURL(url);
      await a.play();
      setToast('正在试听…（试听用的是已保存的配置）');
    } catch (e) {
      setToast(`试听失败：${errMsg(e)}`);
    } finally {
      setTtsTesting(false);
    }
  };

  const runPing = async () => {
    setPinging(true);
    setPing(null);
    try {
      const r = await fetch('/api/ping', { method: 'POST' });
      const result = await r.json();
      if (!r.ok) throw new Error(result.error || '请重试');
      setPing(result);
      setToast(result.llm?.ok ? '聊天连接正常 · ' + result.llm.ms + ' ms' : result.llm?.error || '聊天连接失败');
    } catch (e) {
      setToast(`自检失败：${errMsg(e)}`);
    } finally {
      setPinging(false);
    }
  };

  // 模型档案 / 向量重建 / 连接测试等属于全局配置（profile 表全局），**不带** companionId；
  // 仅「数值直控 custom_values」写的是该伴侣的关系/性格/依恋/亲密 → 由调用方传 companionScoped=true。
  const profilePost = async (body: Record<string, unknown>, reloadAfter = true, companionScoped = false) => {
    const url = companionScoped ? withCompanionQuery('/api/settings', companionId) : '/api/settings';
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '操作失败');
      if (reloadAfter && j.ok) {
        setPing(null);
        setTestResults({});
        await reload();
      }
      return j;
    } catch (e) {
      const message = errMsg(e);
      setToast(message);
      return { ok: false, message, error: message };
    }
  };

  const testProfile = async (id: number) => {
    setTesting(id);
    setTestResults((s) => ({ ...s, [id]: { pending: true } }));
    const j = await profilePost({ action: 'test_profile', id, timeoutMs: 15000 }, false);
    setTestResults((s) => ({ ...s, [id]: j.result || { error: j.error } }));
    setTesting(null);
  };

  const download = async () => {
    // 导出（action=export）里绝大多数表按 companion_id 取数 → 伴侣级，带 companionId
    const j = await profilePost({ action: 'export' }, false, true);
    if (!j.ok || !j.data) return;
    const blob = new Blob([JSON.stringify(j.data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `虚拟女友-数据导出-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
    setToast('已导出为 JSON 文件');
  };

  const reset = async (keepSettings: boolean) => {
    const tip = keepSettings
      ? '确定清空所有伴侣、群聊、记忆、日记、提醒、知识库和渠道记录吗？设置和模型档案会保留。'
      : '确定清空所有伴侣、群聊、记忆、日记、提醒、知识库和渠道记录吗？设置和模型档案也会清空。';
    if (!confirm(tip)) return;
    if (prompt('所有伴侣的数据都将清空，无法撤销。请输入 RESET 确认')?.trim() !== 'RESET') {
      setToast('已取消');
      return;
    }
    const j = await profilePost({ action: 'reset', keepSettings, confirm: 'RESET' }, false);
    if (j.ok) {
      window.localStorage.removeItem('companionId');
      window.location.replace('/settings');
    }
  };

  if (loading && !data) return <Loading text="正在读设置…" />;
  // 仅初次加载就失败才整页替换；已有数据时用顶部横幅提示，保留已加载内容可继续查看/操作
  if (error && !data) return <ErrorBox message={error} onRetry={reload} />;

  const eff: Partial<EffectiveInfo> = data?.effective || {};
  // 自定义模式开关：'1' 和 'true' 都算开启（历史数据可能存成 true）
  const customOn = form.custom_mode === '1' || form.custom_mode === 'true';
  // 通知状态文案（notifySupported 为 null 表示还在客户端读取中）
  const notifyStatusText =
    notifySupported === null
      ? '读取中…'
      : !notifySupported
        ? '浏览器不支持'
        : notifyOn
          ? '已开启'
          : notifyPerm === 'denied'
            ? '已被浏览器拒绝'
            : '未开启';

  return (
    <div className="pb-10">
      <CompanionScopeBar companionId={companionId} />
      {error ? <ErrorBox message={error} onRetry={reload} /> : null}
      <PageHeader title="设置" desc="模型配置对所有角色生效。资料与提醒按当前角色管理。" />

      {saveErrors.length ? (
        <div className="mx-5 mt-3 rounded-2xl border border-rose-300 px-4 py-2.5 text-xs text-rose-600 md:mx-8">
          以下设置格式不正确、未保存（已保留你的输入，请修改后重试）：{saveErrors.join('、')}
        </div>
      ) : null}

      <div className="px-5 md:px-8">
        <div className="max-w-xs"><LanguagePicker /></div>
        <SettingsSections section={section} onChange={setSection} />
        <div hidden={section !== 'models'} className="space-y-4">

          <ModelProfileCard
            data={data}
            pinging={pinging}
            onRunPing={runPing}
            testResults={testResults}
            testing={testing}
            profilePost={profilePost}
            testProfile={testProfile}
            editingId={editingId}
            setEditingId={setEditingId}
            pf={pf}
            setPf={setPf}
            setToast={setToast}
          />

          <details className="advanced-settings">
            <summary>高级接口与向量检索</summary>
          <AdvancedApiCard form={form} set={set} save={save} saving={saving} eff={eff} profilePost={profilePost} ping={ping} setToast={setToast} />
          </details>

        </div>
        <div hidden={section !== 'companion'} className="space-y-4">
          <CompanionshipCard key={companionId} companionId={companionId} />
          <SceneCard form={form} save={save} />

          <LifeIntimacyCard form={form} set={set} save={save} saving={saving} companionId={companionId} />

          <CustomModeCard customOn={customOn} setForm={setForm} setToast={setToast} cv={cv} setCv={setCv} loadCv={loadCv} save={save} profilePost={profilePost} />

          <PacingCard form={form} set={set} save={save} saving={saving} />
          <IdentityCard form={form} set={set} save={save} saving={saving} />

          <ProactiveCard form={form} set={set} save={save} saving={saving} setToast={setToast} reload={reload} companionId={companionId} />

        </div>
        <div hidden={section !== 'device'} className="space-y-4">
          <AppearanceCard theme={theme} onApplyTheme={applyTheme} skin={skin} onApplySkin={applySkin} />
          <NotificationCard notifyStatusText={notifyStatusText} notifyOn={notifyOn} toggleNotify={toggleNotify} notifyPerm={notifyPerm} notifySupported={notifySupported} />

          <VoiceCard form={form} set={set} save={save} saving={saving} testTts={testTts} ttsTesting={ttsTesting} />

          <PhotoCard form={form} set={set} save={save} saving={saving} companionId={companionId} />

        </div>
        <div hidden={section !== 'data'} className="space-y-4">
          <KnowledgeCard companionId={companionId} />
          <RemindersCard key={companionId} companionId={companionId} />

          <PrivacyCard download={download} reset={reset} setToast={setToast} reload={reload} companionId={companionId} />

          <AboutCard />
        </div>
      </div>

      {toast ? <Toast text={toast} onClose={() => setToast(null)} /> : null}
    </div>
  );
}