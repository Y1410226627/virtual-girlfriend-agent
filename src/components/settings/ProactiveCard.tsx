'use client';
import { LocalText } from '@/components/Locale';

import { Card } from '@/components/ui';
import { errMsg } from '@/lib/utils';
import { withCompanionQuery } from '@/components/chat/companion-query';
import type { SaveFn, SetFieldFn, SetToast } from './shared';

export function ProactiveCard({
  form,
  set,
  save,
  saving,
  setToast,
  reload,
  companionId,
}: {
  form: Record<string, string>;
  set: SetFieldFn;
  save: SaveFn;
  saving: boolean;
  setToast: SetToast;
  reload: () => void;
  /** 当前伴侣：让她"立刻试一次"主动消息时针对该伴侣触发 */
  companionId: number;
}) {
  return (
    <Card
      title="主动消息"
      right={
        <button
          className="btn-ghost"
          onClick={async () => {
            try {
              const r = await fetch(withCompanionQuery('/api/proactive', companionId), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ force: true }),
              });
              const j = (await r.json().catch(() => ({}))) as {
                sent?: boolean;
                message?: string;
                reason?: string;
                error?: string;
              };
              if (!r.ok) {
                setToast(j.error || `操作失败 ${r.status}`);
                return;
              }
              setToast(j.sent ? `她发来了：${j.message ?? ''}` : `这次没有发：${j.reason ?? '未知原因'}`);
              reload();
            } catch (e) {
              setToast(errMsg(e) || '操作失败');
            }
          }}
        >
          立刻试一次
        </button>
      }
    >
      <div className="grid gap-3 md:grid-cols-4">
        <div>
          <label className="label">频率</label>
          <select className="input" value={form.proactive_frequency ?? 'medium'} onChange={(e) => set('proactive_frequency', e.target.value)}>
            <option value="off"><LocalText value="关闭" /></option>
            <option value="low">低（每天最多 1 条）</option>
            <option value="medium">中（每天最多 2 条）</option>
            <option value="high">高（每天最多 3 条）</option>
          </select>
        </div>
        <div>
          <label className="label">免打扰开始</label>
          <input className="input" type="time" value={form.quiet_start ?? '23:00'} onChange={(e) => set('quiet_start', e.target.value)} />
        </div>
        <div>
          <label className="label">免打扰结束</label>
          <input className="input" type="time" value={form.quiet_end ?? '08:00'} onChange={(e) => set('quiet_end', e.target.value)} />
        </div>
        <div>
          <label className="label">免打扰开关</label>
          <select className="input" value={String(form.dnd ?? 'off')} onChange={(e) => set('dnd', e.target.value)}>
            <option value="off">正常</option>
            <option value="true">开启（不主动发消息）</option>
          </select>
        </div>
      </div>
      <p className="dim mt-3 leading-relaxed">
        免打扰同样适用于生活事件和普通主动联系。你设置的定时提醒默认照常发送，可在相处偏好中单独暂停。连续两次未回应后，日常主动联系会暂停。
      </p>
      <button className="btn mt-3" onClick={() => save(['proactive_frequency', 'quiet_start', 'quiet_end', 'dnd'], '主动消息设置已保存')} disabled={saving}>
        保存
      </button>
    </Card>
  );
}