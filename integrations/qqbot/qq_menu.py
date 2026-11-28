# -*- coding: utf-8 -*-
"""配置 QQ 单聊底部「自定义菜单」与「指令面板」。

用法：
    python qq_menu.py            # 应用默认菜单 + 指令面板
    python qq_menu.py --menu     # 只应用菜单
    python qq_menu.py --panel    # 只应用指令面板
    python qq_menu.py --show     # 查看当前菜单与面板
    python qq_menu.py --clear    # 清空菜单，并删除本脚本创建的指令面板

说明：
  - 菜单/面板里的 send_message/command 只是把文本填入输入框，用户仍需按发送；
  - 指令由 Node 内部接口 /api/internal/qq/command 处理（只读、不调模型）；
  - 面板只对 .env.local 里的 QQ_OWNER_OPENID 生效；
  - 本脚本不打印任何密钥。
"""
from __future__ import annotations

import asyncio
import json
import sys

import httpx
from qqbot_agent_sdk import QQApiClient

from config import ConfigError, load_config

# 一级菜单最多 10 个；名称最多 10 字符（1 个中文=2 字符）；子菜单最多 5 个
MENU = {
    "menu": {
        "items": [
            {"type": "send_message", "name": "想你了", "send_message": "想你了"},
            {"type": "send_message", "name": "在干嘛", "send_message": "你在干嘛呀？"},
            {"type": "send_message", "name": "今天好累", "send_message": "今天好累啊，想抱抱"},
            {"type": "send_message", "name": "状态", "send_message": "/状态"},
            {"type": "send_message", "name": "记忆", "send_message": "/记忆 "},
            {"type": "send_message", "name": "日记", "send_message": "/日记"},
            {"type": "send_message", "name": "提醒", "send_message": "/提醒"},
            {"type": "send_message", "name": "关系", "send_message": "/关系"},
            {"type": "send_message", "name": "模型", "send_message": "/模型"},
            {
                "type": "menu",
                "name": "更多",
                "sub_menu_items": [
                    {"type": "send_message", "name": "夸夸我", "send_message": "夸夸我嘛"},
                    {"type": "send_message", "name": "哄我睡", "send_message": "哄我睡觉好不好"},
                    {"type": "send_message", "name": "讲个故事", "send_message": "给我讲个故事吧"},
                    {"type": "send_message", "name": "帮助", "send_message": "/帮助"},
                ],
            },
        ]
    }
}

PANEL_REMARK = "gf-commands"
PANEL_ITEMS = [
    {"type": "command", "name": "/状态", "desc": "她现在在做什么、心情如何", "only_admin": False},
    {"type": "command", "name": "/关系", "desc": "关系阶段与心动指数", "only_admin": False},
    {"type": "command", "name": "/记忆", "desc": "查她记得的事：/记忆 生日", "only_admin": False},
    {"type": "command", "name": "/日记", "desc": "她最近写的日记", "only_admin": False},
    {"type": "command", "name": "/提醒", "desc": "她答应过你的提醒", "only_admin": False},
    {"type": "command", "name": "/模型", "desc": "查看/切换对话模型：/模型 2", "only_admin": False},
    {"type": "command", "name": "/帮助", "desc": "全部指令说明", "only_admin": False},
]


async def list_c2c_panels(api: QQApiClient) -> list[dict]:
    data = await api.request("GET", "/v2/panels?scope=c2c&limit=50")
    records = data.get("records") if isinstance(data, dict) else None
    return records if isinstance(records, list) else []


async def apply_panel(api: QQApiClient, owner_openid: str) -> None:
    if not owner_openid:
        print("[跳过] 没有 QQ_OWNER_OPENID，无法创建只对你生效的指令面板。")
        return
    existing = None
    for rec in await list_c2c_panels(api):
        panel = rec.get("panel") if isinstance(rec, dict) else None
        if isinstance(panel, dict) and panel.get("remark") == PANEL_REMARK:
            existing = rec
            break
    if existing:
        panel_id = existing.get("panel_id")
        data = await api.request(
            "PUT", f"/v2/panels/{panel_id}", {"panel": {"items": PANEL_ITEMS, "remark": PANEL_REMARK}}
        )
        print(f"[OK] 指令面板已更新（{panel_id}），version={data.get('version')}")
        return
    data = await api.request(
        "POST",
        "/v2/panels",
        {
            "scope": "c2c",
            "target_type": "specific",
            "user_openids": [owner_openid],
            "panel": {"items": PANEL_ITEMS, "remark": PANEL_REMARK},
        },
    )
    print(f"[OK] 指令面板已创建：{data.get('panel_id')}")


async def clear_panels(api: QQApiClient) -> None:
    for rec in await list_c2c_panels(api):
        panel = rec.get("panel") if isinstance(rec, dict) else None
        if isinstance(panel, dict) and panel.get("remark") == PANEL_REMARK:
            panel_id = rec.get("panel_id")
            await api.request("DELETE", f"/v2/panels/{panel_id}")
            print(f"[OK] 已删除指令面板：{panel_id}")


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
                menu = await api.request("GET", "/v2/menu")
                panels = await list_c2c_panels(api)
                print("菜单：")
                print(json.dumps(menu, ensure_ascii=False, indent=2))
                print("指令面板：")
                print(json.dumps(panels, ensure_ascii=False, indent=2))
                return 0
            if action == "clear":
                await api.request("PUT", "/v2/menu", {"menu": {"items": []}})
                print("[OK] 菜单已清空")
                await clear_panels(api)
                return 0
            if action in ("menu", "all"):
                data = await api.request("PUT", "/v2/menu", MENU)
                print(f"[OK] 菜单已更新，version={data.get('version')}")
            if action in ("panel", "all"):
                await apply_panel(api, cfg.owner_openid)
            return 0
        except Exception as exc:
            print(f"[错误] 菜单/面板接口失败：{exc}")
            return 1


def main() -> int:
    action = "all"
    if "--show" in sys.argv:
        action = "show"
    elif "--clear" in sys.argv:
        action = "clear"
    elif "--menu" in sys.argv:
        action = "menu"
    elif "--panel" in sys.argv:
        action = "panel"
    return asyncio.run(run(action))


if __name__ == "__main__":
    sys.exit(main())
