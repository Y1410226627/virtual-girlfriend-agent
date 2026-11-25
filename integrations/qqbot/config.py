# -*- coding: utf-8 -*-
"""配置加载：优先真实环境变量，其次项目根 .env.local，最后 integrations/qqbot/.env。

敏感值（AppSecret / BridgeToken）只存在本机 .env.local，绝不入库、绝不进开源副本。
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

# integrations/qqbot/config.py → parents[0]=qqbot, [1]=integrations, [2]=项目根
PROJECT_ROOT = Path(__file__).resolve().parents[2]


def _load_env_file(path: Path) -> None:
    """极简 KEY=VALUE 解析（不覆盖已存在的真实环境变量；忽略注释与空行）。"""
    if not path.exists():
        return
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return
    for raw in lines:
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and value:
            os.environ.setdefault(key, value)


def load_env() -> None:
    _load_env_file(PROJECT_ROOT / ".env.local")
    _load_env_file(Path(__file__).resolve().parent / ".env")


class ConfigError(RuntimeError):
    pass


@dataclass(frozen=True)
class Config:
    app_id: str
    client_secret: str
    owner_openid: str
    bridge_token: str
    agent_base_url: str
    companion_id: int
    push_enabled: bool


def _required(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise ConfigError(
            f"缺少 {name}。请在项目根目录 .env.local 中填写（参考 .env.example 的「QQ 接入」一节），"
            f"或先运行 python integrations/qqbot/onboard.py 扫码绑定。"
        )
    return value


def load_config() -> Config:
    load_env()
    companion_raw = os.environ.get("QQ_COMPANION_ID", "1").strip()
    try:
        companion_id = int(companion_raw)
    except ValueError:
        companion_id = 1
    if companion_id <= 0:
        companion_id = 1
    return Config(
        app_id=_required("QQ_APP_ID"),
        client_secret=_required("QQ_CLIENT_SECRET"),
        owner_openid=_required("QQ_OWNER_OPENID"),
        bridge_token=_required("QQ_BRIDGE_TOKEN"),
        agent_base_url=os.environ.get("AGENT_BASE_URL", "http://127.0.0.1:3000").strip().rstrip("/"),
        companion_id=companion_id,
        push_enabled=os.environ.get("QQ_PUSH_ENABLED", "1").strip() != "0",
    )
