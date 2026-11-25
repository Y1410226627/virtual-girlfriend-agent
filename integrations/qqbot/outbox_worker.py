# -*- coding: utf-8 -*-
"""主动消息投递 Worker：定时从 Node outbox 领取任务 → QQ 发送 → 回报结果。

可靠性约定：
  - 只有 Node 端回报 sent 才算完成；进程崩溃时凭租约过期重新领取（不会永久丢消息）。
  - 平台无主动消息权限 → blocked（停止重试，消息仍保留在网页历史里）。
  - 网络/5xx → retry（Node 端按次数退避）。
"""
from __future__ import annotations

import asyncio
import logging

from qqbot_agent_sdk import QQApiClient

from agent_bridge import AgentBridge
from qq_send import classify_send_error, error_text, send_c2c_text

logger = logging.getLogger("qqbot.outbox")


class OutboxWorker:
    def __init__(
        self,
        api: QQApiClient,
        bridge: AgentBridge,
        owner_openid: str,
        interval: float = 5.0,
        enabled: bool = True,
        batch: int = 5,
    ) -> None:
        self._api = api
        self._bridge = bridge
        self._owner = owner_openid
        self._interval = max(2.0, float(interval))
        self._enabled = enabled
        self._batch = max(1, min(20, int(batch)))

    async def run(self) -> None:
        if not self._enabled:
            logger.info("[outbox] 主动推送已关闭（QQ_PUSH_ENABLED=0），worker 不启动")
            return
        logger.info("[outbox] 主动消息投递 worker 已启动（每 %.0f 秒检查一次）", self._interval)
        while True:
            try:
                await self.tick()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # 单轮异常不得让 worker 退出
                logger.warning("[outbox] 本轮领取/发送异常：%s", exc)
            await asyncio.sleep(self._interval)

    async def tick(self) -> int:
        items = await self._bridge.claim_outbox(limit=self._batch)
        sent = 0
        for item in items:
            item_id = int(item.get("id") or 0)
            content = str(item.get("content") or "").strip()
            if not item_id or not content:
                if item_id:
                    await self._safe_ack(item_id, "failed", "empty_item")
                continue
            try:
                await send_c2c_text(self._api, self._owner, content, reply_to=None)
                await self._safe_ack(item_id, "sent")
                sent += 1
            except Exception as exc:
                status = classify_send_error(exc)
                logger.warning("[outbox] 任务 #%s 发送失败（%s）：%s", item_id, status, exc)
                await self._safe_ack(item_id, status, error_text(exc))
        return sent

    async def _safe_ack(self, item_id: int, status: str, error: str | None = None) -> None:
        try:
            ok = await self._bridge.ack_outbox(item_id, status, error)
            if not ok:
                logger.warning("[outbox] ack 未生效：id=%s status=%s", item_id, status)
        except Exception as exc:
            # ack 失败 → 租约到期后会被重新领取，最多重复发一次，不会丢
            logger.warning("[outbox] ack 请求失败：id=%s %s", item_id, exc)
