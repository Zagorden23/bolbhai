"""Safe multi-step workflow pipelines chaining REA triage, ACP agents, Freefall dry-run, and bench.

Safety invariants:
* `freefall_live` is permanently disallowed inside pipelines so automated chains can never inject
  mouse/keyboard input or bypass typed live confirmation.
* ACP agent steps run strictly sequentially, fail-closed on permission requests (`on_permission=None`),
  and never fall back silently to paid APIs or other agents.
* Fails fast on the first step error with full step provenance.
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any

from . import acp, audit, config, freefall, rea

VALID_STEP_KINDS = ("rea_triage", "opencode", "antigravity", "freefall_dry", "bench")
MAX_STEPS = 6
_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")
_lock = threading.Lock()

BUILTIN_PIPELINES: tuple[dict[str, Any], ...] = (
    {
        "id": "re-and-explain",
        "name": "REA Triage → OpenCode Analysis Plan",
        "description": "Identifies a local binary/app/archive read-only with REA, then asks OpenCode (free model) for a focused reverse-engineering plan.",
        "input_placeholder": r"D:\bolbhai\vendor\freefall\.venv\Scripts\freefall.exe",
        "builtin": True,
        "steps": [
            {"kind": "rea_triage", "template": "{{input}}"},
            {
                "kind": "opencode",
                "model": "opencode/deepseek-v4.1-flash-free",
                "template": "Based on this REA target triage, propose a concise 4-step reverse-engineering plan (do not edit files or run commands):\n\n{{prev}}",
            },
        ],
    },
    {
        "id": "re-and-explain-ag",
        "name": "REA Triage → Antigravity Analysis Plan",
        "description": "Identifies a local binary/app/archive read-only with REA, then asks Google Antigravity for a focused reverse-engineering plan.",
        "input_placeholder": r"D:\bolbhai\vendor\freefall\.venv\Scripts\freefall.exe",
        "builtin": True,
        "steps": [
            {"kind": "rea_triage", "template": "{{input}}"},
            {
                "kind": "antigravity",
                "model": "",
                "template": "Based on this REA target triage, propose a concise 4-step reverse-engineering plan (reply in text only, do not edit files or run commands):\n\n{{prev}}",
            },
        ],
    },
    {
        "id": "plan-then-review",
        "name": "OpenCode Plan → Antigravity Security Review",
        "description": "OpenCode (free model) drafts a concise plan, then Google Antigravity critiques edge cases and security risks.",
        "input_placeholder": "Add rate limiting to a local Python API endpoint",
        "builtin": True,
        "steps": [
            {
                "kind": "opencode",
                "model": "opencode/deepseek-v4.1-flash-free",
                "template": "Draft a concise 5-bullet technical plan for this task (reply in text only, do not edit files): {{input}}",
            },
            {
                "kind": "antigravity",
                "model": "",
                "template": "Critique this plan for security flaws, edge cases, and missing tests in at most 5 bullets (reply in text only, do not edit files):\n\n{{prev}}",
            },
        ],
    },
)


def _slug(name: str) -> str:
    s = re.sub(r"[^a-z0-9]+", "-", (name or "").strip().lower()).strip("-")[:40]
    return s or f"pipe-{int(time.time())}"


def _validate_steps(steps: list[dict[str, Any]]) -> list[dict[str, str]]:
    if not isinstance(steps, list) or not (1 <= len(steps) <= MAX_STEPS):
        raise ValueError(f"pipeline must have 1 to {MAX_STEPS} steps")
    clean: list[dict[str, str]] = []
    for raw in steps:
        if not isinstance(raw, dict):
            raise ValueError("each step must be an object")
        kind = str(raw.get("kind") or "").strip().lower()
        if kind not in VALID_STEP_KINDS:
            raise ValueError(f"unsupported step kind '{kind}'; expected one of: {', '.join(VALID_STEP_KINDS)}")
        tpl = str(raw.get("template") or "").strip()
        if kind != "bench" and not tpl:
            raise ValueError(f"step '{kind}' requires a non-empty template")
        if len(tpl) > 2000:
            raise ValueError("step template is too long (max 2000 chars)")
        clean.append({"kind": kind, "template": tpl, "model": str(raw.get("model") or "").strip()[:120]})
    return clean


def _load_custom() -> list[dict[str, Any]]:
    p: Path = config.PIPELINES_FILE
    if not p.is_file():
        return []
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        if not isinstance(data, list):
            return []
        return [item for item in data if isinstance(item, dict) and item.get("id") and isinstance(item.get("steps"), list)]
    except Exception:
        return []


def _save_custom(items: list[dict[str, Any]]) -> None:
    p: Path = config.PIPELINES_FILE
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(items, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, p)


def list_pipelines() -> list[dict[str, Any]]:
    with _lock:
        return [dict(p) for p in BUILTIN_PIPELINES] + _load_custom()


def get_pipeline(pipeline_id: str) -> dict[str, Any] | None:
    pid = (pipeline_id or "").strip()
    for p in list_pipelines():
        if p["id"] == pid:
            return p
    return None


def add_pipeline(name: str, steps: list[dict[str, Any]], *, description: str = "") -> dict[str, Any]:
    clean_name = (name or "").strip()
    if not clean_name or len(clean_name) > 80:
        raise ValueError("pipeline name is required (max 80 chars)")
    valid_steps = _validate_steps(steps)
    pid = _slug(clean_name)
    if not _ID_RE.match(pid):
        pid = f"pipe-{int(time.time())}"
    item = {
        "id": pid,
        "name": clean_name,
        "description": (description or "").strip()[:240],
        "input_placeholder": "Enter input text or local path…",
        "builtin": False,
        "steps": valid_steps,
        "created_at": time.time(),
    }
    with _lock:
        if any(p["id"] == pid for p in BUILTIN_PIPELINES):
            pid = f"{pid}-custom"
            item["id"] = pid
        items = [p for p in _load_custom() if p.get("id") != pid]
        items.append(item)
        _save_custom(items)
    audit.record("pipeline", "add", {"id": item["id"], "steps": len(valid_steps)})
    return item


def remove_pipeline(pipeline_id: str) -> bool:
    pid = (pipeline_id or "").strip()
    if any(p["id"] == pid for p in BUILTIN_PIPELINES):
        raise ValueError("built-in pipelines cannot be deleted")
    with _lock:
        items = _load_custom()
        kept = [p for p in items if p.get("id") != pid]
        if len(kept) == len(items):
            return False
        _save_custom(kept)
    audit.record("pipeline", "remove", {"id": pid})
    return True


def _render_template(template: str, user_input: str, prev_output: str) -> str:
    return template.replace("{{input}}", user_input).replace("{{prev}}", prev_output)


def _run_acp_step(agent_id: str, prompt_text: str, model: str = "", *, cwd: str | None = None, timeout: float = 90.0) -> tuple[str, dict[str, Any]]:
    spec = acp.get_spec(agent_id)
    exe, err = acp.resolve_binary(agent_id)
    if not exe:
        raise acp.AgentError("cli_missing", err or f"{spec.bin_name} missing", agent_id=agent_id)
    chunks: list[str] = []

    def _on_upd(params: dict[str, Any]) -> None:
        upd = params.get("update") if isinstance(params.get("update"), dict) else {}
        if upd.get("sessionUpdate") == "agent_message_chunk":
            c = upd.get("content") or {}
            if isinstance(c, dict) and c.get("type") == "text":
                chunks.append(str(c.get("text") or ""))

    with acp.AcpClient(agent_id, [exe, *spec.acp_args], cwd=cwd or str(config.ROOT), on_update=_on_upd, on_permission=None) as client:
        client.initialize(timeout=25.0)
        meta = client.new_session(cwd=cwd or str(config.ROOT), timeout=35.0)
        chosen = (model or "").strip() or acp.default_model_for(agent_id, meta)
        if chosen:
            client.set_model(meta["session_id"], chosen, timeout=20.0)
            meta = client.session_meta
        res = client.prompt(meta["session_id"], prompt_text, timeout=timeout)
        return "".join(chunks).strip(), {"model": meta.get("current_model"), "stop_reason": res.get("stopReason")}


def run_pipeline(pipeline_id: str, user_input: str = "", *, cwd: str | None = None) -> dict[str, Any]:
    pipe = get_pipeline(pipeline_id)
    if not pipe:
        raise FileNotFoundError(f"pipeline not found: {pipeline_id}")
    inp = (user_input or "").strip()
    step_results: list[dict[str, Any]] = []
    prev = ""
    all_ok = True
    started_at = time.time()

    for idx, step in enumerate(pipe["steps"], 1):
        kind = step["kind"]
        rendered = _render_template(step.get("template") or "", inp, prev)
        t0 = time.monotonic()
        rec: dict[str, Any] = {"index": idx, "kind": kind, "ok": False, "output": "", "meta": {}, "error": None, "duration_ms": 0}
        try:
            if kind == "rea_triage":
                tr = rea.triage_target(rendered)
                rec["output"] = (
                    f"Path: {tr['path']}\nDetected: {tr['detected']}\n"
                    f"Status: {tr['status']} ({tr['detail']})\n"
                    f"Starting tool: {tr['starting_tool']}\nCommand: {tr['command']}"
                )
                rec["meta"] = {"status": tr["status"], "detected": tr["detected"]}
            elif kind in ("opencode", "antigravity"):
                out_text, meta = _run_acp_step(kind, rendered, model=step.get("model") or "", cwd=cwd)
                rec["output"] = out_text
                rec["meta"] = meta
            elif kind == "freefall_dry":
                argv = freefall.build_run_args(text=rendered, provider=step.get("model") or "fake:demo", mode="dry", decider="local")
                lines: list[str] = []
                sr = freefall.stream(argv, lines.append, env=freefall.child_env(step.get("model") or "fake:demo"), cwd=cwd or str(config.ROOT))
                rec["output"] = "\n".join(lines[-40:])
                rec["meta"] = {"exit_code": sr.exit_code}
                if sr.exit_code != 0:
                    raise RuntimeError(f"freefall dry-run exited {sr.exit_code}")
            elif kind == "bench":
                br = freefall.bench_capture(3)
                rec["output"] = br["output"]
                rec["meta"] = {"n": br["n"]}
            else:
                raise ValueError(f"unsupported step kind: {kind}")
            rec["ok"] = True
            prev = rec["output"]
        except Exception as exc:
            all_ok = False
            rec["error"] = acp.redact_text(str(exc))
            rec["duration_ms"] = int((time.monotonic() - t0) * 1000)
            step_results.append(rec)
            break
        rec["duration_ms"] = int((time.monotonic() - t0) * 1000)
        step_results.append(rec)

    total_ms = int((time.time() - started_at) * 1000)
    audit.record("pipeline", "run", {"id": pipe["id"], "steps_run": len(step_results), "total_ms": total_ms}, ok=all_ok)
    return {
        "id": pipe["id"],
        "name": pipe["name"],
        "ok": all_ok,
        "input": inp,
        "steps": step_results,
        "total_ms": total_ms,
    }
