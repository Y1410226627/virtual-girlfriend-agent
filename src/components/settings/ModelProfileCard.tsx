'use client';
import { LocalText } from '@/components/Locale';

import { ProfileEditor } from './ProfileEditor';
import { Card, Chip, fmtTime } from '@/components/ui';
import type { ProfileForm, ProfilePostResult, ProfileTestResult, SettingsResponse, SetToast } from './shared';

export function ModelProfileCard({
  data,
  pinging,
  onRunPing,
  testResults,
  testing,
  profilePost,
  testProfile,
  editingId,
  setEditingId,
  pf,
  setPf,
  setToast,
}: {
  data: SettingsResponse | null;
  pinging: boolean;
  onRunPing: () => void;
  testResults: Record<number, ProfileTestResult>;
  testing: number | null;
  profilePost: (body: Record<string, unknown>, reloadAfter?: boolean) => Promise<ProfilePostResult>;
  testProfile: (id: number) => Promise<void>;
  editingId: number | null;
  setEditingId: React.Dispatch<React.SetStateAction<number | null>>;
  pf: ProfileForm;
  setPf: React.Dispatch<React.SetStateAction<ProfileForm>>;
  setToast: SetToast;
}) {
  // 最近降级时间：at 可能是脏值（undefined/NaN），先判有效性再格式化，避免 toISOString 抛 RangeError 整卡崩溃；
  // 展示完整 fmtTime（含"昨天/x月x日"）而非 .slice(-5) 只取时分，避免跨日后被误当成当天。
  const fallback = data?.usage?.lastFallback;
  const fallbackAt = fallback ? new Date(fallback.at) : null;
  const fallbackAtText = fallbackAt && isFinite(fallbackAt.getTime()) ? fmtTime(fallbackAt.toISOString()) : '—';
  return (
    <Card
      title="模型档案"
      right={
        <button className="btn-ghost" onClick={onRunPing} disabled={pinging || !data?.effective?.configured}>
          <LocalText value={pinging ? '自检中…' : '连接自检'} />
        </button>
      }
    >
      <div className="space-y-2">
        {data?.effective?.configured ? (
          <div className="rounded-2xl accent-soft px-4 py-3 text-sm ink-1">
            <div className="break-all font-medium">{data.effective.model} · {data.effective.activeProfile || '当前配置'}</div>
            <p className="mt-1 break-all text-xs ink-2">{data.effective.baseUrl}</p>
            <p className="mt-2 text-xs leading-relaxed ink-2">
              连接自检会向聊天和已配置的向量服务发送测试文本。只有勾选的备用服务可在故障或冷却期间接收对话、图片和后台分析内容。
            </p>
          </div>
        ) : null}
        {/* 成本透明：今天的调用次数 + 备用链降级提示 */}
        {data?.usage ? (
          <p className="dim">
            今日调用：聊天 {data.usage.chat || 0} · 分析 {data.usage.analysis || 0} · 向量 {data.usage.embedding || 0}
            {data.usage.lastFallback?.label
              ? ` ｜ 最近降级到「${data.usage.lastFallback.label}」（${fallbackAtText}）——说明首选模型当时不可用，检查一下网络或额度`
              : ''}
          </p>
        ) : null}
        {(data?.profiles || []).map((p) => {
          // key 结构对齐后端 makeKey：`${kind}|${id}|${baseUrl}|${model}`（baseUrl 去尾斜杠）
          const h = data?.health?.[`chat|${p.id}|${(p.base_url || '').replace(/\/+$/, '')}|${p.chat_model}`];
          const tr = testResults[p.id];
          return (
            <div
              key={p.id}
              className={`rounded-2xl border px-3.5 py-3 ${
                p.is_default && !p.example ? 'border-rose-300 accent-soft' : 'line surf'
              }`}
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium ink-1">{p.label}</span>
                {p.example ? <Chip tone="plain">未配置示例</Chip> : p.is_default ? <Chip>当前使用</Chip> : null}
                {h?.cooling ? <Chip tone="plain">冷却中 {h.cooldownLeftSec}s</Chip> : null}
                <span className="break-all text-xs ink-3">
                  {p.chat_model} · {p.base_url}
                </span>
              </div>
              {!p.example && (
                <label className="mt-2 flex items-center gap-2 text-xs ink-2">
                  <input type="checkbox" checked={!!p.fallbackAllowed} onChange={async (event) => {
                    const allow = event.target.checked;
                    const j = await profilePost({ action: 'set_fallback', id: p.id, allow });
                    setToast(j.ok ? (allow ? '已允许自动备用' : '已关闭自动备用') : j.error || '设置失败');
                  }} />
                  允许作为自动备用
                </label>
              )}
              {p.note ? <div className="dim mt-1">{p.note}</div> : null}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {!p.is_default && !p.example ? (
                  <button
                    className="btn !py-1.5 text-xs"
                    onClick={async () => setToast((await profilePost({ action: 'apply_profile', id: p.id })).message)}
                  >
                    设为当前
                  </button>
                ) : null}
                <button className="btn-ghost !py-1.5 text-xs" onClick={() => testProfile(p.id)} disabled={testing !== null || p.example}>
                  {testing === p.id ? '测试中…' : '测试'}
                </button>
                <button
                  className="btn-ghost !py-1.5 text-xs"
                  onClick={() => {
                    setEditingId(p.id);
                    setPf({ label: p.label, api_key: '', base_url: p.base_url, chat_model: p.chat_model,
                      analysis_model: p.analysis_model, note: p.note });
                  }}
                >
                  编辑
                </button>
                {!p.is_default ? (
                  <>
                    <button
                      className="btn-ghost !px-2 !py-1.5 text-xs"
                      title="备用顺序上移"
                      onClick={async () => {
                        const j = await profilePost({ action: 'move_profile', id: p.id, dir: -1 });
                        setToast(j.ok ? '已上移备用顺序' : j.error || '调整失败');
                      }}
                    >
                      ↑
                    </button>
                    <button
                      className="btn-ghost !px-2 !py-1.5 text-xs"
                      title="备用顺序下移"
                      onClick={async () => {
                        const j = await profilePost({ action: 'move_profile', id: p.id, dir: 1 });
                        setToast(j.ok ? '已下移备用顺序' : j.error || '调整失败');
                      }}
                    >
                      ↓
                    </button>
                  </>
                ) : null}
                <button
                  className="btn-ghost !py-1.5 text-xs"
                  onClick={async () => {
                    if (!confirm(`删除档案「${p.label}」？${p.is_default ? "当前档案删除后将切换到已授权备用，若无则恢复环境配置。" : ""}`)) return;
                    const j = await profilePost({ action: 'delete_profile', id: p.id });
                    setToast(j.ok ? '已删除' : '删除失败');
                  }}
                >
                  删除
                </button>
                {tr ? (
                  <span className="text-[11px]">
                    {tr.pending ? (
                      '…'
                    ) : tr.ok ? (
                      <span className="acc">✅ {tr.ms}ms「{tr.reply}」</span>
                    ) : (
                      <span className="text-sky-600">❌ {String(tr.error).slice(0, 60)}</span>
                    )}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <ProfileEditor key={editingId || 'new'} editingId={editingId} pf={pf} setPf={setPf} setEditingId={setEditingId}
        first={!data?.effective?.configured} profilePost={profilePost} setToast={setToast} />
    </Card>
  );
}