# -*- coding: utf-8 -*-
"""配置 QQ 单聊底部「自定义菜单」（快捷短语）。

用法：
    python qq_menu.py            # 应用默认菜单
    python qq_menu.py --show     # 查看当前菜单
    python qq_menu.py --clear    # 清空菜单

说明：
  - 菜单只支持 C2C 单聊，设置后对所有用户生效（目前只有你）；
  - send_message 类型：用户点击后文本自动填入输入框，不会自动发送；
  - 链接必须是 https://，本机 http 地址无法作为菜单链接；
  - 本脚本只读 .env.local 里的 AppID/Secret，不打印它们。
"""
from __future__ import annotations

import asyncio
import json
import sys

import httpx
from qqbot_agent_sdk import QQApiClient

from config import ConfigError, load_config

# 按钮名称限制：一级菜单最多 10 个字符（1 个中文=2 字符），最多 10 个；子菜单最多 5 个
MENU = {
    "menu": {
        "items": [
            {"type": "send_message", "name": "想你了", "send_message": "想你了"},
            {"type": "send_message", "name": "在干嘛", "send_message": "你在干嘛呀？"},
            {"type": "send_message", "name": "今天好累", "send_message": "今天好累啊，想抱抱"},
            {"type": "send_message", "name": "夸夸我", "send_message": "夸夸我嘛"},
            {"type": "send_message", "name": "哄我睡", "send_message": "哄我睡觉好不好"},
            {
                "type": "menu",
                "name": "更多",
                "sub_menu_items": [
                    {"type": "send_message", "name": "早安", "send_message": "早安～"},
                    {"type": "send_message", "name": "晚安", "send_message": "晚安，我先睡啦"},
                    {"type": "send_message", "name": "讲个故事", "send_message": "给我讲个故事吧"},
                    {"type": "send_message", "name": "提醒我", "send_message": "提醒我 "},
                ],
            },
        ]
    }
}


async def run(action: str) -> int:
    try:
        cfg = load_config()
    except ConfigError as exc:
        print(f"[错误] {exc}")
        return 1

    async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0)) as client:
        api = QQApiClient(app_id=cfg.app_id, client_secret=cfg.client_secret)
        api.setup(client)
        await api.ensure_token()
        try:
            if action == "show":
                data = await api.request("GET", "/v2/menu")
                print(json.dumps(data, ensure_ascii=False, indent=2))
                return 0
            if action == "clear":
                data = await api.request("PUT", "/v2/menu", {"menu": {"items": []}})
            else:
                data = await api.request("PUT", "/v2/menu", MENU)
            print(f"[OK] 菜单已更新，version={data.get('version')}")
            return 0
        except Exception as exc:
            print(f"[错误] 菜单接口失败：{exc}")
            return 1


def main() -> int:
    action = "apply"
    if "--show" in sys.argv:
        action = "show"
    elif "--clear" in sys.argv:
        action = "clear"
    return asyncio.run(run(action))


if __name__ == "__main__":
    sys.exit(main())
