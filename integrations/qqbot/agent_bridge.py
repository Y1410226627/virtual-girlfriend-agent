# -*- coding: utf-8 -*-
"""Node.js Agent 桥接：QQ 消息 → /api/internal/qq/inbound → 完整回复；以及 outbox 领取/回报。"""
from __future__ import annotations

import asyncio
import logging
from typing import Any

import httpx

logger = logging.getLogger("qqbot.bridge")


class AgentBridge:
    def __init__(self, base_url: str, token: str, companion_id: int, timeout: float = 180.0) -> None:
        self._base = base_url.rstrip("/")
        self._token = token
        self._companion_id = companion_id
        self._client = httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=10.0))

    async def close(self) -> None:
        await self._client.aclose()

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self._token}", "Content-Type": "application/json"}

    async def chat(self, external_message_id: str, content: str, user_open_id: str) -> dict[str, Any]:
        """把一条 QQ 私聊交给 Agent；返回 {ok, finalText, assistantMessageId, duplicate}。

        Node 端对同一条 externalMessageId 做了持久化去重：
          - 正常：当场生成并返回 finalText
          - 重放：duplicate=True 并回放上次回复
          - 上一轮还在生成：HTTP 409（调用方等几秒再重试同一条）
        """
        url = f"{self._base}/api/internal/qq/inbound?companionId={self._companion_id}"
        payload = {
            "externalMessageId": external_message_id,
            "content": content,
            "userOpenId": user_open_id,
        }
        resp = await self._client.post(url, headers=self._headers(), json=payload)
        if resp.status_code == 409:
            return {"ok": False, "error": "duplicate_in_progress"}
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, dict):
            raise RuntimeError(f"Agent 返回格式异常：{data!r}")
        return data

    async def command(self, text: str, user_open_id: str) -> str:
        """只读指令（/状态 /记忆 /日记 /提醒 /关系 /帮助）→ 文本回复。"""
        url = f"{self._base}/api/internal/qq/command"
        payload = {"text": text, "userOpenId": user_open_id}
        resp = await self._client.post(url, headers=self._headers(), json=payload)
        resp.raise_for_status()
        data = resp.json()
        if not isinstance(data, dict) or not data.get("ok"):
            raise RuntimeError(f"指令接口返回异常：{data!r}")
        return str(data.get("reply") or "")

    async def claim_outbox(self, limit: int = 5) -> list[dict[str, Any]]:
        url = f"{self._base}/api/internal/qq/outbox/claim"
        resp = await self._client.post(url, headers=self._headers(), json={"limit": limit})
        resp.raise_for_status()
        data = resp.json()
        items = data.get("items") if isinstance(data, dict) else None
        return items if isinstance(items, list) else []

    async def ack_outbox(self, item_id: int, status: str, error: str | None = None) -> bool:
        url = f"{self._base}/api/internal/qq/outbox/ack"
        resp = await self._client.post(
            url, headers=self._headers(), json={"id": item_id, "status": status, "error": error}
        )
        resp.raise_for_status()
        data = resp.json()
        return bool(isinstance(data, dict) and data.get("ok"))


async def wait_for_agent(bridge: AgentBridge, external_message_id: str, content: str, user_open_id: str) -> dict[str, Any]:
    """409（上一轮还在生成）时短暂等待后重试同一条事件；最多 3 次。"""
    last: dict[str, Any] = {"ok": False, "error": "not_attempted"}
    for attempt in range(3):
        last = await bridge.chat(external_message_id, content, user_open_id)
        if last.get("error") != "duplicate_in_progress":
            return last
        await asyncio.sleep(3 + attempt * 2)
    logger.warning("[bridge] 同一事件仍在处理中，放弃本次重试：%s", external_message_id)
    return last
