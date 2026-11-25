# -*- coding: utf-8 -*-
"""扫码绑定 QQ 机器人（可选）：无需手工复制 AppID/Secret。

用法：
    python integrations/qqbot/onboard.py

安全说明：
  - 本脚本只把结果**打印到屏幕**，不会写入 .env.local，也不会外传；
  - 请把打印出的值手动粘贴进项目根目录 .env.local 的「QQ 接入」一节。
"""
from __future__ import annotations

import asyncio
import sys


def show_qr(url: str) -> None:
    print("\n请用手机 QQ 扫描以下链接生成的二维码（或直接在手机 QQ 打开）：")
    print(f"  {url}\n")
    try:
        import qrcode  # 可选依赖：qqbot-agent-sdk[qrcode]

        qr = qrcode.QRCode(border=1)
        qr.add_data(url)
        qr.make(fit=True)
        qr.print_ascii(invert=True)
    except Exception:
        print("（未安装 qrcode 可选依赖，直接复制上面的链接用手机 QQ 打开即可）")


async def main() -> None:
    from qqbot_agent_sdk import start_onboard

    result = await start_onboard(on_qr_ready=show_qr)
    print("\n=== 绑定成功，请把下面三行填进项目根目录 .env.local ===")
    print(f"QQ_APP_ID={getattr(result, 'app_id', '')}")
    print(f"QQ_CLIENT_SECRET={getattr(result, 'client_secret', '')}")
    print(f"QQ_OWNER_OPENID={getattr(result, 'user_openid', '')}")
    print("另外自行生成一串随机字符串填到 QQ_BRIDGE_TOKEN（Node 与 Python 共用）。")
    print("注意：不要把 Secret 发到聊天/截图/提交里。")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        sys.exit(130)
