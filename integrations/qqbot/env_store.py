# -*- coding: utf-8 -*-
""".env.local 的本地读写工具（只在本机操作，绝不打印任何值）。

用途：让"填凭据/写 OpenID"变成一键脚本，用户不需要把 Secret 发到聊天里，
也不会在终端/日志里显示出来。
"""
from __future__ import annotations

import os
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
ENV_PATH = PROJECT_ROOT / ".env.local"


def read_values() -> dict[str, str]:
    """读取 .env.local 的 KEY=VALUE（仅内存使用，不打印）。"""
    out: dict[str, str] = {}
    if not ENV_PATH.exists():
        return out
    try:
        for raw in ENV_PATH.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            if key:
                out[key] = value.strip().strip('"').strip("'")
    except OSError:
        return out
    return out


def upsert(values: dict[str, str]) -> list[str]:
    """把若干键写进 .env.local（已存在则替换，缺失则追加），返回更新过的键名。

    原子写入（临时文件 + replace），保留原有注释与顺序；不输出任何值。
    """
    keys = [k for k, v in values.items() if k and v is not None]
    if not keys:
        return []
    lines: list[str] = []
    if ENV_PATH.exists():
        try:
            lines = ENV_PATH.read_text(encoding="utf-8").splitlines()
        except OSError:
            lines = []

    remaining = set(keys)
    for i, raw in enumerate(lines):
        stripped = raw.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key = stripped.split("=", 1)[0].strip()
        if key in remaining:
            lines[i] = f"{key}={values[key]}"
            remaining.discard(key)

    if remaining:
        if lines and lines[-1].strip():
            lines.append("")
        lines.append("# ===== QQ 接入（由设置脚本写入）=====")
        for key in values:
            if key in remaining:
                lines.append(f"{key}={values[key]}")

    tmp = ENV_PATH.with_suffix(".tmp")
    tmp.write_text("\n".join(lines).rstrip() + "\n", encoding="utf-8")
    os.replace(tmp, ENV_PATH)
    return sorted(keys)


def mask(value: str) -> str:
    """只用于终端提示：保留首尾各 4 位，中间隐藏。"""
    s = str(value or "")
    if len(s) <= 8:
        return "****"
    return f"{s[:4]}…{s[-4:]}"
