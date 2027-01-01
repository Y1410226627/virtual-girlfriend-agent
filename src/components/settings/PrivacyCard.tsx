'use client';

import { Card } from '@/components/ui';
import { withCompanionQuery } from '@/components/chat/companion-query';
import type { SetToast } from './shared';

export function PrivacyCard({
  download,
  reset,
  setToast,
  reload,
  companionId,
}: {
  download: () => void;
  reset: (keepSettings: boolean) => void;
  setToast: SetToast;
  reload: () => void;
  /** 当前伴侣：「只清空聊天记录」只清空该伴侣的消息（wipeAllMessages 走 cId 作用域） */
  companionId: number;
}) {
  return (
    <Card title="隐私与数据">
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost" onClick={download}>
          导出当前伴侣资料（JSON）
        </button>
        <button
          className="btn-ghost"
          onClick={async () => {
            if (!confirm('确定清空聊天记录吗？记忆、性格、关系状态会保留。')) return;
            try {
              const r = await fetch(withCompanionQuery('/api/messages?all=1', companionId), { method: 'DELETE' });
              if (!r.ok) throw new Error();
              setToast('聊天记录已清空');
              reload();
            } catch {
              setToast('清空失败，请重试');
            }
          }}
        >
          清空当前伴侣聊天
        </button>
        <button className="btn-ghost" onClick={() => reset(true)}>
          清空所有伴侣数据（保留设置和档案）
        </button>
        <button className="btn-ghost" onClick={() => reset(false)}>
          恢复出厂状态
        </button>
      </div>
      <p className="dim mt-3 leading-relaxed">
        JSON 包含当前伴侣的对话、记忆、日记、知识库、提醒及部分全局设置。密钥已遮盖，文件仍含私人内容，请妥善保管。
        如需完整备份，先停止服务，再复制整个 data 文件夹和本地环境配置。
        清空和恢复出厂仅处理数据库，不删除上传的图片文件、环境配置或浏览器偏好。
      </p>
    </Card>
  );
}