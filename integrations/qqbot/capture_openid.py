# -*- coding: utf-8 -*-
"""只获取 OpenID（凭据已写入 .env.local 后使用）：连接 QQ，等待你发一条私聊并写入 QQ_OWNER_OPENID。"""
from __future__ import annotations

import sys

from env_store import read_values
from setup_credentials import run_capture


def main() -> int:
    cfg = read_values()
    app_id = cfg.get("QQ_APP_ID", "")
    secret = cfg.get("QQ_CLIENT_SECRET", "")
    if not app_id or not secret:
        print("缺少 QQ_APP_ID / QQ_CLIENT_SECRET，请先运行「设置QQ凭据.cmd」。")
        return 1
    return 0 if run_capture(app_id, secret) else 1


if __name__ == "__main__":
    sys.exit(main())
