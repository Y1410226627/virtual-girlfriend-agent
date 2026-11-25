# -*- coding: utf-8 -*-
"""QQ 发送辅助：文本分段 + 被动/主动发送。"""
from __future__ import annotations

import logging
from typing import Any

from qqbot_agent_sdk import MessageToCreate, QQApiClient, QQMessageType

logger = logging.getLogger("qqbot.send")

# QQ 单条文本上限（SDK MAX_MESSAGE_LENGTH=4000）；留余量并按句切分，手机端更好读
CHUNK_SIZE = 1200
MAX_CHUNKS = 4


def split_text(text: str, size: int = CHUNK_SIZE, max_chunks: int = MAX_CHUNKS) -> list[str]:
    """按句末标点切成不超过 size 的若干段；最多 max_chunks 段，超出以省略号收尾。"""
    body = str(text or "").strip()
    if not body:
        return []
    chunks: list[str] = []
    rest = body
    while rest and len(chunks) < max_chunks:
        if len(rest) <= size:
            chunks.append(rest)
            rest = ""
            break
        cut = -1
        for mark in ("。", "！", "？", "；", "\n", "…"):
            idx = rest.rfind(mark, 0, size)
            if idx > cut:
                cut = idx + len(mark)
        if cut <= 0:
            cut = size
        chunks.append(rest[:cut].strip())
        rest = rest[cut:].strip()
    if rest:
        chunks[-1] = chunks[-1][: max(0, size - 1)] + "…"
    return [c for c in chunks if c]


def build_text_message(text: str, reply_to: str | None = None) -> MessageToCreate:
    return MessageToCreate(
        msg_type=int(QQMessageType.TEXT),
        msg_seq=QQApiClient.next_msg_seq(),
        msg_id=(reply_to or ""),
        content=str(text)[:4000],
    )


async def send_c2c_text(
    api: QQApiClient,
    user_openid: str,
    text: str,
    reply_to: str | None = None,
) -> int:
    """发送一段（或多段）私聊文本；返回实际发送段数。失败向上抛，由调用方决定重试/降级。"""
    chunks = split_text(text)
    sent = 0
    for chunk in chunks:
        await api.post_c2c_message(user_openid, build_text_message(chunk, reply_to))
        sent += 1
    if sent:
        logger.info("[send] 已发送 %d 段%s", sent, "（被动回复）" if reply_to else "（主动消息）")
    return sent


def classify_send_error(err: BaseException) -> str:
    """把发送异常归类成 outbox 的 ack 状态。

    - blocked：平台明确拒绝（无主动消息权限 / 未授权 / 被拉黑）→ 不再无意义重试
    - failed：请求本身不合法（如内容超限）→ 重试也不会成功
    - retry：网络抖动、限频、5xx 等 → 退避重试
    """
    text = f"{type(err).__name__}: {err}".lower()
    blocked_marks = ("403", "forbidden", "permission", "not allowed", "权限", "主动消息", "unauthorized", "401")
    if any(k in text for k in blocked_marks):
        return "blocked"
    if "400" in text or "invalid" in text or "too long" in text:
        return "failed"
    return "retry"


def error_text(err: BaseException) -> str:
    text = f"{type(err).__name__}: {err}"
    return text[:400]
