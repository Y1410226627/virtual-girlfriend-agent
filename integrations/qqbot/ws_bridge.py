# -*- coding: utf-8 -*-
"""WebSocket 回调装配：SDK 1.2.1 的 WSCallbacks 要求完整依赖注入（README 示例是简化版）。

这里统一提供：
  - 消息事件回调（由调用方传入）；
  - Token 刷新 / 网关地址（同步回调，供 WS 线程使用）；
  - 会话恢复：内存态（进程重启后重建会话，不做跨重启 Resume）；
  - 心跳间隔/清理 Token/失败挂起请求：空实现或直连 SDK 方法。
"""
from __future__ import annotations

import logging
from typing import Any, Awaitable, Callable

from qqbot_agent_sdk import QQApiClient, WSCallbacks

logger = logging.getLogger("qqbot.ws")


def build_callbacks(
    api: QQApiClient,
    on_message: Callable[[str, dict[str, Any]], Awaitable[None]],
) -> WSCallbacks:
    def _on_fatal(code: str, message: str) -> None:
        logger.error("[ws] 致命错误：%s %s", code, message)

    return WSCallbacks(
        on_message_event=on_message,
        on_connected=lambda: logger.info("[ws] 已连接"),
        on_disconnected=lambda: logger.warning("[ws] 连接断开，SDK 将自动重连"),
        on_fatal_error=_on_fatal,
        get_token=api.ensure_token_sync,
        # 简化的会话恢复：不跨进程持久化；断线期间 SDK 会重新 IDENTIFY
        get_session=lambda: (None, None),
        set_session=lambda session_id, seq: None,
        set_heartbeat_interval=lambda seconds: None,
        clear_token=api.clear_token,
        fail_pending=lambda reason: None,
        get_gateway_url=api.get_gateway_url_sync,
    )
