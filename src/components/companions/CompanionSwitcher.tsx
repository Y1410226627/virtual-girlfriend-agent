'use client';
import { LocalText } from '@/components/Locale';

import { useRef } from 'react';
import { NavIcon } from '@/components/NavIcon';
import { useApi, Chip } from '@/components/ui';
import { statusLabelOf, type RosterView, type RosterEntry } from './shared';

/**
 * 聊天主页顶部「伴侣切换器」：点开弹出通讯录，选择后切换当前聊天对象。
 * 说明：本组件自包含（自取 roster）；接入聊天主页由 T05 负责（传 currentId / onSwitch）。
 * 未传 onSwitch 时默认写 localStorage('companionId') 并以查询参数跳转。
 */
export function CompanionSwitcher({
  currentId = 1,
  onSwitch,
  onOpenRoster,
}: {
  currentId?: number;
  onSwitch?: (id: number) => void;
  onOpenRoster?: () => void;
}) {
  const { data, loading, error, reload } = useApi<RosterView>('/api/companions');
  const dialog = useRef<HTMLDialogElement>(null);
  const all: RosterEntry[] = [
    ...(data?.girlfriends ?? []),
    ...(data?.pursuing ?? []),
    ...(data?.acquaintances ?? []),
    ...(data?.primary ? [data.primary] : []),
  ];

  const select = (id: number) => {
    dialog.current?.close();
    if (id === currentId) return;
    if (onSwitch) {
      onSwitch(id);
      return;
    }
    try {
      window.localStorage.setItem('companionId', String(id));
    } catch {
      /* ignore */
    }
    window.location.href = `/?companionId=${id}`;
  };

  return (
    <div className="inline-flex">
      <button type="button" className="switch-actor" aria-label="切换伴侣" title="切换伴侣"
        aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        <NavIcon href="/companions" />
      </button>
      <dialog ref={dialog} className="history-dialog ink-1" aria-label="切换伴侣"
        onClick={e=>{if (e.target === dialog.current) dialog.current?.close();}}>
        <div className="p-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="section-title">切换伴侣</h2>
            <button className="btn-ghost" onClick={() => dialog.current?.close()}><LocalText value="关闭" /></button>
          </div>
          {loading ? <p className="dim">正在读取通讯录…</p> : error ? (
            <button className="btn-soft" onClick={reload}>读取失败，点此重试</button>
          ) : null}
          {all.length ? (
            all.map((e) => (
              <button
                key={e.id}
                aria-pressed={e.id === currentId}
                className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-sm transition ${
                  e.id === currentId ? 'accent-soft acc' : 'ink-2 hover:accent-soft'
                }`}
                onClick={() => select(e.id)}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate">{e.displayName}</span>
                  {e.unread > 0 ? (
                    <span className="rounded-full bg-rose-500 px-1.5 text-[10px] text-white">{e.unread > 9 ? '9+' : e.unread}</span>
                  ) : null}
                </span>
                <Chip tone={e.status === 'girlfriend' ? 'rose' : 'plain'}>{statusLabelOf(e.status, e.statusLabel)}</Chip>
              </button>
            ))
          ) : loading || error ? null : (
            <div className="dim px-3 py-2">通讯录里还没有别人</div>
          )}
          {onOpenRoster ? (
            <button className="mt-1 w-full rounded-xl px-3 py-2 text-left text-xs acc hover:accent-soft" onClick={() => { dialog.current?.close(); onOpenRoster(); }}>
              打开通讯录 →
            </button>
          ) : null}
        </div>
      </dialog>
    </div>
  );
}
