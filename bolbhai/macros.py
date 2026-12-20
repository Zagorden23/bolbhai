"""Reusable local workflow macros for BolBhai (never bypass Freefall live confirmation)."""

from __future__ import annotations

import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

from . import config

VALID_TARGETS = ("opencode", "antigravity", "freefall_dry")
_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")
_lock = threading.Lock()

BUILTIN_MACROS: tuple[dict[str, Any], ...] = (
    {
        "id": "repo-summary",
        "name": "Summarize repo architecture",
        "target": "opencode",
        "model": "opencode/deepseek-v4.1-flash-free",
        "text": "Give a concise architecture summary of this repository, listing key modules and entry points.",
        "builtin": True,
    },
    {
        "id": "security-check",
        "name": "Quick security review",
        "target": "antigravity",
        "model": "",
        "text": "Review the project for obvious security risks: hardcoded secrets, unsafe shell execution, CSRF/origin bypasses, and weak auth handling. Do not edit files.",
        "builtin": True,
    },
    {
        "id": "dry-scroll-check",
        "name": "Freefall dry-run scroll",
        "target": "freefall_dry",
        "model": "fake:demo",
        "text": "scroll down",
        "builtin": True,
    },
)


def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (name or "").strip().lower()).strip("-")[:40]
    return s or f"macro-{int(time.time())}"


def _load_custom() -> list[dict[str, Any]]:
    p: Path = config.MACROS_FILE
    if not p.is_file():
        return []
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        if not isinstance(data, list):
            return []
        return [m for m in data if isinstance(m, dict) and m.get("id") and m.get("target") in VALID_TARGETS]
    except Exception:
        return []


def _save_custom(items: list[dict[str, Any]]) -> None:
    p: Path = config.MACROS_FILE
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(items, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, p)


def list_macros() -> list[dict[str, Any]]:
    with _lock:
        return [dict(m) for m in BUILTIN_MACROS] + _load_custom()


def add_macro(name: str, target: str, text: str, *, model: str = "") -> dict[str, Any]:
    clean_name = (name or "").strip()
    clean_target = (target or "").strip().lower()
    clean_text = (text or "").strip()
    if not clean_name or len(clean_name) > 80:
        raise ValueError("macro name is required (max 80 chars)")
    if clean_target not in VALID_TARGETS:
        raise ValueError(f"target must be one of: {', '.join(VALID_TARGETS)} (live Freefall macros are disallowed for safety)")
    if not clean_text or len(clean_text) > 2000:
        raise ValueError("macro prompt/task text is required (max 2000 chars)")
    mid = _slug(clean_name)
    if not _ID_RE.match(mid):
        mid = f"macro-{int(time.time())}"
    item = {
        "id": mid,
        "name": clean_name,
        "target": clean_target,
        "model": (model or "").strip()[:120],
        "text": clean_text,
        "builtin": False,
        "created_at": time.time(),
    }
    with _lock:
        if any(m["id"] == mid for m in BUILTIN_MACROS):
            mid = f"{mid}-custom"
            item["id"] = mid
        items = [m for m in _load_custom() if m.get("id") != mid]
        items.append(item)
        _save_custom(items)
    return item


def remove_macro(macro_id: str) -> bool:
    mid = (macro_id or "").strip()
    if any(m["id"] == mid for m in BUILTIN_MACROS):
        raise ValueError("built-in macros cannot be deleted")
    with _lock:
        items = _load_custom()
        kept = [m for m in items if m.get("id") != mid]
        if len(kept) == len(items):
            return False
        _save_custom(kept)
        return True
