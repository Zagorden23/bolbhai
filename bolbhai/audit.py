"""Local secret-redacted activity and safety audit trail (runs/audit.jsonl)."""

from __future__ import annotations

import json
import threading
import time
from typing import Any

from . import acp, config

_lock = threading.Lock()
_FORBIDDEN_KEYS = frozenset({"password", "password_hash", "token", "session_token", "code", "otp", "secret", "api_key"})


def _sanitize(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {
            str(k): ("[REDACTED]" if str(k).lower() in _FORBIDDEN_KEYS else _sanitize(v))
            for k, v in obj.items()
        }
    if isinstance(obj, list):
        return [_sanitize(v) for v in obj[:40]]
    if isinstance(obj, str):
        return acp.redact_text(obj)[:500]
    return obj


def record(category: str, action: str, detail: dict[str, Any] | None = None, *, ok: bool = True) -> dict[str, Any]:
    entry = {
        "ts": time.time(),
        "category": str(category or "system")[:40],
        "action": str(action or "")[:80],
        "ok": bool(ok),
        "detail": _sanitize(detail or {}),
    }
    line = json.dumps(entry, separators=(",", ":"), ensure_ascii=False) + "\n"
    with _lock:
        try:
            config.AUDIT_LOG.parent.mkdir(parents=True, exist_ok=True)
            with config.AUDIT_LOG.open("a", encoding="utf-8") as f:
                f.write(line)
        except OSError:
            pass
    return entry


def recent(limit: int = 50, *, category: str | None = None) -> list[dict[str, Any]]:
    cap = max(1, min(int(limit), 200))
    cat = (category or "").strip().lower() or None
    with _lock:
        if not config.AUDIT_LOG.is_file():
            return []
        try:
            lines = config.AUDIT_LOG.read_text(encoding="utf-8", errors="replace").splitlines()
        except OSError:
            return []
    out: list[dict[str, Any]] = []
    for raw in reversed(lines):
        if not raw.strip():
            continue
        try:
            item = json.loads(raw)
        except Exception:
            continue
        if not isinstance(item, dict):
            continue
        if cat and str(item.get("category") or "").lower() != cat:
            continue
        out.append(item)
        if len(out) >= cap:
            break
    return out
