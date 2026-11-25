# -*- coding: utf-8 -*-
"""QQ 凭据设置向导（双击「设置QQ凭据.cmd」运行）。

做三件事：
  1. 弹窗让你粘贴 AppID / AppSecret（Secret 以密码框输入，不回显）；
  2. 直接写入本机 .env.local（不打印、不上传、不进聊天）；
  3. 自动生成 QQ_BRIDGE_TOKEN，并连接 QQ 等待你发一条私聊，自动捕获你的 OpenID 写入配置。

安全说明：
  - 所有值只在本机文件与内存中出现；
  - 终端只打印"已写入/已获取"（OpenID 只显示首尾 4 位）；
  - 不会把任何密钥写进日志或提交文件。
"""
from __future__ import annotations

import asyncio
import secrets
import sys
import threading

import tkinter as tk
from tkinter import messagebox, ttk

from env_store import mask, read_values, upsert


def ensure_defaults(values: dict[str, str]) -> dict[str, str]:
    out = dict(values)
    if not out.get("QQ_BRIDGE_TOKEN"):
        out["QQ_BRIDGE_TOKEN"] = secrets.token_urlsafe(32)
    out.setdefault("QQ_COMPANION_ID", "1")
    out.setdefault("QQ_PUSH_ENABLED", "1")
    out.setdefault("AGENT_BASE_URL", "http://127.0.0.1:3000")
    return out


def run_capture(app_id: str, client_secret: str) -> bool:
    """连接 QQ，等待一条 C2C 私聊，写入 QQ_OWNER_OPENID。返回是否成功。"""
    from qqbot_agent_sdk import EventParser, QQApiClient, QQWebSocket
    from ws_bridge import build_callbacks

    import httpx

    async def _run() -> bool:
        client = httpx.AsyncClient(timeout=httpx.Timeout(60.0, connect=10.0))
        api = QQApiClient(app_id=app_id, client_secret=client_secret)
        api.setup(client)
        done = asyncio.Event()

        async def on_message(event_type: str, raw: dict) -> None:
            event = EventParser().parse(event_type, raw)
            if not event or event.chat_scope != "c2c":
                return
            upsert({"QQ_OWNER_OPENID": event.user_id})
            print(f"[OK] 已获取并写入 QQ_OWNER_OPENID（{mask(event.user_id)}），不会显示完整值")
            try:
                from qq_send import build_text_message

                await api.post_c2c_message(
                    event.user_id,
                    build_text_message("绑定好了～之后在这里发消息就能找到我。", reply_to=event.message_id),
                )
            except Exception:
                pass
            done.set()

        ws = QQWebSocket(callbacks=build_callbacks(api, on_message))
        try:
            await api.ensure_token()
            gateway = await api.get_gateway_url()
            ws.start(gateway, asyncio.get_running_loop())
        except Exception as exc:
            print(f"[错误] 连接 QQ 失败：{exc}")
            await client.aclose()
            return False
        print("请用手机 QQ 给机器人发一条私聊（3 分钟内）……")
        try:
            await asyncio.wait_for(done.wait(), timeout=180)
            return True
        except asyncio.TimeoutError:
            print("[超时] 没有收到私聊。可稍后重新运行本脚本；或在机器人管理端确认已添加「开发体验用户」。")
            return False
        finally:
            try:
                await ws.async_stop()
            except Exception:
                pass
            await client.aclose()

    try:
        return asyncio.run(_run())
    except KeyboardInterrupt:
        return False


def main() -> int:
    existing = read_values()
    root = tk.Tk()
    root.title("QQ 接入设置（只写入本机 .env.local）")
    root.geometry("520x300")
    root.resizable(False, False)

    frame = ttk.Frame(root, padding=16)
    frame.pack(fill="both", expand=True)

    ttk.Label(
        frame,
        text="把 QQ 机器人管理端「开发设置」里的 AppID / AppSecret 粘贴到下面。\n"
        "Secret 不会显示、不会上传、不会出现在聊天里。",
        justify="left",
        wraplength=480,
    ).grid(row=0, column=0, columnspan=2, sticky="w", pady=(0, 12))

    ttk.Label(frame, text="AppID").grid(row=1, column=0, sticky="w", pady=4)
    app_id_var = tk.StringVar(value=existing.get("QQ_APP_ID", ""))
    ttk.Entry(frame, textvariable=app_id_var, width=48).grid(row=1, column=1, sticky="we", pady=4)

    ttk.Label(frame, text="AppSecret").grid(row=2, column=0, sticky="w", pady=4)
    secret_var = tk.StringVar()
    secret_entry = ttk.Entry(frame, textvariable=secret_var, width=48, show="*")
    secret_entry.grid(row=2, column=1, sticky="we", pady=4)
    if existing.get("QQ_CLIENT_SECRET"):
        ttk.Label(frame, text="（已保存过 Secret；留空表示保持不变）", foreground="#666").grid(
            row=3, column=1, sticky="w"
        )

    ttk.Label(frame, text="你的 OpenID").grid(row=4, column=0, sticky="w", pady=4)
    owner_var = tk.StringVar(value=existing.get("QQ_OWNER_OPENID", ""))
    ttk.Entry(frame, textvariable=owner_var, width=48).grid(row=4, column=1, sticky="we", pady=4)
    ttk.Label(frame, text="（可留空：点下方按钮后给机器人发一条消息，自动获取）", foreground="#666").grid(
        row=5, column=1, sticky="w"
    )

    result = {"mode": "cancel"}

    def save(connect: bool) -> None:
        app_id = app_id_var.get().strip()
        secret = secret_var.get().strip()
        owner = owner_var.get().strip()
        if not app_id:
            messagebox.showerror("缺少 AppID", "请填写机器人管理端里的 AppID。")
            return
        if not secret and not existing.get("QQ_CLIENT_SECRET"):
            messagebox.showerror("缺少 AppSecret", "请填写 AppSecret（输入框不会回显）。")
            return
        values = ensure_defaults(
            {
                "QQ_APP_ID": app_id,
                **({"QQ_CLIENT_SECRET": secret} if secret else {}),
                **({"QQ_OWNER_OPENID": owner} if owner else {}),
            }
        )
        updated = upsert(values)
        print(f"[OK] 已写入 {', '.join(updated)}（值不显示）")
        result["mode"] = "connect" if connect else "saved"
        root.destroy()

    buttons = ttk.Frame(frame)
    buttons.grid(row=6, column=0, columnspan=2, sticky="e", pady=(18, 0))
    ttk.Button(buttons, text="仅保存", command=lambda: save(False)).pack(side="left", padx=6)
    ttk.Button(buttons, text="保存并获取 OpenID", command=lambda: save(True)).pack(side="left")

    root.mainloop()

    if result["mode"] == "connect":
        cfg = read_values()
        ok = run_capture(cfg.get("QQ_APP_ID", ""), cfg.get("QQ_CLIENT_SECRET", ""))
        if not ok:
            print("可以用「仅保存」先保存凭据；OpenID 之后也能再点「保存并获取 OpenID」补上。")
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
