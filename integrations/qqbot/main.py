# -*- coding: utf-8 -*-
"""QQ 机器人主进程：WebSocket 收私聊 → 转发给本机 Agent → 被动回复；并运行主动消息 worker。

架构原则（与《QQ 接入改造方案》一致）：
  - QQ 只是消息通道；Agent / 记忆 / 关系 / SQLite 全部仍在 Node.js 侧；
  - Python 绝不直接打开 girlfriend.db，只通过内部 HTTP 接口访问；
  - 只允许配置的 QQ OpenID（你自己）私聊，其他消息一律忽略。
"""
from __future__ import annotations

import asyncio
import logging
import os
import socket
import sys
from urllib.parse import urlparse

import httpx
from qqbot_agent_sdk import EventParser, InboundEvent, QQApiClient, QQWebSocket

from agent_bridge import AgentBridge, wait_for_agent
from config import ConfigError, load_config
from env_store import mask
from outbox_worker import OutboxWorker
from qq_send import send_c2c_text
from ws_bridge import build_callbacks

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("qqbot.main")

_PROXY_KEYS = ("HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy")


def _bypass_dead_proxy() -> None:
    """本地代理软件没开时，QQ 请求改为直连。

    httpx 默认 trust_env=True，会读取 HTTP(S)_PROXY；如果代理进程没启动，
    连 QQ 的取 token 请求会直接 WinError 10061。QQ 是国内服务，直连即可。
    代理真的可用时保持原样，不影响需要代理的网络环境。
    """
    raw = next((os.environ.get(k) for k in _PROXY_KEYS if os.environ.get(k)), "")
    if not raw:
        return
    parsed = urlparse(raw if "://" in raw else f"http://{raw}")
    host = parsed.hostname
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    if not host:
        return
    try:
        with socket.create_connection((host, port), timeout=0.5):
            return
    except OSError:
        for key in _PROXY_KEYS:
            os.environ.pop(key, None)
        no_proxy = [x for x in os.environ.get("NO_PROXY", "").split(",") if x]
        for extra in ("localhost", "127.0.0.1", "::1", "bots.qq.com", "api.sgroup.qq.com"):
            if extra not in no_proxy:
                no_proxy.append(extra)
        os.environ["NO_PROXY"] = ",".join(no_proxy)
        os.environ["no_proxy"] = os.environ["NO_PROXY"]
        logger.warning("本地代理 %s 未运行，QQ 连接改为直连", raw)


async def main() -> None:
    _bypass_dead_proxy()
    try:
        cfg = load_config()
    except ConfigError as exc:
        logger.error("%s", exc)
        sys.exit(1)

    http_client = httpx.AsyncClient(timeout=httpx.Timeout(60.0, connect=10.0))
    api = QQApiClient(app_id=cfg.app_id, client_secret=cfg.client_secret)
    api.setup(http_client)  # 发送消息/领取队列需要异步 HTTP 客户端

    bridge = AgentBridge(cfg.agent_base_url, cfg.bridge_token, cfg.companion_id)
    worker = OutboxWorker(api, bridge, cfg.owner_openid, enabled=cfg.push_enabled)
    worker_task = asyncio.create_task(worker.run())

    async def on_message(event_type: str, raw: dict) -> None:
        event: InboundEvent | None = EventParser().parse(event_type, raw)
        if not event:
            return
        if event.chat_scope != "c2c":
            return  # 第一版只做私聊
        if event.user_id != cfg.owner_openid:
            logger.info("[message] 忽略非白名单用户：%s", event.user_id)
            return
        content = (event.content or "").strip()
        if not content:
            logger.info("[message] 忽略非文字消息：%s", event.message_id)
            return
        # 斜杠指令：只读、不经过模型，直接回本地状态
        if content.startswith("/") or content.startswith("／"):
            try:
                reply = await bridge.command(content, event.user_id)
            except Exception as exc:
                logger.warning("[command] 指令处理失败：%s", exc)
                reply = "指令暂时处理不了，稍后再试。"
            if reply:
                try:
                    await send_c2c_text(api, cfg.owner_openid, reply, reply_to=event.message_id)
                except Exception as exc:
                    logger.warning("[command] 发送指令回复失败：%s", exc)
            return
        logger.info("[message] 收到 %s：%s", event.message_id, content[:80])
        try:
            result = await wait_for_agent(bridge, event.message_id, content, event.user_id)
        except Exception as exc:
            logger.warning("[message] 转发给 Agent 失败：%s", exc)
            return
        if not result.get("ok"):
            logger.warning("[message] Agent 未返回可用回复：%s", result.get("error"))
            return
        final_text = str(result.get("finalText") or "").strip()
        if not final_text:
            logger.warning("[message] Agent 回复为空，跳过发送")
            return
        try:
            # 被动回复：带上这条私聊的 msg_id（60 分钟内有效，最多 4 次回复）
            await send_c2c_text(api, cfg.owner_openid, final_text, reply_to=event.message_id)
        except Exception as exc:
            logger.warning("[message] 发送 QQ 回复失败：%s", exc)

    ws = QQWebSocket(callbacks=build_callbacks(api, on_message))
    await api.ensure_token()
    gateway_url = await api.get_gateway_url()
    ws.start(gateway_url, asyncio.get_running_loop())
    logger.info("QQ 机器人已连接；只接受本人私聊（%s）", mask(cfg.owner_openid))

    try:
        await asyncio.Event().wait()
    finally:
        worker_task.cancel()
        try:
            await worker_task
        except asyncio.CancelledError:
            pass
        try:
            await ws.async_stop()
        except Exception:
            pass
        await bridge.close()
        await http_client.aclose()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        logger.info("已手动停止")
